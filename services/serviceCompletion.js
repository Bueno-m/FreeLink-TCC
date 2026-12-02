const SERVICE_STATUSES = Object.freeze({
    NEGOTIATION: 'em_negociacao',
    IN_PROGRESS: 'em_andamento',
    AWAITING_SETTLEMENT: 'aguardando_quitacao',
    COMPLETED: 'quitado_concluido'
});

const CONFIRMATION_FIELDS = [
    'confirmou_servico_criador_em',
    'confirmou_servico_freelancer_em',
    'confirmou_quitacao_criador_em',
    'confirmou_quitacao_freelancer_em'
];

function deriveServiceStatus(currentStatus, confirmations) {
    if (CONFIRMATION_FIELDS.every(field => Boolean(confirmations[field]))) {
        return SERVICE_STATUSES.COMPLETED;
    }
    if (currentStatus === SERVICE_STATUSES.COMPLETED ||
        confirmations.confirmou_servico_criador_em ||
        confirmations.confirmou_servico_freelancer_em) {
        return SERVICE_STATUSES.AWAITING_SETTLEMENT;
    }
    if (currentStatus === SERVICE_STATUSES.IN_PROGRESS) {
        return SERVICE_STATUSES.IN_PROGRESS;
    }
    return SERVICE_STATUSES.NEGOTIATION;
}

module.exports = { SERVICE_STATUSES, deriveServiceStatus };
