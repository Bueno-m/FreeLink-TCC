const crypto = require('crypto');

function criarTokenRedefinicao() {
  const token = crypto.randomBytes(32).toString('hex');
  return {
    token,
    hash: crypto.createHash('sha256').update(token).digest('hex')
  };
}

function validarFormatoTokenRedefinicao(token) {
  return typeof token === 'string' && /^[a-f0-9]{64}$/i.test(token);
}

function hashTokenRedefinicao(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

module.exports = {
  criarTokenRedefinicao,
  validarFormatoTokenRedefinicao,
  hashTokenRedefinicao
};
