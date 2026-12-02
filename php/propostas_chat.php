<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

$usuarioId = usuario_autenticado_id();
$chatId = trim((string)($_GET['chat_id'] ?? ''));
if ($chatId === '' || strlen($chatId) > 120) {
    api_responder(400, ['erro' => 'chat_id inválido.']);
}

$pdo = freelink_db();

function proposta_chat_registrar_historico(PDO $pdo, string $projetoId, int $usuarioId, ?int $propostaId, string $evento, string $descricao, array $dados): void
{
    $statement = $pdo->prepare(
        'INSERT INTO ACORDO_HISTORICO
         (projeto_id, usuario_id, proposta_id, evento, descricao, escopo, valor, prazo, modalidade, status)
         VALUES (:projeto, :usuario, :proposta, :evento, :descricao, :escopo, :valor, :prazo, :modalidade, :status)'
    );
    $statement->execute([
        ':projeto' => $projetoId,
        ':usuario' => $usuarioId,
        ':proposta' => $propostaId,
        ':evento' => $evento,
        ':descricao' => $descricao,
        ':escopo' => $dados['escopo'] ?? null,
        ':valor' => $dados['valor'] ?? null,
        ':prazo' => $dados['prazo'] ?? null,
        ':modalidade' => $dados['modalidade'] ?? null,
        ':status' => $dados['status'] ?? null,
    ]);
}

$roomQuery = $pdo->prepare('SELECT * FROM CHAT_SALA WHERE id_sala = :chat');
$roomQuery->execute([':chat' => $chatId]);
$room = $roomQuery->fetch();
if (!$room || empty($room['projeto_id'])) {
    api_responder(404, ['erro' => 'Conversa de projeto não encontrada.']);
}

$participants = $pdo->prepare(
    'SELECT id_usuario, nome, email
     FROM USUARIO
     WHERE LOWER(email) IN (LOWER(:email1), LOWER(:email2))'
);
$participants->execute([
    ':email1' => (string)$room['participante1_email'],
    ':email2' => (string)$room['participante2_email'],
]);
$users = $participants->fetchAll();
$byEmail = [];
foreach ($users as $user) {
    $byEmail[strtolower((string)$user['email'])] = $user;
}
$email1 = strtolower((string)$room['participante1_email']);
$email2 = strtolower((string)$room['participante2_email']);
$user1 = $byEmail[$email1] ?? null;
$user2 = $byEmail[$email2] ?? null;
if (!$user1 || !$user2 || (int)$user1['id_usuario'] === (int)$user2['id_usuario'] ||
    !in_array($usuarioId, [(int)$user1['id_usuario'], (int)$user2['id_usuario']], true)) {
    api_responder(403, ['erro' => 'Você não participa desta conversa.']);
}

$projectQuery = $pdo->prepare('SELECT id, criador_id, dados_json FROM PLATAFORMA_PROJETO WHERE id = :id');
$projectQuery->execute([':id' => (string)$room['projeto_id']]);
$projectRow = $projectQuery->fetch();
$project = $projectRow ? json_decode((string)$projectRow['dados_json'], true) : null;
if (!$projectRow || !is_array($project)) {
    api_responder(404, ['erro' => 'Projeto não encontrado.']);
}
$creatorId = (int)preg_replace('/\D/', '', (string)($projectRow['criador_id'] ?: ($project['criadorId'] ?? '')));
$creatorEmail = strtolower((string)($project['criadorEmail'] ?? ''));
$creator = ($creatorId > 0 && $creatorId === (int)$user1['id_usuario']) || $creatorEmail === $email1
    ? $user1
    : ((($creatorId > 0 && $creatorId === (int)$user2['id_usuario']) || $creatorEmail === $email2) ? $user2 : null);
if (!$creator) {
    api_responder(403, ['erro' => 'A conversa não corresponde ao dono deste projeto.']);
}
$freelancer = (int)$creator['id_usuario'] === (int)$user1['id_usuario'] ? $user2 : $user1;

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    $query = $pdo->prepare(
        'SELECT p.*, remetente.nome AS remetente_nome, destinatario.nome AS destinatario_nome
         FROM ACORDO_PROPOSTA p
         JOIN USUARIO remetente ON remetente.id_usuario = p.remetente_id
         JOIN USUARIO destinatario ON destinatario.id_usuario = p.destinatario_id
         WHERE p.chat_id = :chat
         ORDER BY p.id_proposta ASC'
    );
    $query->execute([':chat' => $chatId]);
    $history = $pdo->prepare(
        'SELECT h.*, u.nome AS usuario_nome
         FROM ACORDO_HISTORICO h LEFT JOIN USUARIO u ON u.id_usuario = h.usuario_id
         WHERE h.projeto_id = :projeto ORDER BY h.id_historico'
    );
    $history->execute([':projeto' => (string)$room['projeto_id']]);
    api_responder(200, ['propostas' => $query->fetchAll(), 'historico' => $history->fetchAll()]);
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    api_responder(405, ['erro' => 'Método não permitido.']);
}

$data = api_input();
$action = (string)($data['acao'] ?? 'enviar');
try {
    $pdo->beginTransaction();
    $roomLock = $pdo->prepare('SELECT id_sala FROM CHAT_SALA WHERE id_sala = :chat FOR UPDATE');
    $roomLock->execute([':chat' => $chatId]);
    if (!$roomLock->fetch()) {
        $pdo->rollBack();
        api_responder(404, ['erro' => 'Conversa não encontrada.']);
    }

    if ($action === 'aceitar') {
        $proposalId = filter_var($data['proposta_id'] ?? null, FILTER_VALIDATE_INT);
        if (!$proposalId) {
            $pdo->rollBack();
            api_responder(400, ['erro' => 'proposta_id inválido.']);
        }
        $proposalQuery = $pdo->prepare('SELECT * FROM ACORDO_PROPOSTA WHERE id_proposta = :id AND chat_id = :chat FOR UPDATE');
        $proposalQuery->execute([':id' => $proposalId, ':chat' => $chatId]);
        $proposal = $proposalQuery->fetch();
        if (!$proposal || (int)$proposal['destinatario_id'] !== $usuarioId || $proposal['status'] !== 'PENDENTE') {
            $pdo->rollBack();
            api_responder(409, ['erro' => 'Esta proposta não está disponível para aceite por você.']);
        }

        $agreementQuery = $pdo->prepare('SELECT * FROM ACORDO_PROJETO WHERE projeto_id = :projeto FOR UPDATE');
        $agreementQuery->execute([':projeto' => (string)$room['projeto_id']]);
        $agreement = $agreementQuery->fetch();
        if ($agreement && (
            (int)$agreement['criador_id'] !== (int)$creator['id_usuario'] ||
            (int)$agreement['freelancer_id'] !== (int)$freelancer['id_usuario'] ||
            $agreement['status'] === 'CONCLUIDO'
        )) {
            $pdo->rollBack();
            api_responder(409, ['erro' => 'Este acordo não pode receber novas propostas.']);
        }

        $supersededQuery = $pdo->prepare(
            "SELECT * FROM ACORDO_PROPOSTA
             WHERE chat_id = :chat AND status = 'PENDENTE' AND id_proposta <> :id FOR UPDATE"
        );
        $supersededQuery->execute([':chat' => $chatId, ':id' => $proposalId]);
        $superseded = $supersededQuery->fetchAll();
        $supersede = $pdo->prepare("UPDATE ACORDO_PROPOSTA SET status = 'SUBSTITUIDA' WHERE chat_id = :chat AND status = 'PENDENTE' AND id_proposta <> :id");
        $supersede->execute([':chat' => $chatId, ':id' => $proposalId]);
        foreach ($superseded as $previous) {
            proposta_chat_registrar_historico(
                $pdo,
                (string)$room['projeto_id'],
                $usuarioId,
                (int)$previous['id_proposta'],
                'PROPOSTA_SUBSTITUIDA',
                'Proposta anterior substituída pela proposta aceita.',
                array_merge($previous, ['status' => 'SUBSTITUIDA'])
            );
        }
        $accept = $pdo->prepare("UPDATE ACORDO_PROPOSTA SET status = 'ACEITA' WHERE id_proposta = :id");
        $accept->execute([':id' => $proposalId]);
        if ($agreement) {
            $save = $pdo->prepare(
                "UPDATE ACORDO_PROJETO SET escopo = :escopo, valor_acordado = :valor, prazo = :prazo,
                 modalidade = :modalidade, confirmado_criador_em = NULL, confirmado_freelancer_em = NULL,
                 confirmado_execucao_criador_em = NULL, confirmado_execucao_freelancer_em = NULL,
                 status = 'AGUARDANDO_CONFIRMACOES'
                 WHERE projeto_id = :projeto"
            );
        } else {
            $save = $pdo->prepare(
                "INSERT INTO ACORDO_PROJETO
                 (projeto_id, criador_id, freelancer_id, escopo, valor_acordado, prazo, modalidade)
                 VALUES (:projeto, :criador, :freelancer, :escopo, :valor, :prazo, :modalidade)"
            );
        }
        $params = [
            ':projeto' => (string)$room['projeto_id'],
            ':escopo' => $proposal['escopo'],
            ':valor' => $proposal['valor'],
            ':prazo' => $proposal['prazo'],
            ':modalidade' => $proposal['modalidade'],
        ];
        if (!$agreement) {
            $params[':criador'] = (int)$creator['id_usuario'];
            $params[':freelancer'] = (int)$freelancer['id_usuario'];
        }
        $save->execute($params);
        $status = 'AGUARDANDO_CONFIRMACOES';
        $stage = $pdo->prepare(
            "INSERT INTO ACORDO_ETAPA (projeto_id, usuario_id, etapa, descricao)
             VALUES (:projeto, :usuario, 'PROPOSTA_ACEITA', 'Proposta aceita no chat; ambas as partes precisam confirmar o novo resumo.')"
        );
        $stage->execute([':projeto' => (string)$room['projeto_id'], ':usuario' => $usuarioId]);
        proposta_chat_registrar_historico(
            $pdo,
            (string)$room['projeto_id'],
            $usuarioId,
            (int)$proposalId,
            'PROPOSTA_ACEITA',
            'Proposta aceita; aguardando confirmação mútua do acordo.',
            array_merge($proposal, ['status' => $status])
        );
        $projectLock = $pdo->prepare('SELECT dados_json FROM PLATAFORMA_PROJETO WHERE id = :id FOR UPDATE');
        $projectLock->execute([':id' => (string)$room['projeto_id']]);
        $projectData = json_decode((string)$projectLock->fetchColumn(), true);
        if (is_array($projectData)) {
            $projectData['statusContratacao'] = 'em_andamento';
            $projectData['freelancerContratado'] = (string)$freelancer['nome'];
            $projectData['freelancerContratadoId'] = 'db_' . (int)$freelancer['id_usuario'];
            $projectData['freelancerContratadoEmail'] = (string)$freelancer['email'];
            $projectData['propostaChatAceitaId'] = (string)$proposalId;
            $projectData['entregaStatus'] = 'EM_EXECUCAO';
            $projectData['pagamentoStatus'] = 'DIRETO_ENTRE_AS_PARTES';
            $saveProject = $pdo->prepare(
                'UPDATE PLATAFORMA_PROJETO SET dados_json = :dados WHERE id = :id'
            );
            $saveProject->execute([
                ':dados' => json_encode($projectData, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                ':id' => (string)$room['projeto_id'],
            ]);
        }
        $pdo->commit();
        api_responder(200, ['mensagem' => 'Proposta aceita. O resumo do acordo precisa de confirmação mútua.']);
    }

    if ($action !== 'enviar' || (int)$creator['id_usuario'] === (int)$freelancer['id_usuario']) {
        $pdo->rollBack();
        api_responder(400, ['erro' => 'Ação de proposta inválida.']);
    }
    $existingAgreement = $pdo->prepare('SELECT status FROM ACORDO_PROJETO WHERE projeto_id = :projeto FOR UPDATE');
    $existingAgreement->execute([':projeto' => (string)$room['projeto_id']]);
    if ($existingAgreement->fetchColumn() === 'CONCLUIDO') {
        $pdo->rollBack();
        api_responder(409, ['erro' => 'Um acordo concluído não pode receber novas propostas.']);
    }
    $escopo = trim((string)($data['escopo'] ?? ''));
    $prazo = trim((string)($data['prazo'] ?? ''));
    $modalidade = strtolower(trim((string)($data['modalidade'] ?? '')));
    $valor = filter_var($data['valor'] ?? null, FILTER_VALIDATE_FLOAT);
    if ($escopo === '' || strlen($escopo) > 10000 || $prazo === '' || strlen($prazo) > 160 ||
        $valor === false || $valor <= 0 || !in_array($modalidade, ['digital', 'presencial'], true)) {
        $pdo->rollBack();
        api_responder(400, ['erro' => 'Informe escopo, valor positivo, prazo e modalidade digital ou presencial.']);
    }
    $agreementQuery = $pdo->prepare('SELECT status FROM ACORDO_PROJETO WHERE projeto_id = :projeto FOR UPDATE');
    $agreementQuery->execute([':projeto' => (string)$room['projeto_id']]);
    if ($agreementQuery->fetchColumn() === 'CONCLUIDO') {
        $pdo->rollBack();
        api_responder(409, ['erro' => 'Um acordo concluído não pode receber novas propostas.']);
    }
    $supersededQuery = $pdo->prepare("SELECT * FROM ACORDO_PROPOSTA WHERE chat_id = :chat AND status = 'PENDENTE' FOR UPDATE");
    $supersededQuery->execute([':chat' => $chatId]);
    $superseded = $supersededQuery->fetchAll();
    $supersede = $pdo->prepare("UPDATE ACORDO_PROPOSTA SET status = 'SUBSTITUIDA' WHERE chat_id = :chat AND status = 'PENDENTE'");
    $supersede->execute([':chat' => $chatId]);
    foreach ($superseded as $previous) {
        proposta_chat_registrar_historico(
            $pdo,
            (string)$room['projeto_id'],
            $usuarioId,
            (int)$previous['id_proposta'],
            'PROPOSTA_SUBSTITUIDA',
            'Proposta pendente substituída por uma nova proposta/contraproposta.',
            array_merge($previous, ['status' => 'SUBSTITUIDA'])
        );
    }
    $recipientId = $usuarioId === (int)$user1['id_usuario'] ? (int)$user2['id_usuario'] : (int)$user1['id_usuario'];
    $insert = $pdo->prepare(
        "INSERT INTO ACORDO_PROPOSTA
         (projeto_id, chat_id, remetente_id, destinatario_id, escopo, valor, prazo, modalidade, status)
         VALUES (:projeto, :chat, :remetente, :destinatario, :escopo, :valor, :prazo, :modalidade, 'PENDENTE')"
    );
    $insert->execute([
        ':projeto' => (string)$room['projeto_id'],
        ':chat' => $chatId,
        ':remetente' => $usuarioId,
        ':destinatario' => $recipientId,
        ':escopo' => $escopo,
        ':valor' => $valor,
        ':prazo' => $prazo,
        ':modalidade' => $modalidade,
    ]);
    $proposalId = (int)$pdo->lastInsertId();
    proposta_chat_registrar_historico(
        $pdo,
        (string)$room['projeto_id'],
        $usuarioId,
        $proposalId,
        'PROPOSTA_ENVIADA',
        'Nova proposta enviada no chat.',
        ['escopo' => $escopo, 'valor' => $valor, 'prazo' => $prazo, 'modalidade' => $modalidade, 'status' => 'PROPOSTA_PENDENTE']
    );
    $pdo->commit();
    api_responder(201, ['mensagem' => 'Proposta enviada.', 'id_proposta' => $proposalId]);
} catch (Throwable $error) {
    if ($pdo->inTransaction()) {
        $pdo->rollBack();
    }
    error_log('Erro ao processar proposta do chat: ' . $error->getMessage());
    api_responder(500, ['erro' => 'Não foi possível processar a proposta.']);
}
