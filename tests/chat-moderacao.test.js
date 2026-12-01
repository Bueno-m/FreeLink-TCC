const test = require('node:test');
const assert = require('node:assert/strict');
const {
  contemConteudoProibidoChat,
  contemTermoExplicito
} = require('../js/chat-moderacao');

test('bloqueia termos explícitos em português e inglês com acentos e substituições', () => {
  assert.equal(contemConteudoProibidoChat('Seu carálho!'), true);
  assert.equal(contemConteudoProibidoChat('f0da-se'), true);
  assert.equal(contemConteudoProibidoChat('that is f.u.c.k.ed'), true);
});

test('bloqueia abreviações separadas e frases de ameaça', () => {
  assert.equal(contemConteudoProibidoChat('v t n c'), true);
  assert.equal(contemConteudoProibidoChat('I will kill you'), true);
  assert.equal(contemConteudoProibidoChat('voy a matarte'), true);
});

test('reconhece conteúdo em outros alfabetos e escrita sem espaços', () => {
  assert.equal(contemConteudoProibidoChat('пизда'), true);
  assert.equal(contemConteudoProibidoChat('鸡巴'), true);
});

test('não bloqueia palavras benignas por coincidência parcial', () => {
  assert.equal(contemConteudoProibidoChat('A classic assignment is complete.'), false);
  assert.equal(contemConteudoProibidoChat('Vamos conversar sobre trabalho.'), false);
});

test('mantém o filtro legado de propostas sem ampliar seu escopo', () => {
  assert.equal(contemTermoExplicito('Este trabalho é uma merda.'), true);
  assert.equal(contemTermoExplicito('Vamos conversar sobre o projeto.'), false);
  assert.equal(contemTermoExplicito('you should die'), false);
});
