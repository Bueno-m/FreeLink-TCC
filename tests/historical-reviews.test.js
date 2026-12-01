const test = require('node:test');
const assert = require('node:assert/strict');
const { extractHistoricalProjectReviews } = require('../services/historicalReviews');

test('shows a company review on the freelancer profile using the accepted proposal identity', () => {
  const rows = [{
    id: 'project-1',
    dados_json: JSON.stringify({
      titulo: 'Landing page',
      empresa: 'TechStart',
      listaPropostas: [{ status: 'aceita', usuarioId: 'db_7', usuarioEmail: 'dev@example.com' }],
      avaliacaoContratante: {
        autor: 'TechStart',
        estrelas: 4,
        comentario: 'Entrega muito boa.',
        tags: ['Pontualidade']
      }
    })
  }];

  const reviews = extractHistoricalProjectReviews(rows, {
    id_usuario: 7,
    email: 'dev@example.com'
  });

  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].projetoId, 'project-1');
  assert.equal(reviews[0].papelAvaliador, 'contratante');
  assert.equal(reviews[0].estrelas, 4);
});

test('shows a freelancer review on the company profile by creator email', () => {
  const rows = [{
    id: 'project-2',
    dados_json: JSON.stringify({
      titulo: 'Site institucional',
      criadorEmail: 'company@example.com',
      avaliacaoFreelancer: {
        autor: 'Freelancer',
        estrelas: 5,
        comentario: 'Ótima comunicação.'
      }
    })
  }];

  const reviews = extractHistoricalProjectReviews(rows, {
    id_usuario: 12,
    email: 'company@example.com'
  });

  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].papelAvaliador, 'freelancer');
  assert.equal(reviews[0].projeto, 'Site institucional');
});

test('ignores reviews for other users, malformed projects, and invalid ratings', () => {
  const rows = [
    { id: 'project-3', dados_json: '{invalid json' },
    {
      id: 'project-4',
      dados_json: JSON.stringify({
        criadorId: 'db_1',
        freelancerContratadoId: 'db_2',
        avaliacaoContratante: { estrelas: 6, comentario: 'Nota inválida.' }
      })
    }
  ];

  assert.deepEqual(extractHistoricalProjectReviews(rows, {
    id_usuario: 3,
    email: 'other@example.com'
  }), []);
});
