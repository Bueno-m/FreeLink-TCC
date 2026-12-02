-- MySQL 8.0 migration for the simplified account and direct agreement flow.
-- Run once after the existing USUARIO and PLATAFORMA_PROJETO tables exist.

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
