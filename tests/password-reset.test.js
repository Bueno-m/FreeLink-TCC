const test = require('node:test');
const assert = require('node:assert/strict');
const {
  criarTokenRedefinicao,
  validarFormatoTokenRedefinicao,
  hashTokenRedefinicao
} = require('../services/passwordReset');

test('creates high-entropy reset tokens and stores only a distinct digest', () => {
  const first = criarTokenRedefinicao();
  const second = criarTokenRedefinicao();

  assert.match(first.token, /^[a-f0-9]{64}$/);
  assert.notEqual(first.token, second.token);
  assert.equal(first.hash, hashTokenRedefinicao(first.token));
  assert.notEqual(first.hash, first.token);
});

test('accepts only 32-byte hexadecimal reset tokens', () => {
  assert.equal(validarFormatoTokenRedefinicao('a'.repeat(64)), true);
  assert.equal(validarFormatoTokenRedefinicao('g'.repeat(64)), false);
  assert.equal(validarFormatoTokenRedefinicao('a'.repeat(63)), false);
  assert.equal(validarFormatoTokenRedefinicao(null), false);
});
