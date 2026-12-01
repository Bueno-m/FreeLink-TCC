(function () {
  const TOKEN_KEY = 'freelink_token';
  const MAX_SUPPORT_IMAGES = 4;
  const MAX_SUPPORT_IMAGE_BYTES = 3 * 1024 * 1024;
  let supportTickets = [];
  let supportProjects = [];
  let activeSupportTicket = null;
  let supportAdmin = false;
  let supportObjectUrls = [];
  let previewObjectUrls = [];

  function escapeText(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function money(value) {
    return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
      .format(Number(value) || 0);
  }

  function parseMoney(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    const text = String(value || '').replace(/[^\d,.-]/g, '');
    const normalized = text.includes(',')
      ? text.replace(/\./g, '').replace(',', '.')
      : (text.split('.').length > 2 || /\.\d{3}$/.test(text) ? text.replace(/\./g, '') : text);
    const parsed = Number(normalized);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function token() {
    return localStorage.getItem(TOKEN_KEY) || '';
  }

  async function api(url, options) {
    const request = Object.assign({}, options || {});
    request.headers = Object.assign({}, request.headers || {}, {
      Authorization: 'Bearer ' + token()
    });
    if (request.body && typeof request.body !== 'string') {
      request.headers['Content-Type'] = 'application/json';
      request.body = JSON.stringify(request.body);
    }

    const response = await fetch(url, request);
    let data = {};
    try {
      data = await response.json();
    } catch (error) {
      data = {};
    }
    if (!response.ok) {
      throw new Error(data.erro || `A solicitação falhou (${response.status}).`);
    }
    return data;
  }

  function setStatus(element, message, isError) {
    if (!element) return;
    element.textContent = message;
    element.style.color = isError ? '#dc2626' : 'var(--primary-color)';
  }

  function requireCompany() {
    const user = typeof getCurrentUser === 'function' ? getCurrentUser() : null;
    const company = typeof ehContaEmpresa === 'function'
      ? ehContaEmpresa(user)
      : Boolean(user && ['contratante', 'cliente', 'empresa'].includes(String(user.tipo || user.tipo_usuario || '').toLowerCase()));
    return company;
  }

  async function initWallet() {
    const form = document.getElementById('form-wallet-deposito');
    if (!form) return;
    if (!token() || !requireCompany()) return;

    const valueInput = document.getElementById('wallet-valor-base');
    const methodInput = document.getElementById('wallet-meio-pagamento');
    const methodButtons = Array.from(document.querySelectorAll('#payment-methods-selector [data-method]'));
    const cardFields = document.getElementById('wallet-card-fields');
    const pendingBox = document.getElementById('wallet-pending-box');
    const submitButton = document.getElementById('btn-gerar-aporte');
    const statusBox = document.createElement('p');
    statusBox.className = 'settings-status';
    statusBox.setAttribute('aria-live', 'polite');
    form.appendChild(statusBox);
    let sandboxMode = true;

    function updateFeePreview() {
      const base = Math.max(0, parseMoney(valueInput && valueInput.value));
      const fee = Math.round((base * 0.2 + Number.EPSILON) * 100) / 100;
      const baseNode = document.getElementById('calc-valor-base');
      const feeNode = document.getElementById('calc-taxa-freelink');
      const totalNode = document.getElementById('calc-valor-total');
      if (baseNode) baseNode.textContent = money(base);
      if (feeNode) feeNode.textContent = money(fee);
      if (totalNode) totalNode.textContent = money(base + fee);
    }

    function selectMethod(button) {
      if (!button) return;
      methodButtons.forEach(item => item.classList.toggle('selected', item === button));
      if (methodInput) methodInput.value = button.dataset.method || 'PIX';
      const isCard = methodInput && methodInput.value === 'CARTAO_CREDITO';
      if (cardFields) cardFields.style.display = isCard ? 'block' : 'none';
      if (cardFields) {
        cardFields.querySelectorAll('input').forEach(input => {
          input.required = Boolean(isCard && sandboxMode);
          input.disabled = Boolean(isCard && !sandboxMode);
        });
      }
      if (submitButton && isCard && !sandboxMode) {
        submitButton.title = 'Cartão requer tokenização segura pelo SDK do gateway.';
      } else if (submitButton) {
        submitButton.removeAttribute('title');
      }
    }

    function renderTransactions(transactions) {
      const container = document.getElementById('wallet-tx-container');
      if (!container) return;
      if (!transactions || !transactions.length) {
        container.innerHTML = '<p style="color:var(--text-muted);font-size:13.5px;">Ainda não há movimentações na carteira.</p>';
        return;
      }
      const labels = {
        DEPOSITO: 'Aporte na carteira',
        RETENCAO_PROJETO: 'Valor retido para projeto',
        AJUSTE_PROJETO_ADICIONAL: 'Complemento de orçamento',
        AJUSTE_PROJETO_RETORNO: 'Retorno de saldo à carteira',
        LIBERACAO_FREELANCER: 'Pagamento liberado',
        LIBERACAO_AUTOMATICA_7_DIAS: 'Pagamento liberado após 7 dias',
        ESTORNO_PROJETO: 'Estorno de projeto',
        ESTORNO_DISPUTA: 'Estorno após mediação'
      };
      container.innerHTML = transactions.map(item => {
        const status = String(item.status || '').toUpperCase();
        const created = item.criadoEm ? new Date(item.criadoEm).toLocaleString('pt-BR') : '';
        const projectInfo = item.projetoId ? `Projeto ${escapeText(item.projetoId)}` : '';
        return `<article class="wallet-tx-item">
          <div>
            <strong style="display:block;color:var(--text-heading);">${escapeText(labels[item.tipo] || item.tipo || 'Movimentação')}</strong>
            <small style="color:var(--text-muted);">${escapeText([projectInfo, item.meioPagamento, created].filter(Boolean).join(' · '))}</small>
            ${Number(item.taxaPlataforma) > 0 ? `<small style="display:block;color:#b45309;">Base ${money(item.valorBase)} · Taxa FreeLink ${money(item.taxaPlataforma)} · Total ${money(item.valorTotal)}</small>` : ''}
          </div>
          <strong style="color:${status === 'PENDENTE' ? '#d97706' : 'var(--primary-color)'};">${money(item.valorBase)} <small>${escapeText(status || '')}</small></strong>
        </article>`;
      }).join('');
    }

    async function refreshWallet() {
      const data = await api('/api/carteira');
      const wallet = data.carteira || {};
      const fields = {
        'wallet-saldo-disponivel': wallet.saldoDisponivel,
        'wallet-saldo-retido': wallet.saldoRetido,
        'wallet-total-taxas': wallet.totalTaxasPagas
      };
      Object.keys(fields).forEach(id => {
        const node = document.getElementById(id);
        if (node) node.textContent = money(fields[id]);
      });
      sandboxMode = Boolean(data.meiosPagamento && data.meiosPagamento.sandbox);
      selectMethod(methodButtons.find(button => button.classList.contains('selected')) || methodButtons[0]);
      renderTransactions(data.transacoes || []);
    }

    if (valueInput) valueInput.addEventListener('input', updateFeePreview);
    methodButtons.forEach(button => button.addEventListener('click', () => selectMethod(button)));
    updateFeePreview();

    form.addEventListener('submit', async event => {
      event.preventDefault();
      const value = parseMoney(valueInput && valueInput.value);
      if (value <= 0) {
        setStatus(statusBox, 'Informe um valor base maior que zero.', true);
        return;
      }
      const method = methodInput ? methodInput.value : 'PIX';
      if (method === 'CARTAO_CREDITO' && !sandboxMode) {
        setStatus(statusBox, 'O pagamento real por cartão exige tokenização no SDK do gateway. Use Pix ou boleto até configurar essa integração.', true);
        return;
      }

      const originalLabel = submitButton ? submitButton.innerHTML : '';
      if (submitButton) {
        submitButton.disabled = true;
        submitButton.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Processando...';
      }
      if (pendingBox) {
        pendingBox.style.display = 'none';
        pendingBox.textContent = '';
      }
      try {
        const data = await api('/api/carteira/depositos', {
          method: 'POST',
          body: { valorBase: value, meioPagamento: method, dadosCartao: null }
        });
        if (data.transacao && data.transacao.status === 'FALHOU') {
          setStatus(statusBox, 'O gateway recusou ou cancelou este pagamento. Nenhum saldo foi creditado.', true);
          await refreshWallet();
          return;
        }
        setStatus(statusBox, data.mensagem || 'Cobrança registrada.', false);
        if (data.transacao && data.transacao.status === 'CONCLUIDA') {
          if (pendingBox) pendingBox.style.display = 'none';
          await refreshWallet();
          return;
        }

        if (pendingBox) {
          const details = (data.transacao && data.transacao.detalhes) || {};
          const pixCode = details.pixCopiaCola;
          const boletoLine = details.boletoLinhaDigitavel;
          const gatewayUrl = details.boletoUrl;
          pendingBox.style.display = 'block';
          pendingBox.innerHTML = `
            <strong style="color:var(--text-heading);"><i class="fa-solid fa-clock" style="color:var(--primary-color);"></i>
              ${method === 'PIX' ? 'Pix Copia e Cola' : 'Pagamento por boleto'}
            </strong>
            ${(pixCode || boletoLine) ? `<div class="wallet-code-box">${escapeText(pixCode || boletoLine)}</div>` : ''}
            ${gatewayUrl && /^https:\/\//i.test(gatewayUrl) ? `<a href="${escapeText(gatewayUrl)}" target="_blank" rel="noopener noreferrer" class="settings-button settings-button-primary">Abrir boleto</a>` : ''}
            <p style="font-size:12.5px;color:var(--text-muted);margin:8px 0 0;">
              ${data.cobranca && data.cobranca.sandbox
                ? 'Modo de demonstração: a confirmação abaixo apenas simula o pagamento.'
                : 'Aguardando confirmação do provedor de pagamento.'}
            </p>
            ${data.cobranca && data.cobranca.sandbox
              ? '<button type="button" id="wallet-confirm-sandbox" class="login-btn" style="margin-top:12px;"><i class="fa-solid fa-circle-check"></i> Simular pagamento confirmado</button>'
              : ''}
          `;
          const confirmButton = pendingBox.querySelector('#wallet-confirm-sandbox');
          if (confirmButton) {
            confirmButton.addEventListener('click', async () => {
              confirmButton.disabled = true;
              try {
                const confirmation = await api(`/api/carteira/depositos/${data.transacao.id}/confirmar`, { method: 'POST' });
                setStatus(statusBox, confirmation.mensagem || 'Pagamento simulado.', false);
                pendingBox.style.display = 'none';
                await refreshWallet();
              } catch (error) {
                setStatus(statusBox, error.message, true);
                confirmButton.disabled = false;
              }
            });
          }
        }
        await refreshWallet();
      } catch (error) {
        setStatus(statusBox, error.message, true);
      } finally {
        if (submitButton) {
          submitButton.disabled = false;
          submitButton.innerHTML = originalLabel;
        }
      }
    });

    try {
      await refreshWallet();
    } catch (error) {
      setStatus(statusBox, error.message, true);
      const container = document.getElementById('wallet-tx-container');
      if (container) container.innerHTML = `<p style="color:#dc2626;">${escapeText(error.message)}</p>`;
    }
  }

  function bankFields(prefix) {
    const profileIds = prefix === 'perfil-bank' ? {
      titularNome: 'perfil-bank-titular',
      titularDocumento: 'perfil-bank-doc',
      banco: 'perfil-bank-nome',
      tipoConta: 'perfil-bank-tipo',
      agencia: 'perfil-bank-agencia',
      conta: 'perfil-bank-conta',
      pixTipo: 'perfil-bank-pix-tipo',
      pixChave: 'perfil-bank-pix-chave'
    } : null;
    const fieldId = (name, suffix) => document.getElementById(profileIds ? profileIds[name] : `${prefix}-${suffix}`);
    return {
      titularNome: fieldId('titularNome', 'titular-nome'),
      titularDocumento: fieldId('titularDocumento', 'titular-doc'),
      banco: fieldId('banco', 'nome'),
      tipoConta: fieldId('tipoConta', 'tipo-conta') || document.getElementById(prefix + '-tipo'),
      agencia: fieldId('agencia', 'agencia'),
      conta: fieldId('conta', 'conta'),
      pixTipo: fieldId('pixTipo', 'pix-tipo'),
      pixChave: fieldId('pixChave', 'pix-chave')
    };
  }

  function readBankFields(fields) {
    const value = element => element ? element.value.trim() : '';
    return {
      titularNome: value(fields.titularNome),
      titularDocumento: value(fields.titularDocumento),
      banco: value(fields.banco),
      tipoConta: value(fields.tipoConta),
      agencia: value(fields.agencia),
      conta: value(fields.conta),
      pixTipo: value(fields.pixTipo),
      pixChave: value(fields.pixChave)
    };
  }

  function fillBankFields(fields, data) {
    if (!data) return;
    const values = {
      titularNome: data.titularNome,
      titularDocumento: data.titularDocumento,
      banco: data.banco,
      tipoConta: data.tipoConta,
      agencia: data.agencia,
      conta: data.conta,
      pixTipo: data.pixTipo,
      pixChave: data.pixChave
    };
    Object.keys(values).forEach(key => {
      if (fields[key]) fields[key].value = values[key] || '';
    });
  }

  function isOwnProfilePage() {
    const user = typeof getCurrentUser === 'function' ? getCurrentUser() : null;
    if (!user) return false;
    const params = new URLSearchParams(window.location.search);
    const profileId = params.get('id');
    const profileEmail = params.get('email');
    if (profileEmail) return String(user.email || '').toLowerCase() === profileEmail.toLowerCase();
    if (profileId) {
      const normalized = value => String(value || '').replace(/^(db_|google_)/i, '');
      return normalized(user.dbId || user.id) === normalized(profileId);
    }
    return true;
  }

  async function initBankForms() {
    const forms = [
      { form: document.getElementById('form-dados-bancarios-config'), prefix: 'bank', statusId: 'status-dados-bancarios' },
      { form: isOwnProfilePage() ? document.getElementById('form-dados-bancarios-perfil') : null, prefix: 'perfil-bank' }
    ].filter(item => item.form);
    if (!forms.length || !token()) return;

    const user = typeof getCurrentUser === 'function' ? getCurrentUser() : null;
    if (!user || (typeof ehContaEmpresa === 'function' && ehContaEmpresa(user))) return;
    const allFields = forms.map(item => {
      const fields = bankFields(item.prefix);
      let status = item.statusId ? document.getElementById(item.statusId) : item.form.querySelector('[data-bank-status]');
      if (!status) {
        status = document.createElement('p');
        status.className = 'settings-status';
        status.setAttribute('aria-live', 'polite');
        item.form.appendChild(status);
      }
      return Object.assign(item, { fields, status });
    });

    try {
      const data = await api('/api/freelancer/dados-bancarios');
      allFields.forEach(item => fillBankFields(item.fields, data.dadosBancarios));
      const payouts = document.getElementById('freelancerPayoutsList');
      if (payouts) {
        const rows = Array.isArray(data.recebimentos) ? data.recebimentos : [];
        payouts.innerHTML = rows.length
          ? `<h4 style="color:var(--text-heading);margin-bottom:10px;">Histórico de recebimentos</h4>${rows.map(item => `
              <article class="company-history-item">
                <div><strong>${escapeText(item.projetoTitulo || 'Projeto')}</strong><small style="display:block;color:var(--text-muted);">${escapeText(item.empresa || 'Empresa')} · ${escapeText(item.repasseStatus === 'CONCLUIDO' ? 'Pago via Pix' : item.repasseStatus === 'PROCESSANDO' || item.repasseStatus === 'PENDENTE' || item.repasseStatus === 'ENVIANDO' ? 'Repasse em processamento' : item.repasseStatus === 'FALHOU' ? 'Repasse precisa de revisão' : item.status || '')}</small>
                  ${item.comprovanteRepasse && /^https:\/\//i.test(item.comprovanteRepasse) ? `<a href="${escapeText(item.comprovanteRepasse)}" target="_blank" rel="noopener noreferrer" style="font-size:12px;">Ver comprovante do repasse</a>` : ''}
                  ${item.motivoFalhaRepasse ? `<small style="display:block;color:#dc2626;">${escapeText(item.motivoFalhaRepasse)}</small>` : ''}
                </div>
                <strong>${money(item.valorAcordado)}</strong>
              </article>`).join('')}`
          : '<p style="font-size:13px;color:var(--text-muted);">Seus pagamentos liberados e projetos em custódia aparecerão aqui.</p>';
      }
    } catch (error) {
      allFields.forEach(item => setStatus(item.status, error.message, true));
      return;
    }

    allFields.forEach(item => item.form.addEventListener('submit', async event => {
      event.preventDefault();
      const saveButton = item.form.querySelector('button[type="submit"]');
      if (saveButton) saveButton.disabled = true;
      setStatus(item.status, 'Salvando dados bancários...', false);
      try {
        const data = await api('/api/freelancer/dados-bancarios', {
          method: 'PUT',
          body: readBankFields(item.fields)
        });
        allFields.forEach(form => fillBankFields(form.fields, data.dadosBancarios));
        setStatus(item.status, data.mensagem || 'Dados bancários salvos.', false);
      } catch (error) {
        setStatus(item.status, error.message, true);
      } finally {
        if (saveButton) saveButton.disabled = false;
      }
    }));
  }

  function revokeSupportImages() {
    supportObjectUrls.forEach(url => URL.revokeObjectURL(url));
    supportObjectUrls = [];
  }

  function setSupportFilePreview(input, preview) {
    if (!input || !preview) return;
    previewObjectUrls.forEach(url => URL.revokeObjectURL(url));
    previewObjectUrls = [];
    const files = Array.from(input.files || []);
    preview.innerHTML = '';
    if (files.length > MAX_SUPPORT_IMAGES) {
      input.value = '';
      preview.innerHTML = `<p style="color:#dc2626;font-size:12.5px;">Anexe no máximo ${MAX_SUPPORT_IMAGES} imagens por mensagem.</p>`;
      return;
    }
    const invalid = files.find(file => !/^image\/(png|jpeg|webp|gif)$/i.test(file.type) || file.size > MAX_SUPPORT_IMAGE_BYTES);
    if (invalid) {
      input.value = '';
      preview.innerHTML = '<p style="color:#dc2626;font-size:12.5px;">Use imagens PNG, JPG, WEBP ou GIF de até 3 MB cada.</p>';
      return;
    }
    files.forEach((file, index) => {
      const objectUrl = URL.createObjectURL(file);
      previewObjectUrls.push(objectUrl);
      const chip = document.createElement('span');
      chip.className = 'support-preview-chip';
      chip.innerHTML = `<img src="${objectUrl}" alt="${escapeText(file.name)}" class="support-proof-thumb"><button type="button" class="support-preview-remove" aria-label="Remover ${escapeText(file.name)}"><i class="fa-solid fa-xmark"></i></button>`;
      chip.querySelector('button').addEventListener('click', () => {
        const nextFiles = files.filter((_, fileIndex) => fileIndex !== index);
        const transfer = new DataTransfer();
        nextFiles.forEach(nextFile => transfer.items.add(nextFile));
        input.files = transfer.files;
        setSupportFilePreview(input, preview);
      });
      preview.appendChild(chip);
    });
  }

  function fileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({
        nome: file.name,
        dataUrl: String(reader.result || '')
      });
      reader.onerror = () => reject(new Error(`Não foi possível ler a imagem ${file.name}.`));
      reader.readAsDataURL(file);
    });
  }

  function statusLabel(status) {
    const normalized = String(status || '').toUpperCase();
    if (normalized === 'EM_ANALISE') return 'Em análise';
    if (normalized === 'RESOLVIDO') return 'Resolvido';
    if (normalized === 'ENCERRADO') return 'Encerrado';
    return 'Aberto';
  }

  async function loadSupportList(selectedId) {
    const data = await api('/api/suporte/chamados');
    supportTickets = Array.isArray(data.chamados) ? data.chamados : [];
    supportProjects = Array.isArray(data.projetosUsuario) ? data.projetosUsuario : [];
    supportAdmin = Boolean(data.admin);
    renderSupportList(selectedId);
    fillSupportProjects();
  }

  function renderSupportList(selectedId) {
    const container = document.getElementById('suporte-lista-chamados');
    if (!container) return;
    if (!supportTickets.length) {
      container.innerHTML = '<p style="font-size:13px;color:var(--text-muted);">Você ainda não abriu chamados.</p>';
      return;
    }
    container.innerHTML = supportTickets.map(ticket => {
      const status = String(ticket.status || '').toUpperCase();
      const cls = status === 'RESOLVIDO' || status === 'ENCERRADO' ? 'st-resolvido' : (status === 'EM_ANALISE' ? 'st-analise' : 'st-aberto');
      return `<button type="button" class="support-ticket-item${String(ticket.id) === String(selectedId || activeSupportTicket || '') ? ' active' : ''}" data-ticket-id="${escapeText(ticket.id)}">
        <strong style="display:block;color:var(--text-heading);margin-bottom:6px;">${escapeText(ticket.assunto)}</strong>
        <span class="support-status-badge ${cls}">${escapeText(statusLabel(status))}</span>
        <small style="display:block;color:var(--text-muted);margin-top:7px;">${ticket.totalAnexos ? `${Number(ticket.totalAnexos)} imagem(ns) · ` : ''}${ticket.criadoEm ? new Date(ticket.criadoEm).toLocaleDateString('pt-BR') : ''}</small>
      </button>`;
    }).join('');
    container.querySelectorAll('[data-ticket-id]').forEach(button => {
      button.addEventListener('click', () => openSupportTicket(button.dataset.ticketId));
    });
  }

  function fillSupportProjects() {
    const select = document.getElementById('suporte-projeto');
    if (!select) return;
    const selected = new URLSearchParams(window.location.search).get('projetoId') || select.value;
    select.innerHTML = '<option value="">Nenhum projeto específico</option>' + supportProjects.map(project =>
      `<option value="${escapeText(project.id)}" data-custody-status="${escapeText(project.custodiaStatus || '')}">${escapeText(project.titulo || `Projeto ${project.id}`)}</option>`
    ).join('');
    if (selected && supportProjects.some(project => String(project.id) === String(selected))) select.value = selected;
    updateDisputeVisibility();
    if (!select.dataset.disputeListenerBound) {
      select.addEventListener('change', updateDisputeVisibility);
      select.dataset.disputeListenerBound = 'true';
    }
  }

  function updateDisputeVisibility() {
    const row = document.getElementById('suporte-disputa-row');
    const select = document.getElementById('suporte-projeto');
    if (!row || !select) return;
    const option = select.options[select.selectedIndex];
    const status = option ? String(option.dataset.custodyStatus || '').toUpperCase() : '';
    row.style.display = select.value && ['EM_CUSTODIA', 'ENTREGUE', 'EM_DISPUTA'].includes(status) ? 'flex' : 'none';
  }

  async function loadProofImages(container) {
    const images = Array.from(container.querySelectorAll('img[data-proof-url]'));
    for (const image of images) {
      try {
        const response = await fetch(image.dataset.proofUrl, {
          headers: { Authorization: 'Bearer ' + token() }
        });
        if (!response.ok) throw new Error(`Falha ao carregar imagem (${response.status}).`);
        const objectUrl = URL.createObjectURL(await response.blob());
        supportObjectUrls.push(objectUrl);
        image.src = objectUrl;
        image.addEventListener('click', () => {
          const overlay = document.createElement('div');
          overlay.className = 'support-lightbox-overlay';
          overlay.innerHTML = `<img src="${objectUrl}" alt="${escapeText(image.alt)}"><button type="button" aria-label="Fechar" style="position:absolute;top:20px;right:26px;border:0;background:transparent;color:#fff;font-size:32px;cursor:pointer;">&times;</button>`;
          overlay.addEventListener('click', () => overlay.remove());
          document.body.appendChild(overlay);
        });
      } catch (error) {
        image.alt = 'Imagem de prova indisponível';
      }
    }
  }

  async function openSupportTicket(id) {
    const container = document.getElementById('suporte-detalhe-container');
    if (!container) return;
    revokeSupportImages();
    activeSupportTicket = String(id);
    renderSupportList(activeSupportTicket);
    container.innerHTML = '<p style="color:var(--text-muted);">Carregando conversa...</p>';
    try {
      const data = await api(`/api/suporte/chamados/${encodeURIComponent(id)}`);
      const ticket = data.chamado;
      const isResolved = ['RESOLVIDO', 'ENCERRADO'].includes(String(ticket.status || '').toUpperCase());
      container.innerHTML = `
        <header style="display:flex;justify-content:space-between;gap:12px;align-items:flex-start;flex-wrap:wrap;margin-bottom:18px;">
          <div><span class="settings-eyebrow">Chamado #${escapeText(ticket.id)}</span><h2 style="margin:5px 0;color:var(--text-heading);">${escapeText(ticket.assunto)}</h2>
          <small style="color:var(--text-muted);">${escapeText(ticket.categoria)} · ${escapeText(statusLabel(ticket.status))}</small></div>
          ${ticket.projetoId ? `<span class="support-status-badge st-analise">Projeto ${escapeText(ticket.projetoId)}</span>` : ''}
        </header>
        <article class="support-message-card"><strong>${escapeText(ticket.usuarioAberturaNome || 'Solicitante')}</strong><p style="white-space:pre-wrap;margin:8px 0 0;">${escapeText(ticket.descricao)}</p></article>
        <div id="support-messages">
          ${(data.mensagens || []).map(message => `<article class="support-message-card${String(message.remetentePapel || '').includes('SUPORTE') ? ' role-admin' : ''}">
            <div style="display:flex;justify-content:space-between;gap:10px;"><strong>${escapeText(message.remetenteNome)}</strong><small style="color:var(--text-muted);">${message.criadoEm ? new Date(message.criadoEm).toLocaleString('pt-BR') : ''}</small></div>
            <p style="white-space:pre-wrap;margin:8px 0 0;">${escapeText(message.mensagem)}</p>
            ${message.anexos && message.anexos.length ? `<div class="support-proof-grid">${message.anexos.map(file => `<img class="support-proof-thumb" data-proof-url="${escapeText(file.url)}" alt="${escapeText(file.nomeArquivo)}">`).join('')}</div>` : ''}
          </article>`).join('')}
        </div>
        ${ticket.resolucao ? `<article class="support-message-card role-admin"><strong>Resolução oficial</strong><p style="white-space:pre-wrap;margin:8px 0 0;">${escapeText(ticket.resolucao)}</p></article>` : ''}
        ${!isResolved ? `<form id="support-reply-form" class="login-form" style="margin-top:18px;">
          <label class="input-group"><span>Responder ao chamado</span><div class="input-wrapper" style="align-items:flex-start;"><textarea id="support-reply-text" rows="3" placeholder="Escreva sua mensagem..." style="width:100%;border:0;outline:0;background:transparent;color:var(--text-color);font:inherit;resize:vertical;"></textarea></div></label>
          <label class="input-group"><span>Anexar imagens (até 4, 3 MB cada)</span><input type="file" id="support-reply-files" accept="image/png,image/jpeg,image/webp,image/gif" multiple><div id="support-reply-preview" class="support-proof-grid"></div></label>
          <button type="submit" class="login-btn"><i class="fa-solid fa-paper-plane"></i> Enviar resposta</button>
        </form>` : ''}
        ${supportAdmin && !isResolved ? `<form id="support-resolve-form" class="login-form" style="border-top:1px solid var(--border-color);padding-top:16px;margin-top:18px;">
          <label class="input-group"><span>Nota da mediação</span><div class="input-wrapper"><textarea id="support-resolution-text" rows="2" placeholder="Registre a decisão do FreeLink..." style="width:100%;border:0;outline:0;background:transparent;color:var(--text-color);font:inherit;resize:vertical;"></textarea></div></label>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            ${ticket.projetoId ? '<button type="button" class="settings-button settings-button-primary" data-resolution="LIBERAR_FREELANCER">Liberar pagamento ao freelancer</button><button type="button" class="settings-button settings-button-secondary" data-resolution="ESTORNAR_EMPRESA">Estornar à empresa</button>' : ''}
            ${ticket.projetoId && data.custodia && ['FALHOU', 'RECONCILIAR'].includes(String(data.custodia.repasseStatus || '').toUpperCase()) ? '<button type="button" class="settings-button settings-button-secondary" data-resolution="REENVIAR_REPASSE">Autorizar nova tentativa de repasse</button>' : ''}
            <button type="button" class="settings-button settings-button-secondary" data-resolution="ENCERRAR">Encerrar chamado</button>
          </div>
        </form>` : ''}
      `;
      await loadProofImages(container);
      bindSupportReply(container, id);
      bindSupportResolution(container, id);
    } catch (error) {
      container.innerHTML = `<p style="color:#dc2626;">${escapeText(error.message)}</p>`;
    }
  }

  function bindSupportReply(container, ticketId) {
    const form = container.querySelector('#support-reply-form');
    if (!form) return;
    const input = form.querySelector('#support-reply-files');
    const preview = form.querySelector('#support-reply-preview');
    input.addEventListener('change', () => setSupportFilePreview(input, preview));
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const button = form.querySelector('button[type="submit"]');
      const message = form.querySelector('#support-reply-text').value.trim();
      const files = Array.from(input.files || []);
      if (!message && !files.length) {
        showToast('Escreva uma resposta ou anexe uma imagem.', 'error');
        return;
      }
      button.disabled = true;
      try {
        const attachments = await Promise.all(files.map(fileAsDataUrl));
        await api(`/api/suporte/chamados/${encodeURIComponent(ticketId)}/mensagens`, {
          method: 'POST',
          body: { mensagem: message, anexos: attachments }
        });
        await loadSupportList(ticketId);
        await openSupportTicket(ticketId);
      } catch (error) {
        showToast(error.message, 'error');
        button.disabled = false;
      }
    });
  }

  function bindSupportResolution(container, ticketId) {
    container.querySelectorAll('[data-resolution]').forEach(button => {
      button.addEventListener('click', async () => {
        const action = button.dataset.resolution;
        const promptText = action === 'LIBERAR_FREELANCER'
          ? 'Confirmar a decisão de liberar o valor ao freelancer?'
          : (action === 'ESTORNAR_EMPRESA'
            ? 'Confirmar o estorno do valor à empresa?'
            : (action === 'REENVIAR_REPASSE'
              ? 'Verifique primeiro no painel Asaas que a tentativa anterior falhou ou não foi criada. Só então autorize um novo envio. Continuar?'
              : 'Encerrar este chamado?'));
        if (!window.confirm(promptText)) return;
        container.querySelectorAll('[data-resolution]').forEach(item => { item.disabled = true; });
        try {
          const note = (container.querySelector('#support-resolution-text') || {}).value || '';
          const result = await api(`/api/suporte/chamados/${encodeURIComponent(ticketId)}/resolver`, {
            method: 'POST',
            body: { acao: action, resolucao: note.trim() }
          });
          showToast(result.mensagem || 'Decisão de mediação registrada.', 'success');
          await loadSupportList(ticketId);
          await openSupportTicket(ticketId);
        } catch (error) {
          showToast(error.message, 'error');
          container.querySelectorAll('[data-resolution]').forEach(item => { item.disabled = false; });
        }
      });
    });
  }

  async function initSupport() {
    const form = document.getElementById('form-suporte-novo');
    if (!form || !token()) return;
    const fileInput = document.getElementById('suporte-anexos');
    const preview = document.getElementById('suporte-preview-novo');
    const projectSelect = document.getElementById('suporte-projeto');
    const ticketQuery = new URLSearchParams(window.location.search).get('chamado');
    if (fileInput) fileInput.addEventListener('change', () => setSupportFilePreview(fileInput, preview));

    try {
      await loadSupportList(ticketQuery);
      if (ticketQuery && supportTickets.some(ticket => String(ticket.id) === String(ticketQuery))) {
        await openSupportTicket(ticketQuery);
      }
    } catch (error) {
      const list = document.getElementById('suporte-lista-chamados');
      if (list) list.innerHTML = `<p style="color:#dc2626;">${escapeText(error.message)}</p>`;
    }

    form.addEventListener('submit', async event => {
      event.preventDefault();
      const button = document.getElementById('btn-enviar-chamado');
      const files = Array.from((fileInput && fileInput.files) || []);
      const projectId = projectSelect ? projectSelect.value : '';
      const dispute = document.getElementById('suporte-abrir-disputa');
      if (!projectId && dispute && dispute.checked) {
        showToast('Selecione o projeto relacionado antes de abrir uma disputa.', 'error');
        return;
      }
      if (button) button.disabled = true;
      try {
        const attachments = await Promise.all(files.map(fileAsDataUrl));
        const data = await api('/api/suporte/chamados', {
          method: 'POST',
          body: {
            categoria: document.getElementById('suporte-categoria').value,
            assunto: document.getElementById('suporte-assunto').value.trim(),
            descricao: document.getElementById('suporte-descricao').value.trim(),
            projetoId,
            abrirDisputa: Boolean(dispute && dispute.checked && projectId),
            anexos: attachments
          }
        });
        form.reset();
        if (preview) preview.innerHTML = '';
        const disputeRow = document.getElementById('suporte-disputa-row');
        if (disputeRow) disputeRow.style.display = 'none';
        showToast(data.mensagem || 'Chamado enviado.', 'success');
        await loadSupportList(data.chamadoId);
        if (data.chamadoId) await openSupportTicket(data.chamadoId);
      } catch (error) {
        showToast(error.message, 'error');
      } finally {
        if (button) button.disabled = false;
      }
    });
  }

  function init() {
    initWallet();
    initBankForms();
    initSupport();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
