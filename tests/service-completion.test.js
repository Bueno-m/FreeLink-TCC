const test = require('node:test');
const assert = require('node:assert/strict');
const { SERVICE_STATUSES, deriveServiceStatus } = require('../services/serviceCompletion');

const emptyConfirmations = {
    confirmou_servico_criador_em: null,
    confirmou_servico_freelancer_em: null,
    confirmou_quitacao_criador_em: null,
    confirmou_quitacao_freelancer_em: null
};

test('requires all four confirmations before marking a service completed', () => {
    const confirmations = { ...emptyConfirmations, confirmou_servico_criador_em: new Date() };
    assert.equal(
        deriveServiceStatus(SERVICE_STATUSES.IN_PROGRESS, confirmations),
        SERVICE_STATUSES.AWAITING_SETTLEMENT
    );

    confirmations.confirmou_servico_freelancer_em = new Date();
    confirmations.confirmou_quitacao_criador_em = new Date();
    assert.equal(
        deriveServiceStatus(SERVICE_STATUSES.AWAITING_SETTLEMENT, confirmations),
        SERVICE_STATUSES.AWAITING_SETTLEMENT
    );

    confirmations.confirmou_quitacao_freelancer_em = new Date();
    assert.equal(
        deriveServiceStatus(SERVICE_STATUSES.AWAITING_SETTLEMENT, confirmations),
        SERVICE_STATUSES.COMPLETED
    );
});

test('preserves negotiation and in-progress states until service completion is confirmed', () => {
    assert.equal(
        deriveServiceStatus(SERVICE_STATUSES.NEGOTIATION, emptyConfirmations),
        SERVICE_STATUSES.NEGOTIATION
    );
    assert.equal(
        deriveServiceStatus(SERVICE_STATUSES.IN_PROGRESS, emptyConfirmations),
        SERVICE_STATUSES.IN_PROGRESS
    );
});
