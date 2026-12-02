<?php
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');

function freelink_db(): PDO
{
    static $pdo = null;
    if ($pdo instanceof PDO) {
        return $pdo;
    }

    $host = getenv('DB_HOST') ?: '127.0.0.1';
    $name = getenv('DB_NAME') ?: 'freelink_db';
    $user = getenv('DB_USER') ?: 'root';
    $pass = getenv('DB_PASS') ?: '';
    $pdo = new PDO(
        "mysql:host={$host};dbname={$name};charset=utf8mb4",
        $user,
        $pass,
        [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ]
    );
    return $pdo;
}

function api_responder(int $status, array $payload): never
{
    http_response_code($status);
    echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function api_input(): array
{
    $json = json_decode(file_get_contents('php://input') ?: '', true);
    return is_array($json) ? $json : [];
}

function usuario_autenticado_id(): int
{
    $header = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    if (!preg_match('/^Bearer\s+([A-Za-z0-9._-]+)$/', $header, $match)) {
        api_responder(401, ['erro' => 'Não autenticado.']);
    }

    $secret = getenv('AUTH_SECRET') ?: '';
    if ($secret === '') {
        api_responder(503, ['erro' => 'AUTH_SECRET não configurado.']);
    }

    [$body, $signature] = array_pad(explode('.', $match[1], 2), 2, '');
    $expected = rtrim(strtr(base64_encode(hash_hmac('sha256', $body, $secret, true)), '+/', '-_'), '=');
    if ($body === '' || $signature === '' || !hash_equals($expected, $signature)) {
        api_responder(401, ['erro' => 'Sessão inválida.']);
    }

    $decoded = base64_decode(strtr($body, '-_', '+/'), true);
    $claims = $decoded === false ? null : json_decode($decoded, true);
    if (!is_array($claims) || !isset($claims['id'], $claims['exp']) || (int)$claims['exp'] < (int)(microtime(true) * 1000)) {
        api_responder(401, ['erro' => 'Sessão expirada.']);
    }
    return (int)$claims['id'];
}

function validar_cpf(string $valor): bool
{
    $cpf = preg_replace('/\D/', '', $valor);
    if (strlen($cpf) !== 11 || preg_match('/^(\d)\1{10}$/', $cpf)) {
        return false;
    }
    for ($t = 9; $t < 11; $t++) {
        $sum = 0;
        for ($i = 0; $i < $t; $i++) {
            $sum += (int)$cpf[$i] * ($t + 1 - $i);
        }
        if (((($sum * 10) % 11) % 10) !== (int)$cpf[$t]) {
            return false;
        }
    }
    return true;
}

function validar_cnpj(string $valor): bool
{
    $cnpj = preg_replace('/\D/', '', $valor);
    if (strlen($cnpj) !== 14 || preg_match('/^(\d)\1{13}$/', $cnpj)) {
        return false;
    }
    $calculate = static function (string $digits, array $weights): int {
        $sum = 0;
        foreach ($weights as $index => $weight) {
            $sum += (int)$digits[$index] * $weight;
        }
        $remainder = $sum % 11;
        return $remainder < 2 ? 0 : 11 - $remainder;
    };
    return $calculate($cnpj, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === (int)$cnpj[12]
        && $calculate($cnpj, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === (int)$cnpj[13];
}
