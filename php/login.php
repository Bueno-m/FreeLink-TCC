<?php
declare(strict_types=1);
require __DIR__ . '/bootstrap.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    api_responder(405, ['erro' => 'Método não permitido.']);
}
$data = api_input();
$email = strtolower(trim((string)($data['email'] ?? '')));
$password = (string)($data['senha'] ?? '');
$secret = getenv('AUTH_SECRET') ?: '';
if (!filter_var($email, FILTER_VALIDATE_EMAIL) || $password === '') {
    api_responder(400, ['erro' => 'Informe e-mail e senha.']);
}
if ($secret === '') {
    api_responder(503, ['erro' => 'AUTH_SECRET não configurado.']);
}

try {
    $statement = freelink_db()->prepare(
        'SELECT id_usuario, nome, email, senha, tipo_usuario, telefone, cidade_regiao, cpf, cnpj
         FROM USUARIO WHERE LOWER(email) = LOWER(:email) LIMIT 1'
    );
    $statement->execute([':email' => $email]);
    $user = $statement->fetch();
    if (!$user || !password_verify($password, (string)$user['senha'])) {
        api_responder(401, ['erro' => 'E-mail ou senha incorretos.']);
    }

    $body = rtrim(strtr(base64_encode(json_encode([
        'id' => (int)$user['id_usuario'],
        'exp' => (int)(microtime(true) * 1000) + 30 * 24 * 60 * 60 * 1000,
    ], JSON_UNESCAPED_SLASHES)), '+/', '-_'), '=');
    $signature = rtrim(strtr(base64_encode(hash_hmac('sha256', $body, $secret, true)), '+/', '-_'), '=');
    api_responder(200, [
        'token' => $body . '.' . $signature,
        'usuario' => [
            'id' => (int)$user['id_usuario'],
            'nome' => $user['nome'],
            'email' => $user['email'],
            'tipo_usuario' => $user['tipo_usuario'],
            'perfil' => [
                'nome' => $user['nome'],
                'telefone' => $user['telefone'],
                'cidade' => $user['cidade_regiao'],
                'localizacao' => $user['cidade_regiao'],
                'cpf' => $user['cpf'],
                'cnpj' => $user['cnpj'],
                'empresa' => $user['tipo_usuario'] === 'CLIENTE' ? $user['nome'] : null,
            ],
        ],
    ]);
} catch (Throwable $error) {
    error_log('Erro de login FreeLink: ' . $error->getMessage());
    api_responder(500, ['erro' => 'Não foi possível realizar o login.']);
}
