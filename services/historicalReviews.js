function normalizeId(value) {
  return String(value == null ? '' : value).replace(/^(db_|google_)/i, '').trim();
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function userMatches(id, email, user) {
  const userId = normalizeId(user && (user.id_usuario || user.dbId || user.id));
  const candidateId = normalizeId(id);
  const userEmail = normalizeEmail(user && user.email);
  const candidateEmail = normalizeEmail(email);

  return Boolean(
    (userId && candidateId && userId === candidateId) ||
    (userEmail && candidateEmail && userEmail === candidateEmail)
  );
}

function getProjectFromRow(row) {
  if (row && row.projeto && typeof row.projeto === 'object') return row.projeto;
  if (!row || typeof row.dados_json !== 'string') return null;

  try {
    const project = JSON.parse(row.dados_json);
    return project && typeof project === 'object' && !Array.isArray(project) ? project : null;
  } catch {
    return null;
  }
}

function getAcceptedProposal(project) {
  const proposals = Array.isArray(project.listaPropostas) ? project.listaPropostas : [];
  return proposals.find(proposal =>
    proposal && String(proposal.status || '').toLowerCase() === 'aceita'
  ) || null;
}

function userIsProjectFreelancer(project, user) {
  if (userMatches(project.freelancerContratadoId, project.freelancerContratadoEmail, user)) {
    return true;
  }

  const acceptedProposal = getAcceptedProposal(project);
  return Boolean(acceptedProposal && userMatches(
    acceptedProposal.usuarioId,
    acceptedProposal.usuarioEmail,
    user
  ));
}

function formatHistoricalReview(review, project, projectId, reviewerRole, reviewerFallback) {
  if (!review || typeof review !== 'object') return null;

  const stars = Number(review.estrelas == null ? review.nota : review.estrelas);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) return null;

  const dateValue = review.data || review.criadoEm || '';
  const parsedDate = dateValue ? new Date(dateValue) : null;
  const displayDate = parsedDate && Number.isFinite(parsedDate.getTime())
    ? parsedDate.toLocaleDateString('pt-BR')
    : String(dateValue);

  return {
    id: review.id || `historical_${projectId}_${reviewerRole}`,
    autor: review.autor || review.avaliadorNome || reviewerFallback,
    projeto: review.projeto || project.titulo || 'Projeto Concluído',
    projetoId: review.projetoId || projectId,
    papelAvaliador: reviewerRole,
    estrelas: stars,
    comentario: String(review.comentario || ''),
    tags: Array.isArray(review.tags) ? review.tags.map(String) : [],
    data: displayDate
  };
}

function extractHistoricalProjectReviews(rows, user) {
  if (!user || !Array.isArray(rows)) return [];

  const reviews = [];
  for (const row of rows) {
    const project = getProjectFromRow(row);
    if (!project) continue;

    const projectId = String(row.id || project.id || '');
    if (!projectId) continue;

    if (project.avaliacaoContratante && userIsProjectFreelancer(project, user)) {
      const review = formatHistoricalReview(
        project.avaliacaoContratante,
        project,
        projectId,
        'contratante',
        project.empresa || project.criadorNome || 'Empresa contratante'
      );
      if (review) reviews.push(review);
    }

    if (project.avaliacaoFreelancer && userMatches(project.criadorId, project.criadorEmail, user)) {
      const proposal = getAcceptedProposal(project);
      const review = formatHistoricalReview(
        project.avaliacaoFreelancer,
        project,
        projectId,
        'freelancer',
        (proposal && proposal.usuarioNome) || project.freelancerContratado || 'Freelancer'
      );
      if (review) reviews.push(review);
    }
  }

  return reviews;
}

module.exports = { extractHistoricalProjectReviews };
