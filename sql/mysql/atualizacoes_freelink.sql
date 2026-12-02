-- MySQL 8.0 migration for the simplified account and direct agreement flow.
-- Run once after USUARIO and PLATAFORMA_PROJETO exist; an existing CHAT_SALA is reused.

CREATE TABLE IF NOT EXISTS PROJETO_LISTA_OCULTA (
    usuario_id INT NOT NULL,
    projeto_id VARCHAR(80) NOT NULL,
    papel ENUM('publicado', 'candidatura') NOT NULL,
    oculto_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (usuario_id, projeto_id, papel),
    CONSTRAINT fk_projeto_lista_oculta_usuario FOREIGN KEY (usuario_id)
        REFERENCES USUARIO (id_usuario) ON DELETE CASCADE,
    CONSTRAINT fk_projeto_lista_oculta_projeto FOREIGN KEY (projeto_id)
        REFERENCES PLATAFORMA_PROJETO (id) ON DELETE CASCADE,
    INDEX idx_projeto_lista_oculta_usuario (usuario_id, oculto_em)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS PORTFOLIO_ITEM (
    id_portfolio BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    usuario_id INT NOT NULL,
    projeto_id VARCHAR(80) NULL,
    titulo VARCHAR(200) NOT NULL,
    descricao TEXT NOT NULL,
    modalidade ENUM('digital', 'presencial') NOT NULL,
    link VARCHAR(500) NULL,
    observacao TEXT NULL,
    criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id_portfolio),
    UNIQUE KEY uq_portfolio_usuario_projeto (usuario_id, projeto_id),
    CONSTRAINT fk_portfolio_usuario FOREIGN KEY (usuario_id)
        REFERENCES USUARIO (id_usuario) ON DELETE CASCADE,
    CONSTRAINT fk_portfolio_projeto FOREIGN KEY (projeto_id)
        REFERENCES PLATAFORMA_PROJETO (id) ON DELETE SET NULL,
    INDEX idx_portfolio_usuario_data (usuario_id, criado_em)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE USUARIO
    ADD COLUMN cnpj CHAR(14) NULL,
    ADD COLUMN cidade_regiao VARCHAR(120) NULL,
    ADD UNIQUE KEY uq_usuario_cnpj (cnpj);

CREATE TABLE IF NOT EXISTS ACORDO_PROJETO (
    projeto_id VARCHAR(80) NOT NULL,
    criador_id INT NOT NULL,
    freelancer_id INT NOT NULL,
    escopo TEXT NOT NULL,
    valor_acordado DECIMAL(12,2) NOT NULL,
    prazo VARCHAR(160) NOT NULL,
    modalidade ENUM('digital', 'presencial') NOT NULL,
    confirmado_criador_em DATETIME NULL,
    confirmado_freelancer_em DATETIME NULL,
    confirmado_execucao_criador_em DATETIME NULL,
    confirmado_execucao_freelancer_em DATETIME NULL,
    status ENUM(
        'AGUARDANDO_CONFIRMACOES',
        'ATIVO',
        'EM_EXECUCAO',
        'ENTREGA_REGISTRADA',
        'CONCLUIDO'
    ) NOT NULL DEFAULT 'AGUARDANDO_CONFIRMACOES',
    criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    atualizado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (projeto_id),
    CONSTRAINT fk_acordo_projeto FOREIGN KEY (projeto_id)
        REFERENCES PLATAFORMA_PROJETO (id) ON DELETE CASCADE,
    CONSTRAINT fk_acordo_criador FOREIGN KEY (criador_id)
        REFERENCES USUARIO (id_usuario),
    CONSTRAINT fk_acordo_freelancer FOREIGN KEY (freelancer_id)
        REFERENCES USUARIO (id_usuario),
    CONSTRAINT chk_acordo_valor CHECK (valor_acordado > 0),
    INDEX idx_acordo_participantes (criador_id, freelancer_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ACORDO_ETAPA (
    id_etapa BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    projeto_id VARCHAR(80) NOT NULL,
    usuario_id INT NULL,
    etapa VARCHAR(40) NOT NULL,
    descricao TEXT NULL,
    criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id_etapa),
    CONSTRAINT fk_acordo_etapa_acordo FOREIGN KEY (projeto_id)
        REFERENCES ACORDO_PROJETO (projeto_id) ON DELETE CASCADE,
    CONSTRAINT fk_acordo_etapa_usuario FOREIGN KEY (usuario_id)
        REFERENCES USUARIO (id_usuario) ON DELETE SET NULL,
    INDEX idx_acordo_etapa_projeto (projeto_id, id_etapa)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS CHAT_SALA (
    id_sala VARCHAR(120) NOT NULL,
    titulo VARCHAR(200) NULL,
    projeto_id VARCHAR(80) NULL,
    proposta_id VARCHAR(80) NULL,
    participante1_email VARCHAR(150) NULL,
    participante1_nome VARCHAR(150) NULL,
    participante2_email VARCHAR(150) NULL,
    participante2_nome VARCHAR(150) NULL,
    criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    atualizado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id_sala),
    INDEX idx_chat_sala_projeto (projeto_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ACORDO_PROPOSTA (
    id_proposta BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    projeto_id VARCHAR(80) NOT NULL,
    chat_id VARCHAR(120) NOT NULL,
    remetente_id INT NOT NULL,
    destinatario_id INT NOT NULL,
    escopo TEXT NOT NULL,
    valor DECIMAL(12,2) NOT NULL,
    prazo VARCHAR(160) NOT NULL,
    modalidade ENUM('digital', 'presencial') NOT NULL,
    status ENUM('PENDENTE', 'ACEITA', 'SUBSTITUIDA') NOT NULL DEFAULT 'PENDENTE',
    criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    atualizado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id_proposta),
    CONSTRAINT fk_acordo_proposta_projeto FOREIGN KEY (projeto_id)
        REFERENCES PLATAFORMA_PROJETO (id) ON DELETE CASCADE,
    CONSTRAINT fk_acordo_proposta_remetente FOREIGN KEY (remetente_id)
        REFERENCES USUARIO (id_usuario),
    CONSTRAINT fk_acordo_proposta_destinatario FOREIGN KEY (destinatario_id)
        REFERENCES USUARIO (id_usuario),
    CONSTRAINT chk_acordo_proposta_valor CHECK (valor > 0),
    CONSTRAINT chk_acordo_proposta_partes CHECK (remetente_id <> destinatario_id),
    INDEX idx_acordo_proposta_chat (chat_id, id_proposta),
    INDEX idx_acordo_proposta_destinatario (destinatario_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ACORDO_HISTORICO (
    id_historico BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    projeto_id VARCHAR(80) NOT NULL,
    usuario_id INT NULL,
    proposta_id BIGINT UNSIGNED NULL,
    evento VARCHAR(40) NOT NULL,
    descricao TEXT NULL,
    escopo TEXT NULL,
    valor DECIMAL(12,2) NULL,
    prazo VARCHAR(160) NULL,
    modalidade ENUM('digital', 'presencial') NULL,
    status VARCHAR(32) NULL,
    criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id_historico),
    CONSTRAINT fk_acordo_historico_projeto FOREIGN KEY (projeto_id)
        REFERENCES PLATAFORMA_PROJETO (id) ON DELETE CASCADE,
    CONSTRAINT fk_acordo_historico_usuario FOREIGN KEY (usuario_id)
        REFERENCES USUARIO (id_usuario) ON DELETE SET NULL,
    CONSTRAINT fk_acordo_historico_proposta FOREIGN KEY (proposta_id)
        REFERENCES ACORDO_PROPOSTA (id_proposta) ON DELETE SET NULL,
    INDEX idx_acordo_historico_projeto (projeto_id, id_historico)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE ACORDO_PROJETO
    ADD COLUMN status_servico ENUM(
        'em_negociacao',
        'em_andamento',
        'aguardando_quitacao',
        'quitado_concluido'
    ) NOT NULL DEFAULT 'em_negociacao' AFTER confirmado_execucao_freelancer_em,
    ADD COLUMN confirmou_servico_criador_em DATETIME NULL,
    ADD COLUMN confirmou_servico_freelancer_em DATETIME NULL,
    ADD COLUMN confirmou_quitacao_criador_em DATETIME NULL,
    ADD COLUMN confirmou_quitacao_freelancer_em DATETIME NULL,
    ADD COLUMN quitado_concluido_em DATETIME NULL;

UPDATE ACORDO_PROJETO
SET status_servico = CASE
    WHEN status IN ('CONCLUIDO', 'ENTREGA_REGISTRADA') THEN 'aguardando_quitacao'
    WHEN status = 'EM_EXECUCAO' THEN 'em_andamento'
    ELSE 'em_negociacao'
END
WHERE status_servico = 'em_negociacao'
  AND status IN ('CONCLUIDO', 'ENTREGA_REGISTRADA', 'EM_EXECUCAO');

ALTER TABLE ACORDO_HISTORICO
    ADD COLUMN status_servico VARCHAR(32) NULL AFTER status;
