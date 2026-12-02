<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    api_responder(405, ['erro' => 'Método não permitido.']);
}

$data = api_input();
$name = trim((string)($data['nome'] ?? ''));
$email = strtolower(trim((string)($data['email'] ?? '')));
$password = (string)($data['senha'] ?? '');
$type = ($data['tipo'] ?? '') === 'contratante' ? 'CLIENTE' : 'FREELANCER';
$phone = preg_replace('/\D/', '', (string)($data['telefone'] ?? ''));
$city = trim((string)($data['cidade'] ?? ''));
$cpf = preg_replace('/\D/', '', (string)($data['cpf'] ?? ''));
$cnpj = preg_replace('/\D/', '', (string)($data['cnpj'] ?? ''));

if ($name === '' || !filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($password) < 6 || strlen($password) > 200) {
    api_responder(400, ['erro' => 'Informe nome, e-mail válido e senha entre 6 e 200 caracteres.']);
}
if (strlen($phone) < 10 || strlen($phone) > 11 || $city === '') {
    api_responder(400, ['erro' => 'Telefone/WhatsApp com DDD e cidade/região são obrigatórios.']);
}
if ($type === 'FREELANCER' && !validar_cpf($cpf)) {
    api_responder(400, ['erro' => 'CPF inválido.']);
}
if ($type === 'CLIENTE' && !validar_cnpj($cnpj)) {
    api_responder(400, ['erro' => 'CNPJ inválido.']);
}
$secret = getenv('AUTH_SECRET') ?: '';
if ($secret === '') {
    api_responder(503, ['erro' => 'AUTH_SECRET não configurado.']);
}

try {
    $pdo = freelink_db();
    $statement = $pdo->prepare(
        'INSERT INTO USUARIO (nome, email, senha, telefone, cpf, cnpj, cidade_regiao, tipo_usuario)
         VALUES (:nome, :email, :senha, :telefone, :cpf, :cnpj, :cidade, :tipo)'
    );
    $statement->execute([
        ':nome' => $name,
        ':email' => $email,
        ':senha' => password_hash($password, PASSWORD_DEFAULT),
        ':telefone' => $phone,
        ':cpf' => $type === 'FREELANCER' ? $cpf : null,
        ':cnpj' => $type === 'CLIENTE' ? $cnpj : null,
        ':cidade' => $city,
        ':tipo' => $type,
    ]);

    $id = (int)$pdo->lastInsertId();
    $body = rtrim(strtr(base64_encode(json_encode([
        'id' => $id,
        'exp' => (int)(microtime(true) * 1000) + 30 * 24 * 60 * 60 * 1000,
    ], JSON_UNESCAPED_SLASHES)), '+/', '-_'), '=');
    $signature = rtrim(strtr(base64_encode(hash_hmac('sha256', $body, $secret, true)), '+/', '-_'), '=');

    api_responder(201, [
        'mensagem' => 'Cadastro realizado com sucesso.',
        'token' => $body . '.' . $signature,
        'usuario' => [
            'id' => $id,
            'nome' => $name,
            'email' => $email,
            'tipo_usuario' => $type,
            'perfil' => [
                'nome' => $name,
                'telefone' => $phone,
                'cidade' => $city,
                'localizacao' => $city,
                'cpf' => $type === 'FREELANCER' ? $cpf : null,
                'cnpj' => $type === 'CLIENTE' ? $cnpj : null,
                'empresa' => $type === 'CLIENTE' ? $name : null,
            ],
        ],
    ]);
} catch (PDOException $error) {
    if ((string)$error->getCode() === '23000') {
        api_responder(409, ['erro' => 'E-mail, CPF ou CNPJ já cadastrado.']);
    }
    error_log('Erro ao criar conta FreeLink: ' . $error->getMessage());
    api_responder(500, ['erro' => 'Não foi possível criar a conta.']);
}
