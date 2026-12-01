(() => {
  const requestForm = document.getElementById('password-reset-request-form');
  const resetForm = document.getElementById('password-reset-form');
  const feedback = document.getElementById('password-reset-feedback');
  const title = document.getElementById('password-page-title');
  const description = document.getElementById('password-page-description');
  const token = new URLSearchParams(window.location.search).get('token') || '';

  if (token) {
    requestForm.hidden = true;
    resetForm.hidden = false;
    title.textContent = 'Crie uma nova senha';
    description.textContent = 'Escolha uma senha com pelo menos 6 caracteres para voltar à sua conta.';
  }

  function mostrarFeedback(mensagem, tipo) {
    feedback.textContent = mensagem;
    feedback.className = `password-reset-feedback ${tipo}`;
    feedback.hidden = false;
  }

  async function lerResposta(resposta) {
    const texto = await resposta.text();
    try {
      return texto ? JSON.parse(texto) : {};
    } catch (erro) {
      throw new Error('Resposta inválida do servidor. Tente novamente.');
    }
  }

  requestForm.addEventListener('submit', async evento => {
    evento.preventDefault();
    const botao = document.getElementById('password-reset-request-button');
    botao.disabled = true;
    try {
      const resposta = await fetch('/api/auth/solicitar-redefinicao-senha', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: document.getElementById('password-reset-email').value.trim() })
      });
      const dados = await lerResposta(resposta);
      if (!resposta.ok) throw new Error(dados.erro || 'Não foi possível solicitar a recuperação.');
      mostrarFeedback(dados.mensagem, 'success');
      requestForm.reset();
    } catch (erro) {
      mostrarFeedback(erro.message || 'Falha de conexão. Tente novamente.', 'error');
    } finally {
      botao.disabled = false;
    }
  });

  resetForm.addEventListener('submit', async evento => {
    evento.preventDefault();
    const senha = document.getElementById('password-reset-new-password').value;
    const confirmarSenha = document.getElementById('password-reset-confirm-password').value;
    if (senha !== confirmarSenha) {
      mostrarFeedback('As senhas digitadas não coincidem.', 'error');
      return;
    }

    const botao = document.getElementById('password-reset-submit-button');
    botao.disabled = true;
    try {
      const resposta = await fetch('/api/auth/redefinir-senha', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, senha })
      });
      const dados = await lerResposta(resposta);
      if (!resposta.ok) throw new Error(dados.erro || 'Não foi possível redefinir a senha.');
      mostrarFeedback(dados.mensagem, 'success');
      resetForm.hidden = true;
      title.textContent = 'Senha atualizada';
      description.textContent = 'Sua nova senha já pode ser usada para entrar no FreeLink.';
      window.history.replaceState({}, document.title, window.location.pathname);
    } catch (erro) {
      mostrarFeedback(erro.message || 'Falha de conexão. Tente novamente.', 'error');
    } finally {
      botao.disabled = false;
    }
  });
})();
