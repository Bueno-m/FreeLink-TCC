<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

$usuarioId = usuario_autenticado_id();
$projetoId = trim((string)($_GET['projeto_id'] ?? ''));
if ($projetoId === '' || strlen($projetoId) > 80) {
    api_responder(400, ['erro' => 'projeto_id inválido.']);
}

$pdo = freelink_db();

function carregar_acordo(PDO $pdo, string $projetoId, bool $lock = false): ?array
{
    $sql = 'SELECT * FROM ACORDO_PROJETO WHERE projeto_id = :projeto';
    if ($lock) {
        $sql .= ' FOR UPDATE';
    }
    $statement = $pdo->prepare($sql);
    $statement->execute([':projeto' => $projetoId]);
    $row = $statement->fetch();
    return $row ?: null;
}

function validar_participante(array $acordo, int $usuarioId): void
{
    if ($usuarioId !== (int)$acordo['criador_id'] && $usuarioId !== (int)$acordo['freelancer_id']) {
        api_responder(403, ['erro' => 'Você não participa deste acordo.']);
    }
}

function registrar_historico_acordo(PDO $pdo, array $acordo, int $usuarioId, string $evento, string $descricao, ?int $propostaId = null): void
{
    $statement = $pdo->prepare(
        'INSERT INTO ACORDO_HISTORICO
         (projeto_id, usuario_id, proposta_id, evento, descricao, escopo, valor, prazo, modalidade, status, status_servico)
         VALUES (:projeto, :usuario, :proposta, :evento, :descricao, :escopo, :valor, :prazo, :modalidade, :status, :status_servico)'
    );
    $statement->execute([
        ':projeto' => $acordo['projeto_id'],
        ':usuario' => $usuarioId,
        ':proposta' => $propostaId,
        ':evento' => $evento,
        ':descricao' => $descricao,
        ':escopo' => $acordo['escopo'] ?? null,
        ':valor' => $acordo['valor_acordado'] ?? null,
        ':prazo' => $acordo['prazo'] ?? null,
        ':modalidade' => $acordo['modalidade'] ?? null,
        ':status' => $acordo['status'] ?? null,
        ':status_servico' => $acordo['status_servico'] ?? null,
    ]);
}

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    $acordo = carregar_acordo($pdo, $projetoId);
    if (!$acordo) {
        api_responder(404, ['erro' => 'Este projeto ainda não tem um acordo.']);
    }
    validar_participante($acordo, $usuarioId);
    $history = $pdo->prepare(
        'SELECT e.etapa, e.descricao, e.criado_em, u.nome AS usuario_nome
         FROM ACORDO_ETAPA e LEFT JOIN USUARIO u ON u.id_usuario = e.usuario_id
         WHERE e.projeto_id = :projeto ORDER BY e.id_etapa'
    );
    $history->execute([':projeto' => $projetoId]);
    $versions = $pdo->prepare(
        'SELECT h.*, u.nome AS usuario_nome
         FROM ACORDO_HISTORICO h LEFT JOIN USUARIO u ON u.id_usuario = h.usuario_id
         WHERE h.projeto_id = :projeto ORDER BY h.id_historico'
    );
    $versions->execute([':projeto' => $projetoId]);
    api_responder(200, ['acordo' => $acordo, 'etapas' => $history->fetchAll(), 'historico' => $versions->fetchAll()]);
}

if ($_SERVER['REQUEST_METHOD'] === 'PUT') {
    $data = api_input();
    $escopo = trim((string)($data['escopo'] ?? ''));
    $prazo = trim((string)($data['prazo'] ?? ''));
    $modalidade = strtolower(trim((string)($data['modalidade'] ?? '')));
    $valor = filter_var($data['valor'] ?? null, FILTER_VALIDATE_FLOAT);
    if ($escopo === '' || strlen($escopo) > 10000 || $prazo === '' || strlen($prazo) > 160 ||
        $valor === false || $valor <= 0 || !in_array($modalidade, ['digital', 'presencial'], true)) {
        api_responder(400, ['erro' => 'Informe escopo, valor positivo, prazo e modalidade digital ou presencial.']);
    }

    try {
        $pdo->beginTransaction();
        $acordo = carregar_acordo($pdo, $projetoId, true);
        if (!$acordo) {
            $projectQuery = $pdo->prepare('SELECT dados_json, criador_id FROM PLATAFORMA_PROJETO WHERE id = :id FOR UPDATE');
            $projectQuery->execute([':id' => $projetoId]);
            $projectRow = $projectQuery->fetch();
            $project = $projectRow ? json_decode((string)$projectRow['dados_json'], true) : null;
            if (!is_array($project) || (int)$projectRow['criador_id'] !== $usuarioId ||
                empty($project['propostaAceitaId']) || empty($project['freelancerContratadoId'])) {
                $pdo->rollBack();
                api_responder(409, ['erro' => 'O resumo só pode ser criado após a aceitação de uma proposta pelo dono do projeto.']);
            }
            $freelancerId = (int)preg_replace('/\D/', '', (string)$project['freelancerContratadoId']);
            if (!empty($project['freelancerContratadoEmail'])) {
                $freeQuery = $pdo->prepare('SELECT id_usuario FROM USUARIO WHERE LOWER(email) = LOWER(:email)');
                $freeQuery->execute([':email' => $project['freelancerContratadoEmail']]);
                $freelancerId = (int)($freeQuery->fetchColumn() ?: 0);
            }
            if ($freelancerId <= 0) {
                $pdo->rollBack();
                api_responder(409, ['erro' => 'Não foi possível identificar o freelancer contratado.']);
            }
            $create = $pdo->prepare(
                'INSERT INTO ACORDO_PROJETO
                 (projeto_id, criador_id, freelancer_id, escopo, valor_acordado, prazo, modalidade)
                 VALUES (:projeto, :criador, :freelancer, :escopo, :valor, :prazo, :modalidade)'
            );
            $create->execute([
                ':projeto' => $projetoId,
                ':criador' => $usuarioId,
                ':freelancer' => $freelancerId,
                ':escopo' => $escopo,
                ':valor' => $valor,
                ':prazo' => $prazo,
                ':modalidade' => $modalidade,
            ]);
            $acordoCriado = carregar_acordo($pdo, $projetoId);
            if ($acordoCriado) {
                registrar_historico_acordo($pdo, $acordoCriado, $usuarioId, 'ACORDO_CRIADO', 'Resumo do acordo criado; aguardando confirmação mútua.');
            }
            $history = $pdo->prepare(
                "INSERT INTO ACORDO_ETAPA (projeto_id, usuario_id, etapa, descricao)
                 VALUES (:projeto, :usuario, 'ACORDO_CRIADO', 'Resumo do acordo criado; aguardando confirmação mútua.')"
            );
            $history->execute([':projeto' => $projetoId, ':usuario' => $usuarioId]);
            $pdo->commit();
            api_responder(200, ['exigeNovaConfirmacao' => false, 'acordo' => carregar_acordo($pdo, $projetoId)]);
        }

        validar_participante($acordo, $usuarioId);
        if (($acordo['status_servico'] ?? 'em_negociacao') !== 'em_negociacao') {
            $pdo->rollBack();
            api_responder(409, ['erro' => 'O resumo do acordo não pode ser alterado após o início do serviço.']);
        }
        $changed = $acordo['escopo'] !== $escopo || (float)$acordo['valor_acordado'] !== (float)$valor ||
            $acordo['prazo'] !== $prazo || $acordo['modalidade'] !== $modalidade;
        if ($changed) {
            $update = $pdo->prepare(
                "UPDATE ACORDO_PROJETO SET escopo = :escopo, valor_acordado = :valor, prazo = :prazo,
                    modalidade = :modalidade, confirmado_criador_em = NULL, confirmado_freelancer_em = NULL,
                    confirmado_execucao_criador_em = NULL, confirmado_execucao_freelancer_em = NULL,
                    confirmou_servico_criador_em = NULL, confirmou_servico_freelancer_em = NULL,
                    confirmou_quitacao_criador_em = NULL, confirmou_quitacao_freelancer_em = NULL,
                    quitado_concluido_em = NULL, status_servico = 'em_negociacao',
                    status = 'AGUARDANDO_CONFIRMACOES'
                 WHERE projeto_id = :projeto"
            );
            $update->execute([
                ':escopo' => $escopo,
                ':valor' => $valor,
                ':prazo' => $prazo,
                ':modalidade' => $modalidade,
                ':projeto' => $projetoId,
            ]);
            $history = $pdo->prepare(
                "INSERT INTO ACORDO_ETAPA (projeto_id, usuario_id, etapa, descricao)
                 VALUES (:projeto, :usuario, 'ACORDO_ALTERADO', 'Resumo alterado; ambas as partes precisam confirmar novamente.')"
            );
            $history->execute([':projeto' => $projetoId, ':usuario' => $usuarioId]);
            $acordoAtualizado = carregar_acordo($pdo, $projetoId);
            if ($acordoAtualizado) {
                registrar_historico_acordo($pdo, $acordoAtualizado, $usuarioId, 'ACORDO_ALTERADO', 'Resumo alterado; ambas as partes precisam confirmar novamente.');
            }
        }
        $pdo->commit();
        api_responder(200, ['exigeNovaConfirmacao' => $changed, 'acordo' => carregar_acordo($pdo, $projetoId)]);
    } catch (Throwable $error) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        error_log('Erro ao salvar acordo FreeLink: ' . $error->getMessage());
        api_responder(500, ['erro' => 'Não foi possível salvar o acordo.']);
    }
}

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $data = api_input();
    $action = (string)($data['acao'] ?? '');
    $description = trim((string)($data['descricao'] ?? ''));
    try {
        $pdo->beginTransaction();
        $acordo = carregar_acordo($pdo, $projetoId, true);
        if (!$acordo) {
            $pdo->rollBack();
            api_responder(404, ['erro' => 'Este projeto ainda não tem um acordo.']);
        }
        validar_participante($acordo, $usuarioId);
        if (($acordo['status_servico'] ?? 'em_negociacao') === 'quitado_concluido') {
            $pdo->rollBack();
            api_responder(409, ['erro' => 'Este acordo já foi concluído.']);
        }
        if ($acordo['status'] === 'CONCLUIDO' &&
            !in_array($action, ['confirmar_servico', 'confirmar_quitacao'], true)) {
            $pdo->rollBack();
            api_responder(409, ['erro' => 'O serviço já aguarda as confirmações finais.']);
        }

        if ($action === 'confirmar') {
            $column = (int)$acordo['criador_id'] === $usuarioId ? 'confirmado_criador_em' : 'confirmado_freelancer_em';
            $otherColumn = $column === 'confirmado_criador_em' ? 'confirmado_freelancer_em' : 'confirmado_criador_em';
            $status = !empty($acordo[$otherColumn]) ? 'ATIVO' : 'AGUARDANDO_CONFIRMACOES';
            $update = $pdo->prepare("UPDATE ACORDO_PROJETO SET {$column} = COALESCE({$column}, CURRENT_TIMESTAMP), status = :status WHERE projeto_id = :projeto");
            $update->execute([':status' => $status, ':projeto' => $projetoId]);
            $historyDescription = $status === 'ATIVO' ? 'Confirmação mútua concluída.' : 'Uma das partes confirmou o acordo.';
        } elseif ($action === 'iniciar') {
            if ($acordo['status'] !== 'ATIVO') {
                $pdo->rollBack();
                api_responder(409, ['erro' => 'As duas partes precisam confirmar o acordo antes do início.']);
            }
            $update = $pdo->prepare("UPDATE ACORDO_PROJETO SET status = 'EM_EXECUCAO', status_servico = 'em_andamento' WHERE projeto_id = :projeto");
            $update->execute([':projeto' => $projetoId]);
            $historyDescription = 'Execução iniciada.';
        } elseif ($action === 'registrar_entrega') {
            if ($acordo['modalidade'] !== 'digital' || (int)$acordo['freelancer_id'] !== $usuarioId ||
                $acordo['status'] !== 'EM_EXECUCAO' || $description === '') {
                $pdo->rollBack();
                api_responder(409, ['erro' => 'Somente o freelancer pode descrever uma entrega digital em execução.']);
            }
            $update = $pdo->prepare(
                "UPDATE ACORDO_PROJETO SET status = 'ENTREGA_REGISTRADA',
                    status_servico = 'aguardando_quitacao' WHERE projeto_id = :projeto"
            );
            $update->execute([':projeto' => $projetoId]);
            $historyDescription = $description;
        } elseif ($action === 'confirmar_entrega') {
            if ($acordo['modalidade'] !== 'digital' || (int)$acordo['criador_id'] !== $usuarioId ||
                $acordo['status'] !== 'ENTREGA_REGISTRADA') {
                $pdo->rollBack();
                api_responder(409, ['erro' => 'O contratante confirma a entrega digital após o registro do freelancer.']);
            }
            $update = $pdo->prepare(
                "UPDATE ACORDO_PROJETO SET
                    confirmou_servico_criador_em = COALESCE(confirmou_servico_criador_em, CURRENT_TIMESTAMP),
                    status_servico = 'aguardando_quitacao' WHERE projeto_id = :projeto"
            );
            $update->execute([':projeto' => $projetoId]);
            $historyDescription = 'Contratante confirmou o serviço concluído; aguardando confirmação de acerto das partes.';
        } elseif ($action === 'confirmar_execucao') {
            if ($acordo['modalidade'] !== 'presencial' || $acordo['status'] !== 'EM_EXECUCAO') {
                $pdo->rollBack();
                api_responder(409, ['erro' => 'A confirmação no local exige um acordo presencial em execução.']);
            }
            $isCreator = (int)$acordo['criador_id'] === $usuarioId;
            $column = $isCreator ? 'confirmado_execucao_criador_em' : 'confirmado_execucao_freelancer_em';
            $serviceColumn = $isCreator ? 'confirmou_servico_criador_em' : 'confirmou_servico_freelancer_em';
            $update = $pdo->prepare(
                "UPDATE ACORDO_PROJETO SET {$column} = COALESCE({$column}, CURRENT_TIMESTAMP),
                    {$serviceColumn} = COALESCE({$serviceColumn}, CURRENT_TIMESTAMP),
                    status_servico = 'aguardando_quitacao' WHERE projeto_id = :projeto"
            );
            $update->execute([':projeto' => $projetoId]);
            $historyDescription = $description !== '' ? $description : 'Parte confirmou o serviço presencial concluído.';
        } elseif ($action === 'confirmar_servico' || $action === 'confirmar_quitacao') {
            $isCreator = (int)$acordo['criador_id'] === $usuarioId;
            $column = $action === 'confirmar_servico'
                ? ($isCreator ? 'confirmou_servico_criador_em' : 'confirmou_servico_freelancer_em')
                : ($isCreator ? 'confirmou_quitacao_criador_em' : 'confirmou_quitacao_freelancer_em');
            if ($action === 'confirmar_servico' &&
                !in_array($acordo['status_servico'], ['em_andamento', 'aguardando_quitacao'], true)) {
                $pdo->rollBack();
                api_responder(409, ['erro' => 'O serviço precisa estar em andamento antes da confirmação de conclusão.']);
            }
            if ($action === 'confirmar_quitacao' &&
                ($acordo['status_servico'] !== 'aguardando_quitacao' ||
                    empty($acordo['confirmou_servico_criador_em']) ||
                    empty($acordo['confirmou_servico_freelancer_em']))) {
                $pdo->rollBack();
                api_responder(409, ['erro' => 'Ambas as partes precisam confirmar o serviço concluído antes da quitação.']);
            }
            if (!empty($acordo[$column])) {
                $pdo->commit();
                api_responder(200, ['acordo' => carregar_acordo($pdo, $projetoId)]);
            }
            $confirmations = $acordo;
            $confirmations[$column] = true;
            $allConfirmed = !empty($confirmations['confirmou_servico_criador_em']) &&
                !empty($confirmations['confirmou_servico_freelancer_em']) &&
                !empty($confirmations['confirmou_quitacao_criador_em']) &&
                !empty($confirmations['confirmou_quitacao_freelancer_em']);
            $serviceStatus = $allConfirmed
                ? 'quitado_concluido'
                : ((isset($confirmations['confirmou_servico_criador_em']) && $confirmations['confirmou_servico_criador_em']) ||
                    (isset($confirmations['confirmou_servico_freelancer_em']) && $confirmations['confirmou_servico_freelancer_em'])
                    ? 'aguardando_quitacao'
                    : ($acordo['status_servico'] === 'em_andamento' ? 'em_andamento' : 'em_negociacao'));
            $update = $pdo->prepare(
                "UPDATE ACORDO_PROJETO SET {$column} = COALESCE({$column}, CURRENT_TIMESTAMP),
                    status_servico = :status_servico,
                    status = CASE WHEN :status_final = 'quitado_concluido' THEN 'CONCLUIDO' ELSE status END,
                    quitado_concluido_em = CASE WHEN :data_final = 'quitado_concluido'
                        THEN COALESCE(quitado_concluido_em, CURRENT_TIMESTAMP) ELSE quitado_concluido_em END
                 WHERE projeto_id = :projeto"
            );
            $update->execute([
                ':status_servico' => $serviceStatus,
                ':status_final' => $serviceStatus,
                ':data_final' => $serviceStatus,
                ':projeto' => $projetoId,
            ]);
            $role = $isCreator ? 'Contratante' : 'Freelancer';
            $historyDescription = $action === 'confirmar_servico'
                ? $role . ' confirmou o serviço concluído.'
                : $role . ' confirmou o acerto / sem pendências.';
        } else {
            $pdo->rollBack();
            api_responder(400, ['erro' => 'Ação de etapa inválida.']);
        }

        $stage = $pdo->prepare(
            'INSERT INTO ACORDO_ETAPA (projeto_id, usuario_id, etapa, descricao)
             VALUES (:projeto, :usuario, :etapa, :descricao)'
        );
        $stage->execute([
            ':projeto' => $projetoId,
            ':usuario' => $usuarioId,
            ':etapa' => strtoupper($action),
            ':descricao' => $historyDescription,
        ]);
        $acordoAtualizado = carregar_acordo($pdo, $projetoId);
        if ($acordoAtualizado) {
            registrar_historico_acordo($pdo, $acordoAtualizado, $usuarioId, strtoupper($action), $historyDescription);
        }
        if (($acordoAtualizado['status_servico'] ?? '') === 'quitado_concluido') {
            $project = $pdo->prepare('SELECT dados_json FROM PLATAFORMA_PROJETO WHERE id = :id FOR UPDATE');
            $project->execute([':id' => $projetoId]);
            $row = $project->fetch();
            if ($row) {
                $json = json_decode((string)$row['dados_json'], true);
                if (is_array($json)) {
                    $json['statusContratacao'] = 'concluido';
                    $json['entregaStatus'] = 'CONCLUIDO';
                    $saveProject = $pdo->prepare('UPDATE PLATAFORMA_PROJETO SET dados_json = :dados WHERE id = :id');
                    $saveProject->execute([
                        ':dados' => json_encode($json, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                        ':id' => $projetoId,
                    ]);
                }
            }
        }
        $pdo->commit();
        api_responder(200, ['acordo' => carregar_acordo($pdo, $projetoId)]);
    } catch (Throwable $error) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        error_log('Erro ao registrar etapa FreeLink: ' . $error->getMessage());
        api_responder(500, ['erro' => 'Não foi possível registrar a etapa.']);
    }
}

api_responder(405, ['erro' => 'Método não permitido.']);
