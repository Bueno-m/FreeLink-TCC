const test = require('node:test');
const assert = require('node:assert/strict');
const { proposalBelongsToUser } = require('../services/projectManagement');

test('matches applications by normalized database ID', () => {
    assert.equal(
        proposalBelongsToUser(
            { usuarioId: 'db_42', usuarioEmail: 'old@example.com' },
            { id_usuario: 42, email: 'new@example.com' }
        ),
        true
    );
});

test('matches legacy applications by case-insensitive email', () => {
    assert.equal(
        proposalBelongsToUser(
            { usuarioId: 'user_legacy', usuarioEmail: 'Freelancer@Example.com' },
            { id_usuario: 42, email: 'freelancer@example.com' }
        ),
        true
    );
});

test('does not associate a malformed or unrelated application with the user', () => {
    assert.equal(
        proposalBelongsToUser(
            { usuarioId: 'db_invalid', usuarioEmail: 'other@example.com' },
            { id_usuario: 42, email: 'person@example.com' }
        ),
        false
    );
    assert.equal(proposalBelongsToUser(null, { id_usuario: 42 }), false);
});
