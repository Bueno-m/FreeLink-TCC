<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

$method = strtoupper((string)($_SERVER['REQUEST_METHOD'] ?? 'GET'));
$payload = $method === 'GET' ? [] : api_input();
$acao = trim((string)($_GET['acao'] ?? $payload['acao'] ?? ''));

function gestao_normalizar_id(mixed $value): ?int
{
    $value = preg_replace('/^(db_|google_)/i', '', trim((string)$value));
    return ctype_digit($value) && (int)$value > 0 ? (int)$value : null;
}

function gestao_proposta_pertence(array $proposta, int $usuarioId, string $email): bool
{
    return gestao_normalizar_id($proposta['usuarioId'] ?? null) === $usuarioId
        || strtolower(trim((string)($proposta['usuarioEmail'] ?? ''))) === strtolower($email);
}

function gestao_e_dono(array $projeto, array $row, int $usuarioId, string $email): bool
{
    return (string)($row['criador_id'] ?? '') === (string)$usuarioId
        || gestao_normalizar_id($projeto['criadorId'] ?? null) === $usuarioId
        || strtolower(trim((string)($projeto['criadorEmail'] ?? ''))) === strtolower($email);
}

function gestao_listar_portfolio(PDO $pdo, int $usuarioId): array
{
    $query = $pdo->prepare(
        'SELECT id_portfolio, projeto_id, titulo, descricao, modalidade, link, observacao, criado_em
         FROM PORTFOLIO_ITEM WHERE usuario_id = :usuario ORDER BY criado_em DESC, id_portfolio DESC'
    );
    $query->execute([':usuario' => $usuarioId]);
    return $query->fetchAll();
}

function gestao_usuario(PDO $pdo, int $usuarioId): array
{
    $query = $pdo->prepare('SELECT id_usuario, email FROM USUARIO WHERE id_usuario = :id');
    $query->execute([':id' => $usuarioId]);
    $user = $query->fetch();
    if (!$user) {
        api_responder(401, ['erro' => 'Usuário inválido.']);
    }
    return $user;
}

if ($method === 'GET' && $acao === 'portfolio' && !isset($_SERVER['HTTP_AUTHORIZATION'])) {
    $rawId = trim((string)($_GET['usuario_id'] ?? ''));
    $usuarioId = gestao_normalizar_id($rawId);
    if ($usuarioId === null) {
        api_responder(400, ['erro' => 'Informe um identificador de perfil válido.']);
    }
    try {
        api_responder(200, ['itens' => gestao_listar_portfolio(freelink_db(), $usuarioId)]);
    } catch (PDOException $error) {
        error_log('Erro ao listar portfólio PHP: ' . $error->getMessage());
        api_responder(500, ['erro' => 'Não foi possível carregar o portfólio.']);
    }
}

$usuarioId = usuario_autenticado_id();
try {
    $pdo = freelink_db();

    if ($method === 'GET' && $acao === 'projetos') {
        $visao = trim((string)($_GET['visao'] ?? ''));
        if (!in_array($visao, ['publicados', 'candidaturas', 'historico'], true)) {
            api_responder(400, ['erro' => 'Informe uma visão válida dos projetos.']);
        }
        $usuario = gestao_usuario($pdo, $usuarioId);
        if ($visao === 'historico') {
            $query = $pdo->prepare(
                'SELECT h.projeto_id, h.papel, h.oculto_em, p.dados_json, a.status AS acordo_status
                 FROM PROJETO_LISTA_OCULTA h
                 JOIN PLATAFORMA_PROJETO p ON p.id = h.projeto_id
                 LEFT JOIN ACORDO_PROJETO a ON a.projeto_id = h.projeto_id
                 WHERE h.usuario_id = :usuario ORDER BY h.oculto_em DESC'
            );
            $query->execute([':usuario' => $usuarioId]);
            $items = [];
            foreach ($query->fetchAll() as $row) {
                $project = json_decode((string)$row['dados_json'], true);
                $project = is_array($project) ? $project : [];
                $proposal = null;
                foreach (($project['listaPropostas'] ?? []) as $candidate) {
                    if (is_array($candidate) && gestao_proposta_pertence($candidate, $usuarioId, (string)$usuario['email'])) {
                        $proposal = $candidate;
                        break;
                    }
                }
                $projectCompleted = strtoupper((string)($row['acordo_status'] ?? '')) === 'CONCLUIDO'
                    || strtolower((string)($project['statusContratacao'] ?? '')) === 'concluido';
                $items[] = [
                    'id' => $row['projeto_id'],
                    'titulo' => $project['titulo'] ?? 'Projeto sem título',
                    'papel' => $row['papel'],
                    'papelRotulo' => $row['papel'] === 'publicado' ? 'Publicado' : 'Candidatura',
                    'status' => $projectCompleted
                        ? 'concluido'
                        : ($row['papel'] === 'candidatura'
                            ? ($proposal['status'] ?? $project['statusContratacao'] ?? 'pendente')
                            : ($project['statusContratacao'] ?? 'aberto')),
                    'ocultoEm' => $row['oculto_em'],
                    'projeto' => $project,
                ];
            }
            api_responder(200, ['historico' => $items]);
        }

        $query = $pdo->query('SELECT id, dados_json, criador_id, criado_em FROM PLATAFORMA_PROJETO ORDER BY criado_em DESC');
        $completedQuery = $pdo->query("SELECT projeto_id FROM ACORDO_PROJETO WHERE status = 'CONCLUIDO'");
        $completed = array_fill_keys(array_column($completedQuery->fetchAll(), 'projeto_id'), true);
        $hideQuery = $pdo->prepare('SELECT projeto_id, papel FROM PROJETO_LISTA_OCULTA WHERE usuario_id = :usuario');
        $hideQuery->execute([':usuario' => $usuarioId]);
        $hidden = [];
        foreach ($hideQuery->fetchAll() as $item) {
            $hidden[$item['projeto_id'] . ':' . $item['papel']] = true;
        }
        $items = [];
        foreach ($query->fetchAll() as $row) {
            $project = json_decode((string)$row['dados_json'], true);
            if (!is_array($project)) {
                continue;
            }
            $owner = gestao_e_dono($project, $row, $usuarioId, (string)$usuario['email']);
            $proposals = array_values(array_filter(
                $project['listaPropostas'] ?? [],
                static fn($proposal): bool => is_array($proposal)
                    && gestao_proposta_pertence($proposal, $usuarioId, (string)$usuario['email'])
            ));
            $projectStatus = !empty($completed[$row['id']])
                ? 'concluido'
                : ($project['statusContratacao'] ?? 'aberto');
            if ($visao === 'publicados' && $owner && empty($hidden[$row['id'] . ':publicado'])) {
                $items[] = array_merge($project, [
                    'papel' => 'publicado',
                    'status' => $projectStatus,
                    'quantidadePropostas' => count($project['listaPropostas'] ?? []),
                    'criadoEm' => $row['criado_em'],
                ]);
            } elseif ($visao === 'candidaturas' && !$owner && $proposals && empty($hidden[$row['id'] . ':candidatura'])) {
                $proposal = end($proposals);
                $items[] = array_merge($project, [
                    'papel' => 'candidatura',
                    'status' => strtolower((string)$projectStatus) === 'concluido'
                        ? 'concluido'
                        : ($proposal['status'] ?? 'pendente'),
                    'proposta' => $proposal,
                    'chatId' => 'chat_' . $row['id'] . '_' . ($proposal['id'] ?? ''),
                ]);
            }
        }
        api_responder(200, ['projetos' => $items]);
    }

    if ($method === 'POST' && $acao === 'ocultar') {
        $projetoId = trim((string)($payload['projeto_id'] ?? ''));
        $papel = trim((string)($payload['papel'] ?? ''));
        if ($projetoId === '' || strlen($projetoId) > 80 || !in_array($papel, ['publicado', 'candidatura'], true)) {
            api_responder(400, ['erro' => 'Dados para ocultar o item inválidos.']);
        }
        $usuario = gestao_usuario($pdo, $usuarioId);
        $projectQuery = $pdo->prepare('SELECT id, dados_json, criador_id FROM PLATAFORMA_PROJETO WHERE id = :id');
        $projectQuery->execute([':id' => $projetoId]);
        $row = $projectQuery->fetch();
        if (!$row) {
            api_responder(404, ['erro' => 'Projeto não encontrado.']);
        }
        $project = json_decode((string)$row['dados_json'], true);
        $project = is_array($project) ? $project : [];
        $owner = gestao_e_dono($project, $row, $usuarioId, (string)$usuario['email']);
        $hasApplication = false;
        foreach (($project['listaPropostas'] ?? []) as $proposal) {
            if (is_array($proposal) && gestao_proposta_pertence($proposal, $usuarioId, (string)$usuario['email'])) {
                $hasApplication = true;
                break;
            }
        }
        if (($papel === 'publicado' && !$owner) || ($papel === 'candidatura' && (!$hasApplication || $owner))) {
            api_responder(403, ['erro' => 'Você não tem permissão para ocultar este item.']);
        }
        $insert = $pdo->prepare(
            'INSERT INTO PROJETO_LISTA_OCULTA (usuario_id, projeto_id, papel)
             VALUES (:usuario, :projeto, :papel)
             ON DUPLICATE KEY UPDATE oculto_em = CURRENT_TIMESTAMP'
        );
        $insert->execute([':usuario' => $usuarioId, ':projeto' => $projetoId, ':papel' => $papel]);
        api_responder(200, ['mensagem' => 'Item movido para o histórico.']);
    }

    if ($method === 'POST' && $acao === 'portfolio_adicionar') {
        $projetoId = trim((string)($payload['projeto_id'] ?? ''));
        $titulo = trim((string)($payload['titulo'] ?? ''));
        $descricao = trim((string)($payload['descricao'] ?? ''));
        $modalidade = strtolower(trim((string)($payload['modalidade'] ?? '')));
        $link = trim((string)($payload['link'] ?? ''));
        $observacao = trim((string)($payload['observacao'] ?? ''));
        if ($projetoId === '' || strlen($projetoId) > 80 || $titulo === '' || strlen($titulo) > 200 ||
            $descricao === '' || strlen($descricao) > 10000 ||
            !in_array($modalidade, ['digital', 'presencial'], true) || strlen($link) > 500 ||
            strlen($observacao) > 2000) {
            api_responder(400, ['erro' => 'Revise os campos e limites do item do portfólio.']);
        }
        if ($link !== '') {
            $url = filter_var($link, FILTER_VALIDATE_URL);
            $scheme = strtolower((string)parse_url($link, PHP_URL_SCHEME));
            if ($url === false || !in_array($scheme, ['http', 'https'], true)) {
                api_responder(400, ['erro' => 'Informe um link válido iniciado por http:// ou https://.']);
            }
        }
        $usuario = gestao_usuario($pdo, $usuarioId);
        $projectQuery = $pdo->prepare('SELECT id, dados_json, criador_id FROM PLATAFORMA_PROJETO WHERE id = :id');
        $projectQuery->execute([':id' => $projetoId]);
        $row = $projectQuery->fetch();
        if (!$row) {
            api_responder(404, ['erro' => 'Projeto não encontrado.']);
        }
        $project = json_decode((string)$row['dados_json'], true);
        $project = is_array($project) ? $project : [];
        $agreementQuery = $pdo->prepare(
            "SELECT status, freelancer_id FROM ACORDO_PROJETO WHERE projeto_id = :projeto AND status = 'CONCLUIDO'"
        );
        $agreementQuery->execute([':projeto' => $projetoId]);
        $agreement = $agreementQuery->fetch();
        $completed = strtolower((string)($project['statusContratacao'] ?? '')) === 'concluido' || (bool)$agreement;
        $owner = gestao_e_dono($project, $row, $usuarioId, (string)$usuario['email']);
        $freelancerAccepted = $agreement && (int)$agreement['freelancer_id'] === $usuarioId;
        foreach (($project['listaPropostas'] ?? []) as $proposal) {
            if (is_array($proposal) && gestao_proposta_pertence($proposal, $usuarioId, (string)$usuario['email']) &&
                strtolower((string)($proposal['status'] ?? '')) === 'aceita') {
                $freelancerAccepted = true;
                break;
            }
        }
        if (!$completed || (!$owner && !$freelancerAccepted)) {
            api_responder(403, ['erro' => 'Somente os participantes de um projeto concluído podem adicioná-lo ao portfólio.']);
        }
        $insert = $pdo->prepare(
            'INSERT INTO PORTFOLIO_ITEM (usuario_id, projeto_id, titulo, descricao, modalidade, link, observacao)
             VALUES (:usuario, :projeto, :titulo, :descricao, :modalidade, :link, :observacao)'
        );
        try {
            $insert->execute([
                ':usuario' => $usuarioId,
                ':projeto' => $projetoId,
                ':titulo' => $titulo,
                ':descricao' => $descricao,
                ':modalidade' => $modalidade,
                ':link' => $link !== '' ? $link : null,
                ':observacao' => $observacao !== '' ? $observacao : null,
            ]);
        } catch (PDOException $error) {
            if ((string)$error->getCode() === '23000') {
                api_responder(409, ['erro' => 'Este projeto já está no seu portfólio.']);
            }
            throw $error;
        }
        api_responder(201, ['itens' => gestao_listar_portfolio($pdo, $usuarioId)]);
    }

    if ($method === 'DELETE' && $acao === 'portfolio_remover') {
        $id = filter_var($payload['id_portfolio'] ?? $_GET['id_portfolio'] ?? null, FILTER_VALIDATE_INT);
        if (!$id || $id < 1) {
            api_responder(400, ['erro' => 'Item de portfólio inválido.']);
        }
        $delete = $pdo->prepare('DELETE FROM PORTFOLIO_ITEM WHERE id_portfolio = :id AND usuario_id = :usuario');
        $delete->execute([':id' => $id, ':usuario' => $usuarioId]);
        if (!$delete->rowCount()) {
            api_responder(404, ['erro' => 'Item não encontrado no seu portfólio.']);
        }
        api_responder(200, ['mensagem' => 'Item removido do portfólio.']);
    }

    if ($method === 'GET' && $acao === 'portfolio') {
        api_responder(200, ['itens' => gestao_listar_portfolio($pdo, $usuarioId)]);
    }

    api_responder(405, ['erro' => 'Método ou ação não permitidos.']);
} catch (PDOException $error) {
    error_log('Erro na gestão de projetos/portfólio PHP: ' . $error->getMessage());
    api_responder(500, ['erro' => 'Não foi possível concluir a operação.']);
}
