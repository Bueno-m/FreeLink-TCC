<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    api_responder(405, ['erro' => 'Método não permitido.']);
}

$usuarioId = usuario_autenticado_id();
$payload = api_input();
$projeto = $payload['projeto'] ?? null;
if (!is_array($projeto)) {
    api_responder(400, ['erro' => 'Dados do projeto inválidos.']);
}

$id = trim((string)($projeto['id'] ?? ''));
$titulo = trim((string)($projeto['titulo'] ?? ''));
$descricao = trim((string)($projeto['descricao'] ?? ''));
$valorTexto = preg_replace('/[^\d,.-]/', '', (string)($projeto['orcamento'] ?? '0'));
if (str_contains($valorTexto, ',')) {
    $valorTexto = str_replace(',', '.', str_replace('.', '', $valorTexto));
}
$orcamento = (float)$valorTexto;
if ($id === '' || strlen($id) > 80 || $titulo === '' || $descricao === '' || $orcamento <= 0) {
    api_responder(400, ['erro' => 'Informe título, descrição e orçamento positivo para o projeto.']);
}

try {
    $pdo = freelink_db();
    $userQuery = $pdo->prepare('SELECT id_usuario, nome, email, perfil_json FROM USUARIO WHERE id_usuario = :id');
    $userQuery->execute([':id' => $usuarioId]);
    $user = $userQuery->fetch();
    if (!$user) {
        api_responder(401, ['erro' => 'Usuário inválido.']);
    }

    $profile = json_decode((string)($user['perfil_json'] ?? ''), true);
    $profile = is_array($profile) ? $profile : [];
    $projeto['criadorId'] = 'db_' . $usuarioId;
    $projeto['criadorEmail'] = $user['email'];
    $projeto['empresa'] = $profile['empresa'] ?? $user['nome'];
    $projeto['statusContratacao'] = 'aberto';
    $projeto['propostas'] = 0;
    $projeto['listaPropostas'] = [];

    $insert = $pdo->prepare(
        'INSERT INTO PLATAFORMA_PROJETO (id, dados_json, criador_id)
         VALUES (:id, :dados, :criador)'
    );
    $insert->execute([
        ':id' => $id,
        ':dados' => json_encode($projeto, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
        ':criador' => (string)$usuarioId,
    ]);
    api_responder(201, ['mensagem' => 'Projeto publicado. Pagamento direto entre as partes.', 'projeto' => $projeto]);
} catch (PDOException $error) {
    if ((string)$error->getCode() === '23000') {
        api_responder(409, ['erro' => 'Já existe um projeto com este identificador.']);
    }
    error_log('Erro ao publicar projeto FreeLink: ' . $error->getMessage());
    api_responder(500, ['erro' => 'Não foi possível publicar o projeto.']);
}
