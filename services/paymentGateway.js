const crypto = require('crypto');

const TAXA_INTERMEDIACAO_PERCENTUAL = 20;

const MEIOS_PAGAMENTO = {
    PIX: {
        codigo: 'PIX',
        nome: 'Pix (Aprovação instantânea)',
        descricao: 'Gera chave Pix Copia e Cola com confirmação rápida.',
        suportaParcelamento: false
    },
    CARTAO_CREDITO: {
        codigo: 'CARTAO_CREDITO',
        nome: 'Cartão de Crédito',
        descricao: 'Pagamento imediato no cartão com validação segura.',
        suportaParcelamento: true
    },
    BOLETO: {
        codigo: 'BOLETO',
        nome: 'Boleto Bancário',
        descricao: 'Gera linha digitável rastreável para compensação bancária.',
        suportaParcelamento: false
    }
};

function arredondarMoeda(valor) {
    return Math.round((Number(valor) + Number.EPSILON) * 100) / 100;
}

function calcularValoresAporte(valorBase) {
    const base = arredondarMoeda(valorBase);
    if (!Number.isFinite(base) || base <= 0) {
        return null;
    }
    const taxaPlataforma = arredondarMoeda(base * (TAXA_INTERMEDIACAO_PERCENTUAL / 100));
    const valorTotal = arredondarMoeda(base + taxaPlataforma);
    return {
        valorBase: base,
        percentualTaxa: TAXA_INTERMEDIACAO_PERCENTUAL,
        taxaPlataforma,
        valorTotal
    };
}

function obterProvedorAtivo() {
    const provider = String(process.env.PAYMENT_GATEWAY_PROVIDER || 'sandbox').trim().toLowerCase();
    if (provider === 'mercadopago') {
        let webhookUrl;
        try {
            webhookUrl = new URL(String(process.env.MERCADOPAGO_WEBHOOK_URL || ''));
        } catch (error) {
            return 'sandbox';
        }
        if (process.env.MERCADOPAGO_ACCESS_TOKEN &&
            process.env.MERCADOPAGO_WEBHOOK_SECRET &&
            webhookUrl.protocol === 'https:' &&
            webhookUrl.pathname.replace(/\/$/, '') === '/api/webhooks/mercadopago') {
            return 'mercadopago';
        }
    }

    if (provider === 'asaas') {
        let webhookUrl;
        try {
            webhookUrl = new URL(String(process.env.ASAAS_WEBHOOK_URL || ''));
        } catch (error) {
            return 'sandbox';
        }
        if (process.env.ASAAS_API_KEY &&
            process.env.ASAAS_WEBHOOK_TOKEN &&
            webhookUrl.protocol === 'https:' &&
            webhookUrl.pathname.replace(/\/$/, '') === '/api/webhooks/asaas' &&
            ['sandbox', 'production'].includes(String(process.env.ASAAS_ENVIRONMENT || '').toLowerCase())) {
            return 'asaas';
        }
    }
    return 'sandbox';
}

function obterBaseAsaas() {
    return String(process.env.ASAAS_ENVIRONMENT || '').toLowerCase() === 'production'
        ? 'https://api.asaas.com'
        : 'https://api-sandbox.asaas.com';
}

async function requisitarAsaas(endpoint, options = {}) {
    const response = await fetch(`${obterBaseAsaas()}${endpoint}`, {
        ...options,
        headers: {
            access_token: process.env.ASAAS_API_KEY,
            'Content-Type': 'application/json',
            ...(options.headers || {})
        },
        signal: AbortSignal.timeout(15000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const detalhe = Array.isArray(data.errors) && data.errors[0] && data.errors[0].description;
        const erro = new Error(detalhe || 'O Asaas recusou a operação.');
        erro.status = response.status;
        throw erro;
    }
    return data;
}

async function obterOuCriarClienteAsaas(usuario) {
    let perfil = {};
    try {
        perfil = JSON.parse(usuario.perfil_json || '{}');
    } catch (error) {
        perfil = {};
    }
    const cnpj = String(perfil.cnpj || perfil.documento || '').replace(/\D/g, '');
    if (cnpj.length !== 14) {
        throw new Error('Complete o CNPJ da empresa no perfil antes de gerar uma cobrança real.');
    }

    const externalReference = `freelink-empresa-${usuario.id_usuario}`;
    const consulta = await requisitarAsaas(`/v3/customers?externalReference=${encodeURIComponent(externalReference)}&limit=1`);
    const existente = Array.isArray(consulta.data) && consulta.data.find(cliente => !cliente.deleted);
    if (existente) return existente.id;

    const cliente = await requisitarAsaas('/v3/customers', {
        method: 'POST',
        body: JSON.stringify({
            name: String(perfil.razaoSocial || usuario.nome || 'Empresa FreeLink').slice(0, 100),
            cpfCnpj: cnpj,
            email: usuario.email,
            externalReference,
            notificationDisabled: true
        })
    });
    if (!cliente.id) throw new Error('O Asaas não retornou o identificador do pagador.');
    return cliente.id;
}

async function iniciarCobrancaAsaas({ meio, calculo, referencia, usuario }) {
    if (meio === 'CARTAO_CREDITO') {
        return { ok: false, erro: 'O pagamento real por cartão exige tokenização segura do cartão no SDK do Asaas. Use Pix ou boleto.' };
    }
    try {
        const customer = await obterOuCriarClienteAsaas(usuario);
        const hoje = new Date();
        const diasVencimento = meio === 'BOLETO' ? 3 : 0;
        hoje.setDate(hoje.getDate() + diasVencimento);
        const dueDate = [
            hoje.getFullYear(),
            String(hoje.getMonth() + 1).padStart(2, '0'),
            String(hoje.getDate()).padStart(2, '0')
        ].join('-');
        const payment = await requisitarAsaas('/v3/payments', {
            method: 'POST',
            body: JSON.stringify({
                customer,
                billingType: meio === 'PIX' ? 'PIX' : 'BOLETO',
                value: calculo.valorTotal,
                dueDate,
                description: `Aporte FreeLink: base R$ ${calculo.valorBase.toFixed(2)} + taxa 20% R$ ${calculo.taxaPlataforma.toFixed(2)}`,
                externalReference: referencia
            })
        });

        const detalhes = {
            idGateway: payment.id,
            boletoUrl: payment.bankSlipUrl || payment.invoiceUrl || null
        };
        if (meio === 'PIX') {
            const pix = await requisitarAsaas(`/v3/payments/${encodeURIComponent(payment.id)}/pixQrCode`);
            detalhes.pixCopiaCola = pix.payload || null;
            detalhes.pixImagemBase64 = pix.encodedImage || null;
            detalhes.expiraEm = pix.expirationDate || null;
        } else {
            const boleto = await requisitarAsaas(`/v3/payments/${encodeURIComponent(payment.id)}/identificationField`);
            detalhes.boletoLinhaDigitavel = boleto.identificationField || null;
        }

        return {
            ok: true,
            provedor: 'asaas',
            sandbox: false,
            meioPagamento: meio,
            referenciaExterna: referencia,
            status: 'PENDENTE',
            ...calculo,
            detalhes
        };
    } catch (err) {
        return { ok: false, erro: `Falha ao iniciar cobrança no Asaas: ${err.message}` };
    }
}

async function iniciarRepasseAsaas({ valor, dadosBancarios, referenciaExterna }) {
    const pixTipos = {
        CPF: 'CPF',
        CNPJ: 'CNPJ',
        EMAIL: 'EMAIL',
        'E-MAIL': 'EMAIL',
        TELEFONE: 'PHONE',
        PHONE: 'PHONE',
        EVP: 'EVP',
        'CHAVE ALEATORIA': 'EVP'
    };
    const tipoChave = pixTipos[String(dadosBancarios.pix_tipo || '').trim().toUpperCase()];
    const chaveInformada = String(dadosBancarios.pix_chave || '').trim();
    const chave = ['CPF', 'CNPJ', 'PHONE'].includes(tipoChave)
        ? chaveInformada.replace(/\D/g, '')
        : chaveInformada;
    const valorTransferencia = arredondarMoeda(valor);
    if (!tipoChave || !chave || !Number.isFinite(valorTransferencia) || valorTransferencia <= 0) {
        return { ok: false, definitivo: true, erro: 'Cadastre uma chave Pix válida para receber o repasse.' };
    }

    try {
        const transfer = await requisitarAsaas('/v3/transfers', {
            method: 'POST',
            body: JSON.stringify({
                value: valorTransferencia,
                operationType: 'PIX',
                pixAddressKey: chave,
                pixAddressKeyType: tipoChave,
                externalReference: referenciaExterna,
                description: `FreeLink - pagamento de projeto ${String(referenciaExterna).replace(/^freelink-projeto-/, '')}`
            })
        });
        if (!transfer.id) {
            return { ok: false, definitivo: false, erro: 'O Asaas não retornou o identificador do repasse; verifique a operação antes de reenviar.' };
        }
        const statusGateway = String(transfer.status || '').toUpperCase();
        return {
            ok: true,
            idGateway: transfer.id,
            status: statusGateway === 'DONE'
                ? 'CONCLUIDO'
                : (['FAILED', 'CANCELLED'].includes(statusGateway) ? 'FALHOU' : 'PROCESSANDO'),
            comprovanteUrl: transfer.transactionReceiptUrl || null,
            motivoFalha: transfer.failReason || null
        };
    } catch (erro) {
        return {
            ok: false,
            definitivo: Number.isInteger(erro.status) && erro.status >= 400 && erro.status < 500,
            erro: erro.message
        };
    }
}

function listarMeiosPagamento() {
    const provedor = obterProvedorAtivo();
    return {
        provedor,
        sandbox: provedor === 'sandbox',
        ambienteGateway: provedor === 'asaas'
            ? String(process.env.ASAAS_ENVIRONMENT || '').toLowerCase()
            : null,
        percentualTaxa: TAXA_INTERMEDIACAO_PERCENTUAL,
        meios: Object.values(MEIOS_PAGAMENTO)
    };
}

function gerarCodigoPixSandbox(referencia, valorTotal) {
    const valorFmt = valorTotal.toFixed(2);
    return `00020126580014BR.GOV.BCB.PIX0136freelink-pagamentos@freelink.com.br520400005303986540${valorFmt.length}${valorFmt}5802BR5913FREELINK TCC6009SAO PAULO62180514${referencia}6304A1B2`;
}

function gerarLinhaDigitavelBoletoSandbox(referencia, valorTotal) {
    const centavos = String(Math.round(valorTotal * 100)).padStart(10, '0');
    const sufixo = String(parseInt(crypto.createHash('sha1').update(referencia).digest('hex').slice(0, 8), 16)).padStart(10, '0').slice(0, 10);
    return `34191.79001 01043.510047 91020.150008 1 ${centavos}${sufixo}`;
}

/**
 * Processa ou inicia uma cobrança de aporte na carteira digital.
 * Estruturado de forma modular para permitir troca entre modo sandbox
 * e Mercado Pago com cobrança, webhook e credenciais configurados.
 */
async function iniciarCobrancaCarteira({ meioPagamento, valorBase, usuario, dadosCartao }) {
    const meio = String(meioPagamento || '').trim().toUpperCase();
    if (!MEIOS_PAGAMENTO[meio]) {
        return { ok: false, erro: 'Meio de pagamento inválido. Escolha PIX, CARTAO_CREDITO ou BOLETO.' };
    }

    const calculo = calcularValoresAporte(valorBase);
    if (!calculo) {
        return { ok: false, erro: 'Informe um valor base válido maior que zero.' };
    }

    const provedor = obterProvedorAtivo();
    let cartaoResumo = null;
    if (meio === 'CARTAO_CREDITO') {
        if (provedor === 'mercadopago') {
            const tokenCartao = String(dadosCartao && dadosCartao.token || '').trim();
            const metodoCartao = String(dadosCartao && dadosCartao.paymentMethodId || '').trim();
            if (!tokenCartao || !/^[a-z0-9_-]+$/i.test(metodoCartao)) {
                return { ok: false, erro: 'O pagamento real por cartão exige tokenização segura pelo SDK do gateway.' };
            }
            cartaoResumo = {
                ultimos4: String(dadosCartao.lastFourDigits || '').replace(/\D/g, '').slice(-4),
                titular: String(dadosCartao.titular || '').trim().slice(0, 100),
                parcelas: Math.max(1, Math.min(12, Number(dadosCartao.parcelas || 1) || 1))
            };
        } else {
            cartaoResumo = {
                ultimos4: '',
                titular: 'Simulação FreeLink',
                parcelas: 1
            };
        }
    }

    const referencia = `${meio.slice(0, 3)}-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    if (provedor === 'asaas') {
        return iniciarCobrancaAsaas({ meio, calculo, referencia, usuario });
    }

    if (provedor === 'mercadopago') {
        try {
            const paymentMethodId = meio === 'PIX'
                ? 'pix'
                : (meio === 'BOLETO' ? 'bolbradesco' : dadosCartao.paymentMethodId);
            const body = {
                transaction_amount: calculo.valorTotal,
                description: `Aporte Carteira FreeLink (Base R$ ${calculo.valorBase.toFixed(2)} + Taxa 20% R$ ${calculo.taxaPlataforma.toFixed(2)})`,
                payment_method_id: paymentMethodId,
                external_reference: referencia,
                payer: {
                    email: usuario.email,
                    first_name: String(usuario.nome || 'Empresa').split(' ')[0]
                }
            };
            if (process.env.MERCADOPAGO_WEBHOOK_URL) {
                body.notification_url = process.env.MERCADOPAGO_WEBHOOK_URL;
            }
            if (meio === 'CARTAO_CREDITO') {
                body.token = dadosCartao.token;
                body.installments = cartaoResumo.parcelas;
            }
            const resp = await fetch('https://api.mercadopago.com/v1/payments', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${process.env.MERCADOPAGO_ACCESS_TOKEN}`,
                    'X-Idempotency-Key': referencia
                },
                body: JSON.stringify(body)
            });
            const data = await resp.json();
            if (!resp.ok) {
                return { ok: false, erro: data.message || 'Gateway externo recusou a cobrança.' };
            }
            const statusGateway = String(data.status || '').toLowerCase();
            const statusFinal = statusGateway === 'approved'
                ? 'CONCLUIDA'
                : (['rejected', 'cancelled'].includes(statusGateway) ? 'FALHOU' : 'PENDENTE');
            return {
                ok: true,
                provedor: 'mercadopago',
                sandbox: false,
                meioPagamento: meio,
                referenciaExterna: referencia,
                status: statusFinal,
                ...calculo,
                detalhes: {
                    pixCopiaCola: data.point_of_interaction?.transaction_data?.qr_code || null,
                    boletoLinhaDigitavel: data.transaction_details?.digitable_line || null,
                    boletoUrl: data.transaction_details?.external_resource_url || null,
                    idGateway: data.id || null,
                    cartao: cartaoResumo
                }
            };
        } catch (err) {
            return { ok: false, erro: 'Falha ao comunicar com o gateway de pagamento externo: ' + err.message };
        }
    }

    // O cartão sandbox não coleta nem armazena dados reais.
    if (meio === 'CARTAO_CREDITO') {
        return {
            ok: true,
            provedor: 'sandbox',
            sandbox: true,
            meioPagamento: meio,
            referenciaExterna: referencia,
            status: 'CONCLUIDA',
            ...calculo,
            detalhes: {
                cartao: cartaoResumo,
                mensagem: `Simulação de pagamento por cartão aprovada (${cartaoResumo.parcelas}x).`
            }
        };
    }

    if (meio === 'PIX') {
        return {
            ok: true,
            provedor: 'sandbox',
            sandbox: true,
            meioPagamento: meio,
            referenciaExterna: referencia,
            status: 'PENDENTE',
            ...calculo,
            detalhes: {
                pixCopiaCola: gerarCodigoPixSandbox(referencia, calculo.valorTotal),
                expiraEmMinutos: 30
            }
        };
    }

    return {
        ok: true,
        provedor: 'sandbox',
        sandbox: true,
        meioPagamento: meio,
        referenciaExterna: referencia,
        status: 'PENDENTE',
        ...calculo,
        detalhes: {
            boletoLinhaDigitavel: gerarLinhaDigitavelBoletoSandbox(referencia, calculo.valorTotal),
            vencimentoDias: 3
        }
    };
}

module.exports = {
    TAXA_INTERMEDIACAO_PERCENTUAL,
    MEIOS_PAGAMENTO,
    arredondarMoeda,
    calcularValoresAporte,
    obterProvedorAtivo,
    obterBaseAsaas,
    requisitarAsaas,
    listarMeiosPagamento,
    iniciarCobrancaCarteira,
    iniciarRepasseAsaas
};
