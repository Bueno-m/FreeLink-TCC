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
| Consultar, editar, confirmar acordo/etapas e listar versões | `acordos.php?projeto_id={id}` | GET, PUT, POST |
| Listar propostas e histórico do chat; enviar proposta/contraproposta; aceitar proposta | `propostas_chat.php?chat_id={id}` | GET, POST |

O cadastro recebe `nome`, `email`, `senha`, `tipo` (`freelancer` ou `contratante`), `telefone`, `cidade`, e `cpf` ou `cnpj`. As consultas SQL usam parâmetros PDO; senha é persistida com `password_hash`.

Propostas do chat recebem `escopo`, `valor`, `prazo` e `modalidade` (`digital` ou `presencial`). Para aceitar, envie `{"acao":"aceitar","proposta_id":123}` ao endpoint de propostas. Novas propostas substituem a proposta pendente anterior e ficam disponíveis para aceite somente pelo destinatário. A migração MySQL cria `ACORDO_PROPOSTA` e `ACORDO_HISTORICO`; o endpoint de acordo retorna também as versões, autor e data/hora.

O acompanhamento do serviço usa `status_servico`: `em_negociacao`, `em_andamento`, `aguardando_quitacao` e `quitado_concluido`. Após iniciar, cada parte confirma separadamente o serviço concluído (`{"acao":"confirmar_servico"}`) e o acerto/ausência de pendências (`{"acao":"confirmar_quitacao"}`). O acordo só é concluído quando as quatro confirmações estão registradas; cada confirmação fica no histórico com autor e horário. O acerto financeiro é feito diretamente entre as partes, sem carteira ou custódia do FreeLink. A migração MySQL adiciona as colunas de confirmação e estado; acordos legados já marcados como concluídos são migrados para `aguardando_quitacao`, sem presumir quitação.
