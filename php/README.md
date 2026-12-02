# Endpoints PHP/MySQL

Este diretório contém uma implementação PHP para instalações MySQL do fluxo de cadastro, publicação e acordo. A aplicação que já existe neste repositório continua executando por `server.js` e PostgreSQL; estes endpoints não substituem o servidor Node automaticamente.

## Preparação

1. Aplique uma única vez `../sql/mysql/atualizacoes_freelink.sql` sobre o banco que já contém `USUARIO` e `PLATAFORMA_PROJETO`.
2. Configure as variáveis `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASS` e `AUTH_SECRET` no ambiente PHP. Use o mesmo `AUTH_SECRET` nos endpoints PHP que compartilham o token da aplicação.
3. Use PHP 8.1 ou superior com as extensões PDO e PDO MySQL habilitadas.
4. Configure o servidor HTTP para encaminhar as rotas da aplicação aos arquivos PHP abaixo, preservando o corpo JSON e o cabeçalho `Authorization: Bearer`.

| Operação | Arquivo | Método |
|---|---|---|
| Criar conta (CPF ou CNPJ) | `cadastro.php` | POST |
| Entrar com senha (`password_verify`) | `login.php` | POST |
| Publicar projeto autenticado | `projetos.php` | POST |
| Consultar, editar e confirmar acordo/etapas | `acordos.php?projeto_id={id}` | GET, PUT, POST |

O cadastro recebe `nome`, `email`, `senha`, `tipo` (`freelancer` ou `contratante`), `telefone`, `cidade`, e `cpf` ou `cnpj`. As consultas SQL usam parâmetros PDO; senha é persistida com `password_hash`.
