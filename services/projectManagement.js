function normalizeUserId(value) {
    const digits = String(value == null ? '' : value).replace(/^(db_|google_)/i, '').trim();
    if (!/^\d+$/.test(digits)) return null;
    const id = Number(digits);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function proposalBelongsToUser(proposal, user) {
    if (!proposal || !user) return false;
    const userId = normalizeUserId(user.id_usuario);
    const proposalUserId = normalizeUserId(proposal.usuarioId);
    if (userId && proposalUserId && userId === proposalUserId) return true;

    const userEmail = String(user.email || '').trim().toLowerCase();
    const proposalEmail = String(proposal.usuarioEmail || '').trim().toLowerCase();
    return Boolean(userEmail && proposalEmail && userEmail === proposalEmail);
}

module.exports = { proposalBelongsToUser };
