-- Execute este script conectado ao banco freelink_db no PostgreSQL
-- Exemplo: createdb -U postgres freelink_db && psql -U postgres -d freelink_db -f freelink_db.sql

CREATE TABLE IF NOT EXISTS LOCALIZACAO (
    id_localizacao SERIAL PRIMARY KEY,
    estado CHAR(2) NOT NULL,
    cidade VARCHAR(100) NOT NULL,
    bairro VARCHAR(100) NOT NULL,
    cep CHAR(8) NOT NULL,
    latitude DECIMAL(9,6),
    longitude DECIMAL(9,6)
);

CREATE TABLE IF NOT EXISTS USUARIO (
    id_usuario SERIAL PRIMARY KEY,
    google_id VARCHAR(255) UNIQUE,
    nome VARCHAR(150) NOT NULL,
    email VARCHAR(100) UNIQUE NOT NULL,
    senha VARCHAR(255), -- Senha pode ser nula para contas Google
    telefone CHAR(11),
    cpf CHAR(11) UNIQUE,
    cnpj CHAR(14) UNIQUE,
    data_nasc DATE,
    tipo_usuario VARCHAR(20) NOT NULL CHECK (tipo_usuario IN ('CLIENTE', 'FREELANCER')),
    avaliacao_media DECIMAL(3,2) DEFAULT 0.00,
    foto_perfil VARCHAR(255),
    biografia TEXT,
    link_portfolio VARCHAR(255),
    perfil_json TEXT,
    id_localizacao INT REFERENCES LOCALIZACAO(id_localizacao)
);

CREATE TABLE IF NOT EXISTS USUARIO_REDEFINICAO_SENHA (
    id_usuario INT PRIMARY KEY REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
    token_hash CHAR(64) UNIQUE NOT NULL,
    expira_em TIMESTAMPTZ NOT NULL,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

COMMENT ON COLUMN USUARIO.biografia IS 'Resumo profissional do freelancer';
COMMENT ON COLUMN USUARIO.link_portfolio IS 'Link para LinkedIn, GitHub ou Behance';

CREATE TABLE IF NOT EXISTS SERVICO (
    id_servico SERIAL PRIMARY KEY,
    titulo VARCHAR(150) NOT NULL,
    descricao TEXT NOT NULL,
    categoria VARCHAR(100),
    valor_sugerido DECIMAL(10,2),
    data_publicacao TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    status VARCHAR(20) DEFAULT 'ABERTO' CHECK (status IN ('ABERTO', 'EM_ANDAMENTO', 'CONCLUIDO', 'CANCELADO')),
    id_usuario INT NOT NULL REFERENCES USUARIO(id_usuario)
);

CREATE TABLE IF NOT EXISTS PROPOSTA (
    id_proposta SERIAL PRIMARY KEY,
    valor_proposto DECIMAL(10,2) NOT NULL,
    descricao TEXT,
    data_proposta TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    status VARCHAR(20) DEFAULT 'ABERTO' CHECK (status IN ('ABERTO', 'EM_ANDAMENTO', 'CONCLUIDO', 'CANCELADO')),
    id_servico INT NOT NULL REFERENCES SERVICO(id_servico),
    id_usuario INT NOT NULL REFERENCES USUARIO(id_usuario)
);

CREATE TABLE IF NOT EXISTS MENSAGEM (
    id_mensagem SERIAL PRIMARY KEY,
    conteudo TEXT NOT NULL,
    data_hora TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    id_usuario INT NOT NULL REFERENCES USUARIO(id_usuario),
    id_proposta INT NOT NULL REFERENCES PROPOSTA(id_proposta)
);

CREATE TABLE IF NOT EXISTS CONTRATO (
    id_contrato SERIAL PRIMARY KEY,
    data_inicio DATE,
    data_fim DATE,
    valor_final DECIMAL(10,2) NOT NULL,
    status VARCHAR(20) DEFAULT 'ABERTO' CHECK (status IN ('ABERTO', 'EM_ANDAMENTO', 'CONCLUIDO', 'CANCELADO')),
    id_servico INT NOT NULL REFERENCES SERVICO(id_servico),
    id_usuario INT NOT NULL REFERENCES USUARIO(id_usuario)
);

CREATE TABLE IF NOT EXISTS AVALIACAO (
    id_avaliacao SERIAL PRIMARY KEY,
    nota SMALLINT NOT NULL,
    comentario TEXT,
    data_avaliacao TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    id_usuario INT NOT NULL REFERENCES USUARIO(id_usuario),
    id_contrato INT NOT NULL REFERENCES CONTRATO(id_contrato)
);

CREATE TABLE IF NOT EXISTS PAGAMENTO (
    id_pagamento SERIAL PRIMARY KEY,
    valor DECIMAL(10,2) NOT NULL,
    data_pagamento TIMESTAMP,
    forma_pagamento VARCHAR(50),
    status VARCHAR(20) DEFAULT 'ABERTO' CHECK (status IN ('ABERTO', 'EM_ANDAMENTO', 'CONCLUIDO', 'CANCELADO')),
    id_contrato INT NOT NULL REFERENCES CONTRATO(id_contrato)
);

-- Função e triggers para atualizar automaticamente a coluna atualizado_em (equivalente ao ON UPDATE CURRENT_TIMESTAMP do MySQL)
CREATE OR REPLACE FUNCTION atualizar_timestamp()
RETURNS TRIGGER AS $$
BEGIN
    NEW.atualizado_em = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TABLE IF NOT EXISTS PLATAFORMA_PROJETO (
    id VARCHAR(80) PRIMARY KEY,
    dados_json TEXT NOT NULL,
    criador_id VARCHAR(80),
    criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    atualizado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS PROJETO_LISTA_OCULTA (
    usuario_id INT NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
    projeto_id VARCHAR(80) NOT NULL REFERENCES PLATAFORMA_PROJETO(id) ON DELETE CASCADE,
    papel VARCHAR(16) NOT NULL CHECK (papel IN ('publicado', 'candidatura')),
    oculto_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (usuario_id, projeto_id, papel)
);

CREATE INDEX IF NOT EXISTS idx_projeto_lista_oculta_usuario
    ON PROJETO_LISTA_OCULTA (usuario_id, oculto_em DESC);

CREATE TABLE IF NOT EXISTS PORTFOLIO_ITEM (
    id_portfolio BIGSERIAL PRIMARY KEY,
    usuario_id INT NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
    projeto_id VARCHAR(80) REFERENCES PLATAFORMA_PROJETO(id) ON DELETE SET NULL,
    titulo VARCHAR(200) NOT NULL,
    descricao TEXT NOT NULL,
    modalidade VARCHAR(12) NOT NULL CHECK (modalidade IN ('digital', 'presencial')),
    link VARCHAR(500),
    observacao TEXT,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (usuario_id, projeto_id)
);

CREATE INDEX IF NOT EXISTS idx_portfolio_item_usuario
    ON PORTFOLIO_ITEM (usuario_id, criado_em DESC);

ALTER TABLE PLATAFORMA_PROJETO ADD COLUMN IF NOT EXISTS criador_id VARCHAR(80);

DROP TRIGGER IF EXISTS trg_plataforma_projeto_atualizado_em ON PLATAFORMA_PROJETO;
CREATE TRIGGER trg_plataforma_projeto_atualizado_em
    BEFORE UPDATE ON PLATAFORMA_PROJETO
    FOR EACH ROW
    EXECUTE FUNCTION atualizar_timestamp();

CREATE TABLE IF NOT EXISTS CHAT_SALA (
    id_sala VARCHAR(120) PRIMARY KEY,
    titulo VARCHAR(200),
    projeto_id VARCHAR(80),
    proposta_id VARCHAR(80),
    participante1_email VARCHAR(150),
    participante1_nome VARCHAR(150),
    participante2_email VARCHAR(150),
    participante2_nome VARCHAR(150),
    criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    atualizado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

DROP TRIGGER IF EXISTS trg_chat_sala_atualizado_em ON CHAT_SALA;
CREATE TRIGGER trg_chat_sala_atualizado_em
    BEFORE UPDATE ON CHAT_SALA
    FOR EACH ROW
    EXECUTE FUNCTION atualizar_timestamp();

CREATE TABLE IF NOT EXISTS CHAT_MENSAGEM (
    id_mensagem SERIAL PRIMARY KEY,
    id_sala VARCHAR(120) NOT NULL,
    remetente_id VARCHAR(80),
    remetente_email VARCHAR(150),
    remetente_nome VARCHAR(150) NOT NULL,
    conteudo TEXT NOT NULL,
    criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    resposta_para_id INT REFERENCES CHAT_MENSAGEM(id_mensagem) ON DELETE SET NULL,
    editado_em TIMESTAMPTZ,
    apagado_em TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_chat_sala ON CHAT_MENSAGEM (id_sala, id_mensagem);

CREATE TABLE IF NOT EXISTS CHAT_PREFERENCIA_USUARIO (
    id_usuario INT NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
    id_sala VARCHAR(120) NOT NULL REFERENCES CHAT_SALA(id_sala) ON DELETE CASCADE,
    conversa_apagada_em TIMESTAMPTZ,
    PRIMARY KEY (id_usuario, id_sala)
);

CREATE TABLE IF NOT EXISTS CHAT_MENSAGEM_OCULTA (
    id_usuario INT NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
    id_mensagem INT NOT NULL REFERENCES CHAT_MENSAGEM(id_mensagem) ON DELETE CASCADE,
    ocultada_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id_usuario, id_mensagem)
);

CREATE TABLE IF NOT EXISTS ACORDO_PROJETO (
    projeto_id VARCHAR(80) PRIMARY KEY REFERENCES PLATAFORMA_PROJETO(id) ON DELETE CASCADE,
    criador_id INT NOT NULL REFERENCES USUARIO(id_usuario),
    freelancer_id INT NOT NULL REFERENCES USUARIO(id_usuario),
    escopo TEXT NOT NULL,
    valor_acordado DECIMAL(12,2) NOT NULL CHECK (valor_acordado > 0),
    prazo VARCHAR(160) NOT NULL,
    modalidade VARCHAR(12) NOT NULL CHECK (modalidade IN ('digital', 'presencial')),
    confirmado_criador_em TIMESTAMPTZ,
    confirmado_freelancer_em TIMESTAMPTZ,
    confirmado_execucao_criador_em TIMESTAMPTZ,
    confirmado_execucao_freelancer_em TIMESTAMPTZ,
    status_servico VARCHAR(32) NOT NULL DEFAULT 'em_negociacao'
        CONSTRAINT chk_acordo_status_servico
        CHECK (status_servico IN ('em_negociacao', 'em_andamento', 'aguardando_quitacao', 'quitado_concluido')),
    confirmou_servico_criador_em TIMESTAMPTZ,
    confirmou_servico_freelancer_em TIMESTAMPTZ,
    confirmou_quitacao_criador_em TIMESTAMPTZ,
    confirmou_quitacao_freelancer_em TIMESTAMPTZ,
    quitado_concluido_em TIMESTAMPTZ,
    status VARCHAR(32) NOT NULL DEFAULT 'AGUARDANDO_CONFIRMACOES'
        CHECK (status IN ('AGUARDANDO_CONFIRMACOES', 'ATIVO', 'EM_EXECUCAO', 'ENTREGA_REGISTRADA', 'CONCLUIDO')),
    criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    atualizado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ACORDO_ETAPA (
    id_etapa SERIAL PRIMARY KEY,
    projeto_id VARCHAR(80) NOT NULL REFERENCES ACORDO_PROJETO(projeto_id) ON DELETE CASCADE,
    usuario_id INT REFERENCES USUARIO(id_usuario) ON DELETE SET NULL,
    etapa VARCHAR(40) NOT NULL,
    descricao TEXT,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_acordo_etapa_projeto ON ACORDO_ETAPA (projeto_id, id_etapa);

CREATE TABLE IF NOT EXISTS ACORDO_PROPOSTA (
    id_proposta SERIAL PRIMARY KEY,
    projeto_id VARCHAR(80) NOT NULL REFERENCES PLATAFORMA_PROJETO(id) ON DELETE CASCADE,
    chat_id VARCHAR(120) NOT NULL,
    remetente_id INT NOT NULL REFERENCES USUARIO(id_usuario),
    destinatario_id INT NOT NULL REFERENCES USUARIO(id_usuario),
    escopo TEXT NOT NULL,
    valor NUMERIC(12,2) NOT NULL CHECK (valor > 0),
    prazo VARCHAR(160) NOT NULL,
    modalidade VARCHAR(12) NOT NULL CHECK (modalidade IN ('digital', 'presencial')),
    status VARCHAR(16) NOT NULL DEFAULT 'PENDENTE'
        CHECK (status IN ('PENDENTE', 'ACEITA', 'SUBSTITUIDA')),
    criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    atualizado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (remetente_id <> destinatario_id)
);

CREATE INDEX IF NOT EXISTS idx_acordo_proposta_chat
    ON ACORDO_PROPOSTA (chat_id, id_proposta);
CREATE UNIQUE INDEX IF NOT EXISTS idx_acordo_proposta_pendente_chat
    ON ACORDO_PROPOSTA (chat_id) WHERE status = 'PENDENTE';

CREATE TABLE IF NOT EXISTS ACORDO_HISTORICO (
    id_historico SERIAL PRIMARY KEY,
    projeto_id VARCHAR(80) NOT NULL REFERENCES PLATAFORMA_PROJETO(id) ON DELETE CASCADE,
    usuario_id INT REFERENCES USUARIO(id_usuario) ON DELETE SET NULL,
    proposta_id INT REFERENCES ACORDO_PROPOSTA(id_proposta) ON DELETE SET NULL,
    evento VARCHAR(40) NOT NULL,
    descricao TEXT,
    escopo TEXT,
    valor NUMERIC(12,2),
    prazo VARCHAR(160),
    modalidade VARCHAR(12),
    status VARCHAR(32),
    status_servico VARCHAR(32),
    criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_acordo_historico_projeto
    ON ACORDO_HISTORICO (projeto_id, id_historico);

-- ====================================================================
-- CARTEIRA DIGITAL, TAXA 20%, CUSTODIA (REGRA 7 DIAS), DADOS BANCARIOS,
-- SUPORTE COM PROVAS E AVALIACOES PUBLICAS
-- ====================================================================

CREATE TABLE IF NOT EXISTS CARTEIRA_EMPRESA (
    id_carteira SERIAL PRIMARY KEY,
    id_usuario INT UNIQUE NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
    saldo_disponivel DECIMAL(12,2) NOT NULL DEFAULT 0.00 CHECK (saldo_disponivel >= 0),
    saldo_retido DECIMAL(12,2) NOT NULL DEFAULT 0.00 CHECK (saldo_retido >= 0),
    total_aportado_base DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    total_taxas_pagas DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    atualizado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS CARTEIRA_TRANSACAO (
    id_transacao SERIAL PRIMARY KEY,
    id_usuario INT NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
    projeto_id VARCHAR(80),
    tipo VARCHAR(40) NOT NULL CHECK (tipo IN (
        'DEPOSITO', 'RETENCAO_PROJETO', 'AJUSTE_PROJETO_RETORNO',
        'AJUSTE_PROJETO_ADICIONAL', 'LIBERACAO_FREELANCER',
        'LIBERACAO_AUTOMATICA_7_DIAS', 'ESTORNO_PROJETO', 'ESTORNO_DISPUTA'
    )),
    meio_pagamento VARCHAR(40),
    valor_base DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    taxa_plataforma DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    valor_total DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    status VARCHAR(30) NOT NULL DEFAULT 'CONCLUIDA',
    referencia_externa VARCHAR(120),
    detalhes_json TEXT,
    criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_carteira_transacao_usuario ON CARTEIRA_TRANSACAO (id_usuario, id_transacao DESC);

CREATE TABLE IF NOT EXISTS RECEITA_PLATAFORMA (
    id_receita SERIAL PRIMARY KEY,
    id_usuario_empresa INT NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
    id_transacao INT REFERENCES CARTEIRA_TRANSACAO(id_transacao) ON DELETE SET NULL,
    projeto_id VARCHAR(80),
    valor_base DECIMAL(12,2) NOT NULL,
    percentual_taxa DECIMAL(5,2) NOT NULL DEFAULT 20.00,
    valor_taxa DECIMAL(12,2) NOT NULL,
    meio_pagamento VARCHAR(40),
    criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS CUSTODIA_PROJETO (
    projeto_id VARCHAR(80) PRIMARY KEY,
    empresa_id INT NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
    freelancer_id INT REFERENCES USUARIO(id_usuario) ON DELETE SET NULL,
    proposta_id VARCHAR(80),
    valor_orcamento_retido DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    valor_acordado DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    status VARCHAR(30) NOT NULL DEFAULT 'ORCAMENTO_RETIDO' CHECK (status IN (
        'ORCAMENTO_RETIDO', 'EM_CUSTODIA', 'ENTREGUE', 'EM_DISPUTA',
        'REPASSE_PENDENTE', 'REPASSE_FALHOU', 'LIBERADO', 'ESTORNADO'
    )),
    nota_entrega TEXT,
    link_entrega VARCHAR(500),
    entregue_em TIMESTAMPTZ,
    prazo_aprovacao_em TIMESTAMPTZ,
    disputa_aberta BOOLEAN NOT NULL DEFAULT FALSE,
    disputa_chamado_id INT,
    liberado_em TIMESTAMPTZ,
    tipo_liberacao VARCHAR(40),
    dados_bancarios_snapshot TEXT,
    atualizado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE CUSTODIA_PROJETO DROP CONSTRAINT IF EXISTS custodia_projeto_status_check;
ALTER TABLE CUSTODIA_PROJETO ADD CONSTRAINT custodia_projeto_status_check CHECK (status IN (
    'ORCAMENTO_RETIDO', 'EM_CUSTODIA', 'ENTREGUE', 'EM_DISPUTA',
    'REPASSE_PENDENTE', 'REPASSE_FALHOU', 'LIBERADO', 'ESTORNADO'
));

CREATE INDEX IF NOT EXISTS idx_custodia_prazo ON CUSTODIA_PROJETO (status, disputa_aberta, prazo_aprovacao_em);

CREATE TABLE IF NOT EXISTS REPASSE_FREELANCER (
    projeto_id VARCHAR(80) PRIMARY KEY REFERENCES CUSTODIA_PROJETO(projeto_id) ON DELETE CASCADE,
    freelancer_id INT NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
    valor DECIMAL(12,2) NOT NULL CHECK (valor > 0),
    status VARCHAR(24) NOT NULL DEFAULT 'PENDENTE' CHECK (status IN (
        'PENDENTE', 'ENVIANDO', 'PROCESSANDO', 'CONCLUIDO', 'FALHOU', 'RECONCILIAR'
    )),
    asaas_transfer_id VARCHAR(80) UNIQUE,
    referencia_externa VARCHAR(120) NOT NULL UNIQUE,
    dados_bancarios_snapshot TEXT NOT NULL,
    motivo_falha TEXT,
    comprovante_url TEXT,
    tentativa_em TIMESTAMPTZ,
    criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    atualizado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ASAAS_EVENTO_PROCESSADO (
    evento_id VARCHAR(180) PRIMARY KEY,
    processado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS DADOS_BANCARIOS (
    id_dados_bancarios SERIAL PRIMARY KEY,
    id_usuario INT UNIQUE NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
    titular_nome VARCHAR(150) NOT NULL,
    titular_documento VARCHAR(20) NOT NULL,
    banco VARCHAR(100) NOT NULL,
    tipo_conta VARCHAR(30) NOT NULL,
    agencia VARCHAR(20),
    conta VARCHAR(30),
    pix_tipo VARCHAR(30),
    pix_chave VARCHAR(150) NOT NULL,
    atualizado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS SUPORTE_CHAMADO (
    id_chamado SERIAL PRIMARY KEY,
    id_usuario_abertura INT NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
    tipo_usuario_abertura VARCHAR(20) NOT NULL,
    projeto_id VARCHAR(80),
    categoria VARCHAR(80) NOT NULL,
    assunto VARCHAR(200) NOT NULL,
    descricao TEXT NOT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'ABERTO' CHECK (status IN ('ABERTO', 'EM_ANALISE', 'RESOLVIDO', 'ENCERRADO')),
    resolucao TEXT,
    criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    atualizado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_suporte_chamado_usuario ON SUPORTE_CHAMADO (id_usuario_abertura, id_chamado DESC);

CREATE TABLE IF NOT EXISTS SUPORTE_MENSAGEM (
    id_mensagem SERIAL PRIMARY KEY,
    id_chamado INT NOT NULL REFERENCES SUPORTE_CHAMADO(id_chamado) ON DELETE CASCADE,
    id_usuario INT REFERENCES USUARIO(id_usuario) ON DELETE SET NULL,
    remetente_nome VARCHAR(150) NOT NULL,
    remetente_papel VARCHAR(30) NOT NULL,
    mensagem TEXT NOT NULL,
    criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS SUPORTE_ANEXO (
    id_anexo SERIAL PRIMARY KEY,
    id_chamado INT NOT NULL REFERENCES SUPORTE_CHAMADO(id_chamado) ON DELETE CASCADE,
    id_mensagem INT REFERENCES SUPORTE_MENSAGEM(id_mensagem) ON DELETE CASCADE,
    id_usuario INT NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
    nome_arquivo VARCHAR(255) NOT NULL,
    mime_type VARCHAR(80) NOT NULL,
    tamanho_bytes INT NOT NULL,
    caminho_arquivo VARCHAR(255),
    dados_base64 TEXT,
    criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS AVALIACAO_PLATAFORMA (
    id_avaliacao VARCHAR(80) PRIMARY KEY,
    projeto_id VARCHAR(80) NOT NULL,
    projeto_titulo VARCHAR(200),
    avaliador_id INT REFERENCES USUARIO(id_usuario) ON DELETE SET NULL,
    avaliador_nome VARCHAR(150) NOT NULL,
    avaliado_id INT REFERENCES USUARIO(id_usuario) ON DELETE SET NULL,
    avaliado_email VARCHAR(150),
    papel_avaliador VARCHAR(20) NOT NULL CHECK (papel_avaliador IN ('contratante', 'freelancer')),
    estrelas SMALLINT NOT NULL CHECK (estrelas >= 1 AND estrelas <= 5),
    comentario TEXT NOT NULL,
    tags_json TEXT,
    criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_avaliacao_avaliado ON AVALIACAO_PLATAFORMA (avaliado_id, avaliado_email);
