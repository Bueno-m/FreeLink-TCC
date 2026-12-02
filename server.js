// server.js
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const db = require('./db');
const { contemTermoExplicito, contemConteudoProibidoChat } = require('./js/chat-moderacao');
const paymentGateway = require('./services/paymentGateway');
const { extractHistoricalProjectReviews } = require('./services/historicalReviews');
const { proposalBelongsToUser } = require('./services/projectManagement');
const { SERVICE_STATUSES, deriveServiceStatus } = require('./services/serviceCompletion');
const {
    criarTokenRedefinicao,
    validarFormatoTokenRedefinicao,
    hashTokenRedefinicao
} = require('./services/passwordReset');
const { emailRedefinicaoConfigurado, enviarEmailRedefinicao } = require('./services/emailService');

const app = express();
app.set('trust proxy', 1);
app.use(cors()); // Permite que seu frontend converse com este backend
app.use(express.json({ limit: '17mb' })); // Suporta até quatro imagens de prova de 3 MB em base64

// --- Sessão: token assinado com HMAC (validade de 30 dias) ---
const crypto = require('crypto');
const SEGREDO = process.env.AUTH_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.AUTH_SECRET) console.warn('AVISO: defina AUTH_SECRET no .env para manter as sessões após reiniciar o servidor.');

function gerarTokenSessao(idUsuario) {
    const corpo = Buffer.from(JSON.stringify({ id: idUsuario, exp: Date.now() + 30 * 24 * 3600 * 1000 })).toString('base64url');
    const assinatura = crypto.createHmac('sha256', SEGREDO).update(corpo).digest('base64url');
    return corpo + '.' + assinatura;
}

function autenticar(req, res, next) {
    const authHeader = req.headers.authorization || '';
    const [tipo, tokenHeader] = authHeader.split(' ');
    const tokenQuery = typeof req.query.token === 'string' ? req.query.token : '';
    const token = (tipo === 'Bearer' && tokenHeader) ? tokenHeader : tokenQuery;
    if (!token || !token.includes('.')) return res.status(401).json({ erro: 'Não autenticado' });
    const [corpo, assinatura] = token.split('.');
    const esperada = crypto.createHmac('sha256', SEGREDO).update(corpo).digest('base64url');
    const a = Buffer.from(assinatura), b = Buffer.from(esperada);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ erro: 'Sessão inválida' });
    try {
        const dados = JSON.parse(Buffer.from(corpo, 'base64url').toString());
        if (!dados.id || dados.exp < Date.now()) return res.status(401).json({ erro: 'Sessão expirada' });
        req.idUsuario = dados.id;
        next();
    } catch (e) {
        res.status(401).json({ erro: 'Sessão inválida' });
    }
}

function autenticarOpcional(req, res, next) {
    if (!req.headers.authorization && !req.query.token) return next();
    const authHeader = req.headers.authorization || '';
    const [tipo, tokenHeader] = authHeader.split(' ');
    const tokenQuery = typeof req.query.token === 'string' ? req.query.token : '';
    const token = (tipo === 'Bearer' && tokenHeader) ? tokenHeader : tokenQuery;
    if (!token || !token.includes('.')) return next();
    const [corpo, assinatura] = token.split('.');
    const esperada = crypto.createHmac('sha256', SEGREDO).update(corpo).digest('base64url');
    const a = Buffer.from(assinatura), b = Buffer.from(esperada);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return next();
    try {
        const dados = JSON.parse(Buffer.from(corpo, 'base64url').toString());
        if (dados.id && dados.exp >= Date.now()) req.idUsuario = dados.id;
    } catch (e) {}
    next();
}

function lerPerfil(json) {
    try { return json ? JSON.parse(json) : {}; } catch (e) { return {}; }
}
const path = require('path');
const SUPPORT_UPLOAD_DIR = process.env.SUPPORT_UPLOAD_DIR
    ? path.resolve(process.env.SUPPORT_UPLOAD_DIR)
    : path.join(__dirname, 'uploads', 'suporte');
try {
    fs.mkdirSync(SUPPORT_UPLOAD_DIR, { recursive: true });
} catch (errDir) {
    console.warn('Aviso: não foi possível criar pasta de uploads de suporte:', errDir.message);
}

const ADMIN_EMAILS = String(process.env.ADMIN_EMAILS || '')
    .split(',')
    .map(e => e.trim().toLowerCase())
    .filter(Boolean);

function ehAdminSuporte(usuario) {
    return Boolean(usuario && usuario.email && ADMIN_EMAILS.includes(String(usuario.email).trim().toLowerCase()));
}

async function carregarUsuarioReq(idUsuario, client = db) {
    const { rows } = await client.query(
        'SELECT id_usuario, nome, email, tipo_usuario, avaliacao_media, foto_perfil, biografia, link_portfolio, perfil_json FROM USUARIO WHERE id_usuario = $1',
        [idUsuario]
    );
    return rows[0] || null;
}

function normalizarIdNum(valor) {
    const num = String(valor == null ? '' : valor).replace(/^(db_|google_)/i, '').trim();
    return /^\d+$/.test(num) ? Number(num) : null;
}

async function registrarHistoricoAcordo(client, {
    projetoId,
    usuarioId,
    evento,
    descricao,
    snapshot = {},
    propostaId = null
}) {
    await client.query(
        `INSERT INTO ACORDO_HISTORICO
         (projeto_id, usuario_id, proposta_id, evento, descricao, escopo, valor, prazo, modalidade, status, status_servico)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
            projetoId,
            usuarioId || null,
            propostaId,
            evento,
            descricao || null,
            snapshot.escopo ?? null,
            snapshot.valor_acordado ?? snapshot.valor ?? null,
            snapshot.prazo ?? null,
            snapshot.modalidade ?? null,
            snapshot.status ?? null,
            snapshot.status_servico ?? null
        ]
    );
}

function usuarioEhDonoProjeto(projeto, usuario) {
    if (!projeto || !usuario) return false;
    const idProj = normalizarIdNum(projeto.criadorId);
    if (idProj && Number(idProj) === Number(usuario.id_usuario)) return true;
    const emailProj = String(projeto.criadorEmail || '').trim().toLowerCase();
    const emailUser = String(usuario.email || '').trim().toLowerCase();
    if (emailProj && emailUser && emailProj === emailUser) return true;
    return false;
}

function usuarioEhFreelancerProjeto(projeto, usuario, custodia) {
    if (!projeto || !usuario) return false;
    if (custodia && custodia.freelancer_id && Number(custodia.freelancer_id) === Number(usuario.id_usuario)) return true;
    const idFree = normalizarIdNum(projeto.freelancerContratadoId);
    if (idFree && Number(idFree) === Number(usuario.id_usuario)) return true;
    const emailFree = String(projeto.freelancerContratadoEmail || '').trim().toLowerCase();
    const emailUser = String(usuario.email || '').trim().toLowerCase();
    if (emailFree && emailUser && emailFree === emailUser) return true;
    const propostas = Array.isArray(projeto.listaPropostas) ? projeto.listaPropostas : [];
    return propostas.some(p =>
        p && String(p.status || '').toLowerCase() === 'aceita' && (
            (normalizarIdNum(p.usuarioId) === Number(usuario.id_usuario)) ||
            (p.usuarioEmail && emailUser && String(p.usuarioEmail).trim().toLowerCase() === emailUser)
        )
    );
}

function mascararCnpj(cnpj) {
    const digitos = String(cnpj || '').replace(/\D/g, '');
    if (digitos.length !== 14) return '';
    return `${digitos.slice(0, 2)}.${digitos.slice(2, 5)}.***/****-${digitos.slice(12, 14)}`;
}
app.use((req, res, next) => { res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups'); next(); });
app.use(express.static(path.join(__dirname, 'html'))); // Serve a pasta html/ (index.html) na raiz http://localhost:3000/
app.use(express.static(__dirname)); // Serve html/, css/, js/, img/ em http://localhost:3000

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'html', 'index.html'));
});

app.use((req, res, next) => {
    const rota = String(req.path || '');
    if (rota.startsWith('/api/carteira') || rota.startsWith('/api/webhooks') ||
        rota.startsWith('/api/freelancer/dados-bancarios') ||
        /^\/api\/projetos\/[^/]+\/(entregar|aprovar-entrega)$/.test(rota)) {
        return res.status(410).json({
            erro: 'Carteira e custódia foram desativadas. Pagamentos e etapas do acordo são tratados diretamente entre as partes.'
        });
    }
    return next();
});

// Rota de exemplo: Buscar todos os serviços disponíveis
app.get('/api/servicos', async (req, res) => {
    try {
        const sql = "SELECT * FROM SERVICO WHERE status = 'ABERTO'";
        const { rows } = await db.query(sql);
        res.json(rows);
    } catch (erro) {
        return res.status(500).json({ erro: 'Erro ao buscar serviços' });
    }
});

// Métricas reais da plataforma (tela inicial)
function lerValorProposta(valor) {
    if (typeof valor === 'number') return Number.isFinite(valor) && valor >= 0 ? valor : null;
    const texto = String(valor || '').replace(/[^\d,.-]/g, '');
    if (!texto) return null;
    const normalizado = texto.includes(',') ? texto.replace(/\./g, '').replace(',', '.') : texto;
    const numero = Number(normalizado);
    return Number.isFinite(numero) && numero >= 0 ? numero : null;
}

app.get('/api/metricas', async (req, res) => {
    try {
        const [usuariosResult, projetosResult] = await Promise.all([
            db.query("SELECT COUNT(*) AS total FROM USUARIO WHERE tipo_usuario = 'FREELANCER'"),
            db.query('SELECT dados_json, criado_em FROM PLATAFORMA_PROJETO')
        ]);

        let projetosConcluidos = 0;
        let valorProjetosConcluidos = 0;
        const avaliacoes = [];
        const horasPrimeiraProposta = [];

        for (const row of projetosResult.rows) {
            const projeto = lerPerfil(row.dados_json);
            const propostas = Array.isArray(projeto.listaPropostas)
                ? projeto.listaPropostas.filter(p => p && typeof p === 'object')
                : [];

            if (String(projeto.statusContratacao || '').toLowerCase() === 'concluido') {
                projetosConcluidos += 1;
                const propostaAceita = projeto.propostaAceitaId
                    ? propostas.find(p => String(p.id) === String(projeto.propostaAceitaId))
                    : null;
                const propostaFinalizada = propostaAceita
                    || propostas.find(p => String(p.status || '').toLowerCase() === 'aceita');
                const valor = propostaFinalizada ? lerValorProposta(propostaFinalizada.valor) : null;
                if (valor !== null) valorProjetosConcluidos += valor;
            }

            for (const avaliacao of [projeto.avaliacaoContratante, projeto.avaliacaoFreelancer]) {
                const nota = Number(avaliacao && avaliacao.estrelas);
                if (Number.isFinite(nota) && nota >= 1 && nota <= 5) avaliacoes.push(nota);
            }

            const criadoEm = new Date(row.criado_em).getTime();
            if (!Number.isFinite(criadoEm)) continue;
            const propostasComData = propostas
                .map(p => Date.parse(p.criadaEm))
                .filter(data => Number.isFinite(data) && data >= criadoEm);
            if (propostasComData.length) {
                const primeiraProposta = Math.min(...propostasComData);
                horasPrimeiraProposta.push((primeiraProposta - criadoEm) / 3600000);
            }
        }

        const mediaAvaliacoes = avaliacoes.length
            ? avaliacoes.reduce((total, nota) => total + nota, 0) / avaliacoes.length
            : null;
        const taxaSatisfacao = avaliacoes.length
            ? avaliacoes.filter(nota => nota >= 4).length / avaliacoes.length * 100
            : null;

        res.json({
            projetos_concluidos: projetosConcluidos,
            profissionais: Number(usuariosResult.rows[0].total),
            media_avaliacoes: mediaAvaliacoes,
            total_avaliacoes: avaliacoes.length,
            taxa_satisfacao: taxaSatisfacao,
            valor_projetos_concluidos: valorProjetosConcluidos,
            horas_primeira_proposta: horasPrimeiraProposta.length
                ? horasPrimeiraProposta.reduce((total, horas) => total + horas, 0) / horasPrimeiraProposta.length
                : null
        });
    } catch (erro) {
        console.error('Erro ao calcular métricas:', erro.message);
        return res.status(500).json({ erro: 'Erro ao buscar métricas' });
    }
});

const PORTA = process.env.PORT || 3000;
app.listen(PORTA, () => {
    console.log(`Servidor rodando na porta ${PORTA}`);
});

const { OAuth2Client } = require('google-auth-library');
const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

// Decodifica o payload de um JWT do Google (usado como fallback local quando verifyIdToken falha por rede/relógio)
function decodificarJwtGoogle(token) {
    if (!token || typeof token !== 'string') return null;
    const partes = token.split('.');
    if (partes.length !== 3) return null;
    try {
        const payload = JSON.parse(Buffer.from(partes[1], 'base64url').toString('utf8'));
        const clientId = process.env.GOOGLE_CLIENT_ID;
        if (clientId && payload.aud !== clientId) return null;
        if (!['accounts.google.com', 'https://accounts.google.com'].includes(payload.iss)) return null;
        if (!payload.email || !payload.sub) return null;
        return payload;
    } catch (e) {
        return null;
    }
}

// Rota para Cadastro/Login com Google
app.post('/api/auth/google', async (req, res) => {
    const { token, tipo_usuario } = req.body || {}; // Recebe o token do Google e o tipo (Cliente/Freelancer)

    let payload = null;
    try {
        // 1. Verifica se o token é real e foi gerado pelo Google
        const ticket = await client.verifyIdToken({
            idToken: token,
            audience: process.env.GOOGLE_CLIENT_ID,
        });
        payload = ticket.getPayload();
    } catch (errVerify) {
        console.warn('Aviso: verifyIdToken falhou (' + errVerify.message + '), usando decodificação local do JWT.');
        payload = decodificarJwtGoogle(token);
    }

    if (!payload || !payload.email) {
        return res.status(401).json({ erro: 'Token do Google inválido ou expirado.' });
    }

    // 2. Verifica se o usuário já existe no banco
    let resultados;
    try {
        const resBusca = await db.query('SELECT * FROM USUARIO WHERE LOWER(email) = LOWER($1)', [payload.email]);
        resultados = resBusca.rows;
    } catch (erro) {
        console.error('Erro no banco ao buscar usuário Google:', erro.message);
        return res.status(500).json({ erro: 'Erro no banco de dados: ' + erro.message });
    }

    if (resultados.length > 0) {
        // Usuário já existe, faz o login e devolve o perfil salvo no banco
        const u = resultados[0];
        if (!u.google_id && payload.sub) {
            try {
                await db.query('UPDATE USUARIO SET google_id = $1 WHERE id_usuario = $2', [payload.sub, u.id_usuario]);
            } catch (errUpd) {
                console.error('Erro ao atualizar google_id:', errUpd.message);
            }
        }
        const perfilSalvo = lerPerfil(u.perfil_json);
        if (perfilSalvo.foto === undefined && (u.foto_perfil || payload.picture)) {
            perfilSalvo.foto = u.foto_perfil || payload.picture;
        }
        return res.json({
            mensagem: 'Login realizado com sucesso',
            token: gerarTokenSessao(u.id_usuario),
            usuario: {
                id: u.id_usuario,
                nome: (perfilSalvo && perfilSalvo.nome) || u.nome,
                email: u.email,
                tipo_usuario: u.tipo_usuario,
                foto_perfil: u.foto_perfil || payload.picture || '',
                perfil: perfilSalvo
            }
        });
    } else {
        return res.status(404).json({ erro: 'Crie sua conta pelo formulário para informar e validar CPF ou CNPJ.' });
    }
});

// --- Hash e verificação de senha (scrypt nativo do Node.js) ---
function hashSenha(senha) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(String(senha), salt, 64).toString('hex');
    return `scrypt:${salt}:${hash}`;
}

function verificarSenha(senhaDigitada, senhaBanco) {
    if (!senhaBanco) return false;
    const str = String(senhaBanco);
    if (str.startsWith('scrypt:')) {
        const [, salt, hashHex] = str.split(':');
        if (!salt || !hashHex) return false;
        const hashTentativa = crypto.scryptSync(String(senhaDigitada), salt, 64);
        const hashSalvo = Buffer.from(hashHex, 'hex');
        return hashTentativa.length === hashSalvo.length && crypto.timingSafeEqual(hashTentativa, hashSalvo);
    }
    // Compatibilidade caso exista senha antiga em texto puro no banco
    return str === String(senhaDigitada);
}

const tentativasRedefinicaoSenha = new Map();
function limitarTentativasRedefinicao(req, res, next) {
    const agora = Date.now();
    const chave = `${req.ip || req.socket.remoteAddress}:${req.path}`;
    const limite = 5;
    const janelaMs = 15 * 60 * 1000;
    let tentativa = tentativasRedefinicaoSenha.get(chave);
    if (!tentativa || agora - tentativa.inicio >= janelaMs) {
        tentativa = { inicio: agora, quantidade: 0 };
    }
    if (tentativa.quantidade >= limite) {
        const aguardar = Math.ceil((janelaMs - (agora - tentativa.inicio)) / 1000);
        res.setHeader('Retry-After', aguardar);
        return res.status(429).json({ erro: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' });
    }
    tentativa.quantidade += 1;
    tentativasRedefinicaoSenha.set(chave, tentativa);
    if (tentativasRedefinicaoSenha.size > 2000) {
        for (const [ip, registro] of tentativasRedefinicaoSenha) {
            if (agora - registro.inicio >= janelaMs) tentativasRedefinicaoSenha.delete(ip);
        }
    }
    next();
}

app.post('/api/auth/solicitar-redefinicao-senha', limitarTentativasRedefinicao, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const email = String((req.body || {}).email || '').trim().toLowerCase();
    const mensagemGenerica = 'Se houver uma conta com senha associada a este e-mail, enviaremos um link de redefinição válido por 1 hora. Confira também sua caixa de spam.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ erro: 'Informe um endereço de e-mail válido.' });
    }
    if (!emailRedefinicaoConfigurado()) {
        return res.status(503).json({
            erro: 'A recuperação por e-mail ainda não está configurada neste ambiente. Avise o suporte.'
        });
    }

    try {
        const { rows } = await db.query(
            'SELECT id_usuario, nome FROM USUARIO WHERE email = $1 AND senha IS NOT NULL',
            [email]
        );
        if (rows.length) {
            const usuario = rows[0];
            const token = criarTokenRedefinicao();
            await db.query(
                `INSERT INTO USUARIO_REDEFINICAO_SENHA (id_usuario, token_hash, expira_em)
                 VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '1 hour')
                 ON CONFLICT (id_usuario) DO UPDATE
                 SET token_hash = EXCLUDED.token_hash,
                     expira_em = EXCLUDED.expira_em,
                     criado_em = CURRENT_TIMESTAMP`,
                [usuario.id_usuario, token.hash]
            );

            try {
                await enviarEmailRedefinicao({ para: email, nome: usuario.nome, token: token.token });
            } catch (erroEmail) {
                await db.query(
                    'DELETE FROM USUARIO_REDEFINICAO_SENHA WHERE id_usuario = $1 AND token_hash = $2',
                    [usuario.id_usuario, token.hash]
                );
                console.error('Falha ao enviar e-mail de redefinição:', erroEmail.message);
                return res.json({ mensagem: mensagemGenerica });
            }
        }

        return res.json({ mensagem: mensagemGenerica });
    } catch (erro) {
        console.error('Erro ao solicitar redefinição de senha:', erro.message);
        return res.status(500).json({ erro: 'Não foi possível processar a solicitação. Tente novamente.' });
    }
});

app.post('/api/auth/redefinir-senha', limitarTentativasRedefinicao, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { token, senha } = req.body || {};
    if (!validarFormatoTokenRedefinicao(token)) {
        return res.status(400).json({ erro: 'O link de redefinição é inválido ou expirou. Solicite outro.' });
    }
    if (typeof senha !== 'string' || senha.length < 6 || senha.length > 200) {
        return res.status(400).json({ erro: 'A senha deve conter entre 6 e 200 caracteres.' });
    }

    let client;
    let transacaoIniciada = false;
    try {
        client = await db.connect();
        await client.query('BEGIN');
        transacaoIniciada = true;
        const { rows } = await client.query(
            `SELECT id_usuario
             FROM USUARIO_REDEFINICAO_SENHA
             WHERE token_hash = $1 AND expira_em > CURRENT_TIMESTAMP
             FOR UPDATE`,
            [hashTokenRedefinicao(token)]
        );
        if (!rows.length) {
            await client.query('ROLLBACK');
            transacaoIniciada = false;
            return res.status(400).json({ erro: 'O link de redefinição é inválido ou expirou. Solicite outro.' });
        }

        const senhaHash = hashSenha(senha);
        await client.query('UPDATE USUARIO SET senha = $1 WHERE id_usuario = $2', [senhaHash, rows[0].id_usuario]);
        await client.query('DELETE FROM USUARIO_REDEFINICAO_SENHA WHERE id_usuario = $1', [rows[0].id_usuario]);
        await client.query('COMMIT');
        transacaoIniciada = false;
        return res.json({ mensagem: 'Senha atualizada. Você já pode entrar com sua nova senha.' });
    } catch (erro) {
        if (client && transacaoIniciada) {
            try {
                await client.query('ROLLBACK');
            } catch (erroRollback) {
                console.error('Erro ao desfazer redefinição de senha:', erroRollback.message);
            }
        }
        console.error('Erro ao redefinir senha:', erro.message);
        return res.status(500).json({ erro: 'Não foi possível atualizar a senha. Tente novamente.' });
    } finally {
        if (client) client.release();
    }
});

function validarCpfDocumento(valor) {
    const cpf = String(valor || '').replace(/\D/g, '');
    if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;
    for (let digito = 9; digito < 11; digito++) {
        let soma = 0;
        for (let i = 0; i < digito; i++) soma += Number(cpf[i]) * (digito + 1 - i);
        if (((soma * 10) % 11) % 10 !== Number(cpf[digito])) return false;
    }
    return true;
}

function validarCnpjDocumento(valor) {
    const cnpj = String(valor || '').replace(/\D/g, '');
    if (cnpj.length !== 14 || /^(\d)\1{13}$/.test(cnpj)) return false;
    const calcularDigito = tamanho => {
        const pesos = tamanho === 12
            ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
            : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
        const soma = pesos.reduce((total, peso, i) => total + Number(cnpj[i]) * peso, 0);
        const resto = soma % 11;
        return resto < 2 ? 0 : 11 - resto;
    };
    return calcularDigito(12) === Number(cnpj[12]) && calcularDigito(13) === Number(cnpj[13]);
}

// Rota para Cadastro com E-mail e Senha (Freelancer e Contratante/Empresa)
app.post('/api/auth/registro', async (req, res) => {
    const { nome, email, senha, tipo, perfil } = req.body || {};
    const emailLimpo = String(email || '').trim().toLowerCase();
    const nomeLimpo = String(nome || '').trim();

    if (!nomeLimpo || !emailLimpo || !senha || String(senha).length < 6) {
        return res.status(400).json({ erro: 'Nome, e-mail e senha (mín. 6 caracteres) são obrigatórios.' });
    }

    const tipoBanco = tipo === 'contratante' || tipo === 'CLIENTE' ? 'CLIENTE' : 'FREELANCER';
    const dadosPerfil = (perfil && typeof perfil === 'object' && !Array.isArray(perfil)) ? Object.assign({}, perfil) : {};
    ['id', 'senha', 'email', 'googleId', 'tipo', 'dbId'].forEach(k => delete dadosPerfil[k]);

    const telefoneDigitos = String(dadosPerfil.telefone || '').replace(/\D/g, '').slice(0, 11);
    const cpfDigitos = tipoBanco === 'FREELANCER'
        ? String(dadosPerfil.cpf || '').replace(/\D/g, '')
        : null;
    const cnpjDigitos = tipoBanco === 'CLIENTE'
        ? String(dadosPerfil.cnpj || dadosPerfil.documento || '').replace(/\D/g, '')
        : null;
    if (telefoneDigitos.length < 10 || !String(dadosPerfil.cidade || dadosPerfil.localizacao || '').trim()) {
        return res.status(400).json({ erro: 'Telefone/WhatsApp e cidade/região válidos são obrigatórios.' });
    }
    if (tipoBanco === 'FREELANCER' && !validarCpfDocumento(cpfDigitos)) {
        return res.status(400).json({ erro: 'CPF inválido.' });
    }
    if (tipoBanco === 'CLIENTE' && !validarCnpjDocumento(cnpjDigitos)) {
        return res.status(400).json({ erro: 'CNPJ inválido.' });
    }
    if (tipoBanco === 'CLIENTE') {
        dadosPerfil.cnpj = cnpjDigitos;
        dadosPerfil.razaoSocial = nomeLimpo;
        dadosPerfil.empresa = nomeLimpo;
    }
    const bio = null;
    const linkPortfolio = null;

    try {
        await inicializacaoTabelasExtra;
        const { rows: existentes } = await db.query('SELECT id_usuario FROM USUARIO WHERE email = $1', [emailLimpo]);
        if (existentes.length > 0) {
            return res.status(409).json({ erro: 'Este e-mail já está cadastrado no FreeLink!' });
        }

        const senhaHash = hashSenha(senha);
        const sqlInsert = `
            INSERT INTO USUARIO (nome, email, senha, telefone, cpf, cnpj, tipo_usuario, biografia, link_portfolio, perfil_json)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
            RETURNING id_usuario
        `;
        const params = [
            nomeLimpo,
            emailLimpo,
            senhaHash,
            telefoneDigitos,
            cpfDigitos,
            cnpjDigitos,
            tipoBanco,
            bio,
            linkPortfolio,
            JSON.stringify(dadosPerfil)
        ];

        const resultado = await db.query(sqlInsert, params);
        const idUsuario = resultado.rows[0].id_usuario;

        return res.status(201).json({
            mensagem: 'Cadastro realizado com sucesso!',
            novo_usuario: true,
            token: gerarTokenSessao(idUsuario),
            usuario: {
                id: idUsuario,
                nome: nomeLimpo,
                email: emailLimpo,
                tipo_usuario: tipoBanco,
                foto_perfil: '',
                perfil: dadosPerfil
            }
        });
    } catch (erro) {
        console.error('Erro ao cadastrar usuário:', erro.message);
        if (erro.code === '23505') {
            return res.status(409).json({ erro: 'E-mail, CPF ou CNPJ já cadastrado no sistema.' });
        }
        return res.status(500).json({ erro: 'Erro ao cadastrar usuário no banco de dados.' });
    }
});

// Rota para Login com E-mail e Senha
app.post('/api/auth/login', async (req, res) => {
    const { email, senha } = req.body || {};
    const emailLimpo = String(email || '').trim().toLowerCase();

    if (!emailLimpo || !senha) {
        return res.status(400).json({ erro: 'Informe seu e-mail e senha.' });
    }

    try {
        const { rows: resultados } = await db.query('SELECT * FROM USUARIO WHERE email = $1', [emailLimpo]);
        if (!resultados.length) {
            return res.status(401).json({ erro: 'E-mail ou senha incorretos.' });
        }

        const u = resultados[0];
        if (!u.senha) {
            return res.status(401).json({ erro: 'Esta conta foi criada com o Google. Use o botão "Continuar com Google" para entrar.' });
        }
        if (!verificarSenha(senha, u.senha)) {
            return res.status(401).json({ erro: 'E-mail ou senha incorretos.' });
        }

        return res.json({
            mensagem: 'Login realizado com sucesso!',
            token: gerarTokenSessao(u.id_usuario),
            usuario: {
                id: u.id_usuario,
                nome: u.nome,
                email: u.email,
                tipo_usuario: u.tipo_usuario,
                foto_perfil: u.foto_perfil || '',
                perfil: lerPerfil(u.perfil_json)
            }
        });
    } catch (erro) {
        console.error('Erro ao buscar usuário no login:', erro.message);
        return res.status(500).json({ erro: 'Erro no servidor.' });
    }
});

// ====================================================================
// HELPERS DE AVALIAÇÕES, CARTEIRA E CUSTÓDIA (REGRA DOS 7 DIAS)
// ====================================================================
async function buscarAvaliacoesPorUsuario(usuario) {
    if (!usuario) return [];
    const email = String(usuario.email || '').trim().toLowerCase();
    const [avaliacoesResult, projetosResult] = await Promise.all([
        db.query(
            `SELECT * FROM AVALIACAO_PLATAFORMA
             WHERE avaliado_id = $1 OR (LOWER(avaliado_email) = $2 AND $2 <> '')
             ORDER BY criado_em DESC`,
            [usuario.id_usuario, email]
        ),
        db.query('SELECT id, dados_json FROM PLATAFORMA_PROJETO ORDER BY criado_em DESC, id DESC')
    ]);
    const avaliacoesBanco = avaliacoesResult.rows.map(r => ({
        id: r.id_avaliacao,
        autor: r.avaliador_nome,
        projeto: r.projeto_titulo || 'Projeto Concluído',
        projetoId: r.projeto_id,
        papelAvaliador: r.papel_avaliador,
        estrelas: Number(r.estrelas),
        comentario: r.comentario,
        tags: lerPerfil(r.tags_json) instanceof Array ? lerPerfil(r.tags_json) : [],
        data: r.criado_em ? new Date(r.criado_em).toLocaleDateString('pt-BR') : '',
        criadoEm: r.criado_em
    }));
    const avaliacoesLegadas = extractHistoricalProjectReviews(projetosResult.rows, usuario);
    return mesclarAvaliacoes(avaliacoesBanco, avaliacoesLegadas);
}

function mesclarAvaliacoes(avaliacoesBanco, avaliacoesPerfil) {
    const mapa = new Map();
    [...(Array.isArray(avaliacoesBanco) ? avaliacoesBanco : []), ...(Array.isArray(avaliacoesPerfil) ? avaliacoesPerfil : [])]
        .forEach(av => {
            if (!av || typeof av !== 'object') return;
            const chave = av.id || `${av.projetoId || av.projeto}:${av.autor}:${av.comentario}`;
            if (!mapa.has(chave)) mapa.set(chave, av);
        });
    return Array.from(mapa.values());
}

function calcularMediaAvaliacoes(avaliacoes) {
    const validas = (avaliacoes || []).map(a => Number(a && a.estrelas)).filter(n => Number.isFinite(n) && n >= 1 && n <= 5);
    if (!validas.length) return 0;
    return Number((validas.reduce((s, n) => s + n, 0) / validas.length).toFixed(2));
}

async function garantirCarteiraEmpresa(idUsuario, client = db) {
    await client.query(
        'INSERT INTO CARTEIRA_EMPRESA (id_usuario) VALUES ($1) ON CONFLICT (id_usuario) DO NOTHING',
        [idUsuario]
    );
    const { rows } = await client.query('SELECT * FROM CARTEIRA_EMPRESA WHERE id_usuario = $1', [idUsuario]);
    return rows[0];
}

async function obterSnapshotBancarioFreelancer(freelancerId, client = db) {
    if (!freelancerId) return null;
    const { rows } = await client.query('SELECT * FROM DADOS_BANCARIOS WHERE id_usuario = $1', [freelancerId]);
    if (!rows.length) return null;
    const b = rows[0];
    return {
        titular_nome: b.titular_nome,
        titular_documento: b.titular_documento,
        banco: b.banco,
        tipo_conta: b.tipo_conta,
        agencia: b.agencia || '',
        conta: b.conta || '',
        pix_tipo: b.pix_tipo || '',
        pix_chave: b.pix_chave
    };
}

async function postarMensagemSistemaSalaProjeto(projetoId, propostaId, texto, client = db) {
    if (!projetoId || !propostaId || !texto) return;
    const salaId = `chat_${projetoId}_${propostaId}`.slice(0, 120);
    await client.query(
        `INSERT INTO CHAT_MENSAGEM (id_sala, remetente_id, remetente_email, remetente_nome, conteudo)
         VALUES ($1, 'sistema', '', 'FreeLink', $2)`,
        [salaId, String(texto)]
    );
}

async function liberarCustodiaProjeto({ projetoId, tipoLiberacao, usuarioDisparo, client }) {
    const { rows: rowsCust } = await client.query(
        'SELECT * FROM CUSTODIA_PROJETO WHERE projeto_id = $1 FOR UPDATE',
        [String(projetoId)]
    );
    if (!rowsCust.length) throw new Error('Custódia do projeto não encontrada.');
    const cust = rowsCust[0];
    if (['LIBERADO', 'ESTORNADO', 'REPASSE_PENDENTE'].includes(cust.status)) {
        return cust;
    }
    if (cust.status === 'REPASSE_FALHOU') {
        throw new Error('O repasse falhou e precisa ser revisado pela moderação antes de uma nova tentativa.');
    }
    if (tipoLiberacao === 'AUTOMATICA_7_DIAS' &&
        (cust.status !== 'ENTREGUE' || cust.disputa_aberta || !cust.prazo_aprovacao_em ||
            new Date(cust.prazo_aprovacao_em).getTime() > Date.now())) {
        throw new Error('A liberação automática exige entrega sem disputa e prazo de 7 dias expirado.');
    }
    if (tipoLiberacao === 'APROVACAO_EMPRESA' && cust.status !== 'ENTREGUE') {
        throw new Error('A empresa só pode liberar o pagamento após a entrega.');
    }
    if (tipoLiberacao === 'MEDIACAO_SUPORTE' &&
        (cust.status !== 'EM_DISPUTA' || !cust.entregue_em)) {
        throw new Error('A mediação só pode liberar pagamento de uma entrega registrada em disputa.');
    }
    if (paymentGateway.obterProvedorAtivo() !== 'asaas') {
        throw new Error('Para liberar pagamentos reais, configure o Asaas como provedor ativo. Nenhum repasse foi solicitado.');
    }

    const valorLiberado = paymentGateway.arredondarMoeda(cust.valor_acordado || cust.valor_orcamento_retido || 0);
    const snapshotBancario = await obterSnapshotBancarioFreelancer(cust.freelancer_id, client);
    const tiposPixValidos = ['CPF', 'CNPJ', 'EMAIL', 'E-MAIL', 'TELEFONE', 'PHONE', 'EVP', 'CHAVE ALEATORIA'];
    if (!snapshotBancario ||
        !snapshotBancario.pix_chave ||
        !tiposPixValidos.includes(String(snapshotBancario.pix_tipo || '').trim().toUpperCase())) {
        throw new Error('O freelancer precisa cadastrar uma chave Pix válida antes da liberação do pagamento.');
    }

    const referenciaRepasse = `freelink-projeto-${String(projetoId)}`;
    await client.query(
        `INSERT INTO REPASSE_FREELANCER
         (projeto_id, freelancer_id, valor, status, referencia_externa, dados_bancarios_snapshot)
         VALUES ($1, $2, $3, 'PENDENTE', $4, $5)
         ON CONFLICT (projeto_id) DO NOTHING`,
        [
            String(projetoId),
            cust.freelancer_id,
            valorLiberado,
            referenciaRepasse,
            JSON.stringify(snapshotBancario)
        ]
    );

    const { rows: rowsUpd } = await client.query(
        `UPDATE CUSTODIA_PROJETO
         SET status = 'REPASSE_PENDENTE',
             disputa_aberta = FALSE,
             tipo_liberacao = $2,
             dados_bancarios_snapshot = $3,
             atualizado_em = CURRENT_TIMESTAMP
         WHERE projeto_id = $1
         RETURNING *`,
        [String(projetoId), tipoLiberacao, snapshotBancario ? JSON.stringify(snapshotBancario) : null]
    );

    const { rows: rowsProj } = await client.query('SELECT dados_json FROM PLATAFORMA_PROJETO WHERE id = $1 FOR UPDATE', [String(projetoId)]);
    if (rowsProj.length) {
        const proj = lerPerfil(rowsProj[0].dados_json);
        proj.entregaStatus = 'APROVADA';
        proj.pagamentoStatus = 'REPASSE_PENDENTE';
        proj.repasseStatus = 'PENDENTE';
        proj.tipoLiberacao = tipoLiberacao;
        await client.query(
            'UPDATE PLATAFORMA_PROJETO SET dados_json = $1, atualizado_em = CURRENT_TIMESTAMP WHERE id = $2',
            [JSON.stringify(proj), String(projetoId)]
        );
    }

    const msgChat = tipoLiberacao === 'AUTOMATICA_7_DIAS'
        ? `⏱️ Prazo de 7 dias encerrado sem disputa. O FreeLink solicitou ao Asaas o repasse de R$ ${valorLiberado.toFixed(2).replace('.', ',')}; o projeto será concluído após a confirmação bancária.`
        : `✅ Entrega aprovada! O FreeLink solicitou ao Asaas o repasse de R$ ${valorLiberado.toFixed(2).replace('.', ',')}; o projeto será concluído após a confirmação bancária.`;
    await postarMensagemSistemaSalaProjeto(projetoId, cust.proposta_id, msgChat, client);

    return rowsUpd[0];
}

async function concluirRepasseFreelancer(client, cust, repasse, comprovanteUrl) {
    if (cust.status === 'LIBERADO') return cust;
    if (!['REPASSE_PENDENTE', 'REPASSE_FALHOU'].includes(cust.status)) {
        throw new Error('A custódia não está aguardando confirmação de repasse.');
    }

    const valorLiberado = paymentGateway.arredondarMoeda(repasse.valor);
    await garantirCarteiraEmpresa(cust.empresa_id, client);
    await client.query(
        `UPDATE CARTEIRA_EMPRESA
         SET saldo_retido = GREATEST(0, saldo_retido - $1),
             atualizado_em = CURRENT_TIMESTAMP
         WHERE id_usuario = $2`,
        [valorLiberado, cust.empresa_id]
    );

    const tipoTransacao = cust.tipo_liberacao === 'AUTOMATICA_7_DIAS'
        ? 'LIBERACAO_AUTOMATICA_7_DIAS'
        : 'LIBERACAO_FREELANCER';
    await client.query(
        `INSERT INTO CARTEIRA_TRANSACAO
         (id_usuario, projeto_id, tipo, meio_pagamento, valor_base, taxa_plataforma, valor_total, status, referencia_externa, detalhes_json)
         VALUES ($1, $2, $3, 'ASAAS_PIX', $4, 0, $4, 'CONCLUIDA', $5, $6)`,
        [
            cust.empresa_id,
            String(cust.projeto_id),
            tipoTransacao,
            valorLiberado,
            repasse.referencia_externa,
            JSON.stringify({
                freelancerId: cust.freelancer_id,
                tipoLiberacao: cust.tipo_liberacao,
                dadosBancarios: lerPerfil(repasse.dados_bancarios_snapshot),
                provedor: 'asaas',
                idTransferencia: repasse.asaas_transfer_id,
                comprovanteUrl: comprovanteUrl || null
            })
        ]
    );

    const { rows: rowsCustAtualizada } = await client.query(
        `UPDATE CUSTODIA_PROJETO
         SET status = 'LIBERADO',
             liberado_em = CURRENT_TIMESTAMP,
             atualizado_em = CURRENT_TIMESTAMP
         WHERE projeto_id = $1
         RETURNING *`,
        [String(cust.projeto_id)]
    );
    await client.query(
        `UPDATE REPASSE_FREELANCER
         SET status = 'CONCLUIDO',
             comprovante_url = $2,
             atualizado_em = CURRENT_TIMESTAMP
         WHERE projeto_id = $1`,
        [String(cust.projeto_id), comprovanteUrl || null]
    );
    if (cust.disputa_chamado_id) {
        await client.query(
            `UPDATE SUPORTE_CHAMADO
             SET status = 'RESOLVIDO',
                 resolucao = 'Repasse Pix confirmado pelo Asaas.',
                 atualizado_em = CURRENT_TIMESTAMP
             WHERE id_chamado = $1`,
            [cust.disputa_chamado_id]
        );
        await client.query(
            `INSERT INTO SUPORTE_MENSAGEM
             (id_chamado, remetente_nome, remetente_papel, mensagem)
             VALUES ($1, 'Suporte FreeLink', 'SUPORTE_FREELINK', 'O Asaas confirmou o repasse Pix. A mediação foi concluída.')`,
            [cust.disputa_chamado_id]
        );
    }

    const { rows: rowsProj } = await client.query(
        'SELECT dados_json FROM PLATAFORMA_PROJETO WHERE id = $1 FOR UPDATE',
        [String(cust.projeto_id)]
    );
    if (rowsProj.length) {
        const projeto = lerPerfil(rowsProj[0].dados_json);
        projeto.statusContratacao = 'concluido';
        projeto.entregaStatus = 'LIBERADO';
        projeto.pagamentoStatus = 'LIBERADO';
        projeto.repasseStatus = 'CONCLUIDO';
        projeto.liberadoEm = new Date().toISOString();
        projeto.liberadoAutomaticamente = cust.tipo_liberacao === 'AUTOMATICA_7_DIAS';
        projeto.comprovanteRepasse = comprovanteUrl || null;
        await client.query(
            'UPDATE PLATAFORMA_PROJETO SET dados_json = $1, atualizado_em = CURRENT_TIMESTAMP WHERE id = $2',
            [JSON.stringify(projeto), String(cust.projeto_id)]
        );
    }

    await postarMensagemSistemaSalaProjeto(
        cust.projeto_id,
        cust.proposta_id,
        `✅ O Asaas confirmou o repasse Pix de R$ ${valorLiberado.toFixed(2).replace('.', ',')}. O projeto foi concluído.`,
        client
    );
    return rowsCustAtualizada[0];
}

let liberacaoEmAndamento = false;
async function processarLiberacoesAutomaticas() {
    if (liberacaoEmAndamento) return;
    liberacaoEmAndamento = true;
    try {
        await inicializacaoTabelasExtra;
        const { rows } = await db.query(
            `SELECT projeto_id FROM CUSTODIA_PROJETO
             WHERE status = 'ENTREGUE'
               AND disputa_aberta = FALSE
               AND prazo_aprovacao_em IS NOT NULL
               AND prazo_aprovacao_em <= CURRENT_TIMESTAMP`
        );
        for (const r of rows) {
            const client = await db.connect();
            try {
                await client.query('BEGIN');
                await liberarCustodiaProjeto({
                    projetoId: r.projeto_id,
                    tipoLiberacao: 'AUTOMATICA_7_DIAS',
                    client
                });
                await client.query('COMMIT');
            } catch (errLib) {
                await client.query('ROLLBACK').catch(() => {});
                console.error('Erro na liberação automática 7 dias:', errLib.message);
            } finally {
                client.release();
            }
        }
    } catch (err) {
        console.error('Erro ao verificar liberações automáticas de 7 dias:', err.message);
    } finally {
        liberacaoEmAndamento = false;
    }
}

async function atualizarResultadoRepasse({ projetoId, status, idGateway, referenciaExterna, valor, comprovanteUrl, motivoFalha }) {
    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        await client.query('BEGIN');
        const { rows: rowsRepasse } = await client.query(
            'SELECT * FROM REPASSE_FREELANCER WHERE projeto_id = $1 FOR UPDATE',
            [String(projetoId)]
        );
        if (!rowsRepasse.length) {
            await client.query('ROLLBACK');
            return false;
        }
        const repasse = rowsRepasse[0];
        if (referenciaExterna && String(referenciaExterna) !== String(repasse.referencia_externa)) {
            await client.query('ROLLBACK');
            return false;
        }
        if (idGateway && repasse.asaas_transfer_id && String(idGateway) !== String(repasse.asaas_transfer_id)) {
            await client.query('ROLLBACK');
            return false;
        }
        if (valor != null && paymentGateway.arredondarMoeda(valor) !== paymentGateway.arredondarMoeda(repasse.valor)) {
            await client.query('ROLLBACK');
            return false;
        }
        if (repasse.status === 'CONCLUIDO') {
            await client.query('COMMIT');
            return true;
        }

        const transferId = idGateway || repasse.asaas_transfer_id;
        await client.query(
            `UPDATE REPASSE_FREELANCER
             SET status = $2,
                 asaas_transfer_id = COALESCE($3, asaas_transfer_id),
                 motivo_falha = $4,
                 comprovante_url = COALESCE($5, comprovante_url),
                 atualizado_em = CURRENT_TIMESTAMP
             WHERE projeto_id = $1`,
            [String(projetoId), status, transferId, motivoFalha || null, comprovanteUrl || null]
        );

        const { rows: rowsCust } = await client.query(
            'SELECT * FROM CUSTODIA_PROJETO WHERE projeto_id = $1 FOR UPDATE',
            [String(projetoId)]
        );
        if (!rowsCust.length) {
            await client.query('ROLLBACK');
            return false;
        }
        const cust = rowsCust[0];
        if (status === 'CONCLUIDO' && ['REPASSE_PENDENTE', 'REPASSE_FALHOU'].includes(cust.status)) {
            await concluirRepasseFreelancer(
                client,
                cust,
                { ...repasse, asaas_transfer_id: transferId, referencia_externa: repasse.referencia_externa },
                comprovanteUrl
            );
        } else if (status === 'FALHOU' && cust.status === 'REPASSE_PENDENTE') {
            await client.query(
                `UPDATE CUSTODIA_PROJETO SET status = 'REPASSE_FALHOU', atualizado_em = CURRENT_TIMESTAMP
                 WHERE projeto_id = $1`,
                [String(projetoId)]
            );
            const { rows: rowsProj } = await client.query(
                'SELECT dados_json FROM PLATAFORMA_PROJETO WHERE id = $1 FOR UPDATE',
                [String(projetoId)]
            );
            if (rowsProj.length) {
                const projeto = lerPerfil(rowsProj[0].dados_json);
                projeto.pagamentoStatus = 'REPASSE_FALHOU';
                projeto.repasseStatus = 'FALHOU';
                await client.query(
                    'UPDATE PLATAFORMA_PROJETO SET dados_json = $1, atualizado_em = CURRENT_TIMESTAMP WHERE id = $2',
                    [JSON.stringify(projeto), String(projetoId)]
                );
            }
            if (cust.disputa_chamado_id) {
                await client.query(
                    `UPDATE SUPORTE_CHAMADO
                     SET status = 'EM_ANALISE', atualizado_em = CURRENT_TIMESTAMP
                     WHERE id_chamado = $1`,
                    [cust.disputa_chamado_id]
                );
                await client.query(
                    `INSERT INTO SUPORTE_MENSAGEM
                     (id_chamado, remetente_nome, remetente_papel, mensagem)
                     VALUES ($1, 'Suporte FreeLink', 'SUPORTE_FREELINK', $2)`,
                    [cust.disputa_chamado_id, `O Asaas não confirmou o repasse. A mediação permanece em análise. ${motivoFalha || 'A equipe verificará a operação antes de qualquer nova tentativa.'}`]
                );
            }
        } else if (status === 'PROCESSANDO' && cust.status === 'REPASSE_FALHOU') {
            await client.query(
                `UPDATE CUSTODIA_PROJETO SET status = 'REPASSE_PENDENTE', atualizado_em = CURRENT_TIMESTAMP
                 WHERE projeto_id = $1`,
                [String(projetoId)]
            );
            const { rows: rowsProj } = await client.query(
                'SELECT dados_json FROM PLATAFORMA_PROJETO WHERE id = $1 FOR UPDATE',
                [String(projetoId)]
            );
            if (rowsProj.length) {
                const projeto = lerPerfil(rowsProj[0].dados_json);
                projeto.pagamentoStatus = 'REPASSE_PENDENTE';
                projeto.repasseStatus = 'PROCESSANDO';
                await client.query(
                    'UPDATE PLATAFORMA_PROJETO SET dados_json = $1, atualizado_em = CURRENT_TIMESTAMP WHERE id = $2',
                    [JSON.stringify(projeto), String(projetoId)]
                );
            }
        }
        await client.query('COMMIT');
        return true;
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        throw erro;
    } finally {
        client.release();
    }
}

let repassesEmAndamento = false;
async function processarRepassesPendentes() {
    if (repassesEmAndamento || paymentGateway.obterProvedorAtivo() !== 'asaas') return;
    repassesEmAndamento = true;
    let repasses = [];
    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        await client.query('BEGIN');
        await client.query(
            `UPDATE REPASSE_FREELANCER
             SET status = 'RECONCILIAR',
                 motivo_falha = 'A solicitação anterior ficou sem resposta; verifique no Asaas antes de reenviar.',
                 atualizado_em = CURRENT_TIMESTAMP
             WHERE status = 'ENVIANDO'
               AND tentativa_em < CURRENT_TIMESTAMP - INTERVAL '10 minutes'`
        );
        const { rows } = await client.query(
            `SELECT * FROM REPASSE_FREELANCER
             WHERE status = 'PENDENTE'
             ORDER BY criado_em
             LIMIT 10
             FOR UPDATE SKIP LOCKED`
        );
        repasses = rows;
        for (const repasse of repasses) {
            await client.query(
                `UPDATE REPASSE_FREELANCER
                 SET status = 'ENVIANDO', tentativa_em = CURRENT_TIMESTAMP, atualizado_em = CURRENT_TIMESTAMP
                 WHERE projeto_id = $1`,
                [repasse.projeto_id]
            );
        }
        await client.query('COMMIT');
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Erro ao preparar repasses Asaas:', erro.message);
        repasses = [];
    } finally {
        client.release();
    }

    try {
        for (const repasse of repasses) {
            const dadosBancarios = lerPerfil(repasse.dados_bancarios_snapshot);
            const resultado = await paymentGateway.iniciarRepasseAsaas({
                valor: repasse.valor,
                dadosBancarios,
                referenciaExterna: repasse.referencia_externa
            });
            if (resultado.ok) {
                await atualizarResultadoRepasse({
                    projetoId: repasse.projeto_id,
                    status: resultado.status,
                    idGateway: resultado.idGateway,
                    referenciaExterna: repasse.referencia_externa,
                    valor: repasse.valor,
                    comprovanteUrl: resultado.comprovanteUrl,
                    motivoFalha: resultado.motivoFalha
                });
            } else {
                await atualizarResultadoRepasse({
                    projetoId: repasse.projeto_id,
                    status: resultado.definitivo ? 'FALHOU' : 'RECONCILIAR',
                    referenciaExterna: repasse.referencia_externa,
                    valor: repasse.valor,
                    motivoFalha: resultado.erro
                });
            }
        }
    } catch (erro) {
        console.error('Erro ao processar repasse Asaas:', erro.message);
    } finally {
        repassesEmAndamento = false;
    }
}

function formatarCustodiaParaFront(c) {
    if (!c) return null;
    return {
        projetoId: c.projeto_id,
        empresaId: c.empresa_id,
        freelancerId: c.freelancer_id,
        propostaId: c.proposta_id,
        valorOrcamentoRetido: Number(c.valor_orcamento_retido || 0),
        valorAcordado: Number(c.valor_acordado || 0),
        status: c.status,
        repasseStatus: c.repasse_status || null,
        repasseMotivoFalha: c.repasse_motivo_falha || null,
        notaEntrega: c.nota_entrega || '',
        linkEntrega: c.link_entrega || '',
        entregueEm: c.entregue_em || null,
        prazoAprovacaoEm: c.prazo_aprovacao_em || null,
        disputaAberta: Boolean(c.disputa_aberta),
        disputaChamadoId: c.disputa_chamado_id || null,
        liberadoEm: c.liberado_em || null,
        tipoLiberacao: c.tipo_liberacao || null,
        dadosBancariosSnapshot: c.dados_bancarios_snapshot ? lerPerfil(c.dados_bancarios_snapshot) : null
    };
}

async function listarPortfolioUsuario(usuarioId) {
    const { rows } = await db.query(
        `SELECT id_portfolio, projeto_id, titulo, descricao, modalidade, link, observacao, criado_em
         FROM PORTFOLIO_ITEM
         WHERE usuario_id = $1
         ORDER BY criado_em DESC, id_portfolio DESC`,
        [usuarioId]
    );
    return rows;
}

// Perfil do usuário logado (salvo no PostgreSQL, coluna USUARIO.perfil_json)
app.get('/api/perfil', autenticar, async (req, res) => {
    try {
        await inicializacaoTabelasExtra;
        const { rows: r } = await db.query(
            'SELECT id_usuario, nome, email, tipo_usuario, avaliacao_media, foto_perfil, biografia, link_portfolio, perfil_json FROM USUARIO WHERE id_usuario = $1',
            [req.idUsuario]
        );
        if (!r.length) return res.status(404).json({ erro: 'Usuário não encontrado' });
        const u = r[0];
        const perfil = lerPerfil(u.perfil_json);
        perfil.portfolioItens = await listarPortfolioUsuario(u.id_usuario);
        if (!perfil.nome && u.nome) perfil.nome = u.nome;
        if (!perfil.bio && u.biografia) perfil.bio = u.biografia;
        if (!perfil.portfolioLink && u.link_portfolio) perfil.portfolioLink = u.link_portfolio;
        if (perfil.foto === undefined && u.foto_perfil) perfil.foto = u.foto_perfil;
        perfil.tipo = u.tipo_usuario === 'CLIENTE' ? 'contratante' : 'freelancer';
        const avaliacoesBanco = await buscarAvaliacoesPorUsuario(u);
        perfil.avaliacoes = mesclarAvaliacoes(avaliacoesBanco, perfil.avaliacoes);
        perfil.avaliacaoMedia = calcularMediaAvaliacoes(perfil.avaliacoes);
        res.json({
            perfil,
            usuario: {
                id: u.id_usuario,
                nome: perfil.nome || u.nome,
                email: u.email,
                tipo_usuario: u.tipo_usuario,
                foto_perfil: u.foto_perfil || ''
            }
        });
    } catch (erro) {
        return res.status(500).json({ erro: 'Erro ao buscar perfil' });
    }
});

app.put('/api/perfil', autenticar, async (req, res) => {
    const perfil = req.body && req.body.perfil;
    if (!perfil || typeof perfil !== 'object' || Array.isArray(perfil)) {
        return res.status(400).json({ erro: 'Perfil inválido' });
    }
    // Campos de identidade/segurança/avaliações nunca são sobrescritos arbitrariamente pelo cliente
    ['id', 'senha', 'email', 'googleId', 'dbId', 'tipo', 'tipo_usuario', 'avaliacoes', 'avaliacaoMedia', 'portfolioItens'].forEach(k => delete perfil[k]);

    try {
        await inicializacaoTabelasExtra;
        const atualUser = await carregarUsuarioReq(req.idUsuario);
        if (!atualUser) return res.status(404).json({ erro: 'Usuário não encontrado' });
        const perfilAtual = lerPerfil(atualUser.perfil_json);
        if (Array.isArray(perfilAtual.avaliacoes)) {
            perfil.avaliacoes = perfilAtual.avaliacoes;
        }
        perfil.tipo = atualUser.tipo_usuario === 'CLIENTE' ? 'contratante' : 'freelancer';

        const nomeNovo = String(perfil.nome || '').trim();
        const bioNova = perfil.bio !== undefined ? String(perfil.bio) : null;
        const linkNovo = perfil.portfolioLink || perfil.site || null;
        const fotoCurta = (typeof perfil.foto === 'string' && !perfil.foto.startsWith('data:') && perfil.foto.length <= 255)
            ? perfil.foto
            : null;

        const sql = `
            UPDATE USUARIO
            SET perfil_json = $1,
                nome = COALESCE(NULLIF($2, ''), nome),
                biografia = COALESCE($3, biografia),
                link_portfolio = COALESCE($4, link_portfolio),
                foto_perfil = COALESCE($5, foto_perfil)
            WHERE id_usuario = $6
        `;
        const params = [
            JSON.stringify(perfil),
            nomeNovo,
            bioNova,
            linkNovo ? String(linkNovo).slice(0, 255) : null,
            fotoCurta,
            req.idUsuario
        ];

        const r = await db.query(sql, params);
        if (!r.rowCount) return res.status(404).json({ erro: 'Usuário não encontrado' });
        res.json({ mensagem: 'Perfil salvo', perfil });
    } catch (erro) {
        console.error('Erro ao salvar perfil:', erro.message);
        return res.status(500).json({ erro: 'Erro ao salvar perfil' });
    }
});

// ====================================================================
// USUÁRIOS PÚBLICOS (para abrir perfil em qualquer PC e listar contatos no chat)
// ====================================================================
function formatarUsuarioPublico(u, avaliacoesExtra = [], statsEmpresa = null) {
    const p = lerPerfil(u.perfil_json);
    const copia = Object.assign({}, p);
    const cnpjRaw = copia.cnpj || copia.documento || '';
    // Não expor CNPJ completo publicamente; exibe versão mascarada e flag de verificado
    delete copia.cnpj;
    delete copia.documento;
    delete copia.dadosBancarios;

    const avaliacoes = mesclarAvaliacoes(avaliacoesExtra, copia.avaliacoes);
    const media = calcularMediaAvaliacoes(avaliacoes);

    return Object.assign({}, copia, {
        id: 'db_' + u.id_usuario,
        dbId: u.id_usuario,
        nome: copia.nome || u.nome,
        email: u.email,
        tipo: u.tipo_usuario === 'CLIENTE' ? 'contratante' : 'freelancer',
        foto: copia.foto !== undefined ? copia.foto : (u.foto_perfil || ''),
        bio: copia.bio !== undefined ? copia.bio : (u.biografia || ''),
        portfolioLink: copia.portfolioLink || u.link_portfolio || '',
        cnpjMascarado: cnpjRaw ? mascararCnpj(cnpjRaw) : '',
        cnpjVerificado: Boolean(cnpjRaw),
        avaliacoes,
        avaliacaoMedia: media,
        projetosStats: statsEmpresa || undefined
    });
}

async function calcularStatsEmpresa(u) {
    if (!u || u.tipo_usuario !== 'CLIENTE') return null;
    const { rows } = await db.query('SELECT dados_json, criador_id FROM PLATAFORMA_PROJETO');
    const emailU = String(u.email || '').trim().toLowerCase();
    let publicados = 0;
    let concluidos = 0;
    let emAndamento = 0;
    const historico = [];

    for (const r of rows) {
        const p = lerPerfil(r.dados_json);
        if (!p || !p.id) continue;
        const mesmoId = normalizarIdNum(r.criador_id) === Number(u.id_usuario) || normalizarIdNum(p.criadorId) === Number(u.id_usuario);
        const mesmoEmail = p.criadorEmail && String(p.criadorEmail).trim().toLowerCase() === emailU;
        if (!mesmoId && !mesmoEmail) continue;
        publicados += 1;
        const st = String(p.statusContratacao || 'aberto').toLowerCase();
        if (st === 'concluido') concluidos += 1;
        else if (st === 'em_andamento') emAndamento += 1;
        historico.push({
            id: p.id,
            titulo: p.titulo,
            categoria: p.categoria,
            orcamento: p.orcamento,
            statusContratacao: st,
            dataPublicacao: p.dataPublicacao || ''
        });
    }
    return { publicados, concluidos, emAndamento, historico: historico.slice(0, 8) };
}

app.get('/api/usuarios', async (req, res) => {
    try {
        await inicializacaoTabelasExtra;
        const [usersRes, avalRes, projetosRes] = await Promise.all([
            db.query('SELECT id_usuario, nome, email, tipo_usuario, foto_perfil, biografia, link_portfolio, perfil_json FROM USUARIO ORDER BY id_usuario DESC'),
            db.query('SELECT * FROM AVALIACAO_PLATAFORMA ORDER BY criado_em DESC'),
            db.query('SELECT id, dados_json FROM PLATAFORMA_PROJETO ORDER BY criado_em DESC, id DESC')
        ]);
        const avaliacoesPorId = new Map();
        const avaliacoesPorEmail = new Map();
        for (const a of avalRes.rows) {
            const fmt = {
                id: a.id_avaliacao,
                autor: a.avaliador_nome,
                projeto: a.projeto_titulo || 'Projeto Concluído',
                projetoId: a.projeto_id,
                papelAvaliador: a.papel_avaliador,
                estrelas: Number(a.estrelas),
                comentario: a.comentario,
                tags: lerPerfil(a.tags_json) instanceof Array ? lerPerfil(a.tags_json) : [],
                data: a.criado_em ? new Date(a.criado_em).toLocaleDateString('pt-BR') : ''
            };
            if (a.avaliado_id) {
                if (!avaliacoesPorId.has(a.avaliado_id)) avaliacoesPorId.set(a.avaliado_id, []);
                avaliacoesPorId.get(a.avaliado_id).push(fmt);
            }
            if (a.avaliado_email) {
                const em = String(a.avaliado_email).trim().toLowerCase();
                if (!avaliacoesPorEmail.has(em)) avaliacoesPorEmail.set(em, []);
                avaliacoesPorEmail.get(em).push(fmt);
            }
        }
        res.json({
            usuarios: usersRes.rows.map(u => {
                const extra = [
                    ...(avaliacoesPorId.get(u.id_usuario) || []),
                    ...(avaliacoesPorEmail.get(String(u.email || '').trim().toLowerCase()) || []),
                    ...extractHistoricalProjectReviews(projetosRes.rows, u)
                ];
                return formatarUsuarioPublico(u, extra);
            })
        });
    } catch (erro) {
        return res.status(500).json({ erro: 'Erro ao listar usuários' });
    }
});

app.get('/api/usuarios/perfil', async (req, res) => {
    const rawId = String(req.query.id || '').trim();
    const email = String(req.query.email || '').trim().toLowerCase();
    const idNum = rawId.replace(/^(db_|google_)/, '');

    let sql = '';
    let param = '';
    if (email) {
        sql = 'SELECT id_usuario, nome, email, tipo_usuario, foto_perfil, biografia, link_portfolio, perfil_json FROM USUARIO WHERE LOWER(email) = $1';
        param = email;
    } else if (/^\d+$/.test(idNum)) {
        sql = 'SELECT id_usuario, nome, email, tipo_usuario, foto_perfil, biografia, link_portfolio, perfil_json FROM USUARIO WHERE id_usuario = $1';
        param = Number(idNum);
    } else {
        return res.status(400).json({ erro: 'Informe id ou email.' });
    }

    try {
        await inicializacaoTabelasExtra;
        const { rows } = await db.query(sql, [param]);
        if (!rows.length) return res.status(404).json({ erro: 'Usuário não encontrado' });
        const userRow = rows[0];
        const [avaliacoesExtra, statsEmpresa] = await Promise.all([
            buscarAvaliacoesPorUsuario(userRow),
            calcularStatsEmpresa(userRow)
        ]);
        const usuario = formatarUsuarioPublico(userRow, avaliacoesExtra, statsEmpresa);
        usuario.portfolioItens = await listarPortfolioUsuario(userRow.id_usuario);
        res.json({ usuario });
    } catch (erro) {
        return res.status(500).json({ erro: 'Erro ao buscar perfil' });
    }
});

// ====================================================================
// PROJETOS, PROPOSTAS, CUSTÓDIA (7 DIAS) E AVALIAÇÕES NO POSTGRESQL
// ====================================================================
function usuarioPodeVerProjetoConcluido(projeto, usuario, custodia) {
    if (!usuario) return false;
    if (ehAdminSuporte(usuario)) return true;
    return usuarioEhDonoProjeto(projeto, usuario) || usuarioEhFreelancerProjeto(projeto, usuario, custodia);
}

app.get('/api/projetos', autenticarOpcional, async (req, res) => {
    try {
        await inicializacaoTabelasExtra;
        const [projRes, custRes, userAtual] = await Promise.all([
            db.query('SELECT dados_json, criador_id FROM PLATAFORMA_PROJETO ORDER BY criado_em DESC, id DESC'),
            db.query('SELECT * FROM CUSTODIA_PROJETO'),
            req.idUsuario ? carregarUsuarioReq(req.idUsuario) : Promise.resolve(null)
        ]);

        const mapaCustodia = new Map(custRes.rows.map(c => [String(c.projeto_id), c]));
        const projetos = [];
        for (const r of projRes.rows) {
            const p = lerPerfil(r.dados_json);
            if (!p || !p.id) continue;
            if (!p.criadorId && r.criador_id) p.criadorId = 'db_' + r.criador_id;
            const custRow = mapaCustodia.get(String(p.id)) || null;
            if (custRow) p.custodia = formatarCustodiaParaFront(custRow);
            const concluido = String(p.statusContratacao || '').toLowerCase() === 'concluido';
            if (concluido && !usuarioPodeVerProjetoConcluido(p, userAtual, custRow)) {
                continue;
            }
            projetos.push(p);
        }
        res.json({ projetos });
    } catch (erro) {
        return res.status(500).json({ erro: 'Erro ao buscar projetos' });
    }
});

app.get('/api/projetos/:id', autenticarOpcional, async (req, res) => {
    try {
        await inicializacaoTabelasExtra;
        const idProjeto = String(req.params.id);
        const [{ rows }, { rows: rowsCust }, userAtual] = await Promise.all([
            db.query('SELECT dados_json, criador_id FROM PLATAFORMA_PROJETO WHERE id = $1', [idProjeto]),
            db.query('SELECT * FROM CUSTODIA_PROJETO WHERE projeto_id = $1', [idProjeto]),
            req.idUsuario ? carregarUsuarioReq(req.idUsuario) : Promise.resolve(null)
        ]);
        if (!rows.length) return res.status(404).json({ erro: 'Projeto não encontrado' });
        const p = lerPerfil(rows[0].dados_json);
        if (!p.criadorId && rows[0].criador_id) p.criadorId = 'db_' + rows[0].criador_id;
        const custRow = rowsCust[0] || null;
        if (custRow) p.custodia = formatarCustodiaParaFront(custRow);
        const concluido = String(p.statusContratacao || '').toLowerCase() === 'concluido';
        if (concluido && !usuarioPodeVerProjetoConcluido(p, userAtual, custRow)) {
            return res.status(403).json({ erro: 'Este projeto já foi concluído e não está mais disponível publicamente.' });
        }
        return res.json({ projeto: p });
    } catch (erro) {
        return res.status(500).json({ erro: 'Erro ao buscar projeto' });
    }
});

app.get('/api/gestao/projetos', autenticar, async (req, res) => {
    const visao = String(req.query.visao || '');
    if (!['publicados', 'candidaturas', 'historico'].includes(visao)) {
        return res.status(400).json({ erro: 'Informe uma visão válida dos projetos.' });
    }

    try {
        await inicializacaoTabelasExtra;
        const usuario = await carregarUsuarioReq(req.idUsuario);
        if (!usuario) return res.status(401).json({ erro: 'Usuário inválido.' });

        if (visao === 'historico') {
            const { rows } = await db.query(
                `SELECT h.projeto_id, h.papel, h.oculto_em, p.dados_json,
                        a.status AS acordo_status, a.status_servico
                 FROM PROJETO_LISTA_OCULTA h
                 JOIN PLATAFORMA_PROJETO p ON p.id = h.projeto_id
                 LEFT JOIN ACORDO_PROJETO a ON a.projeto_id = h.projeto_id
                 WHERE h.usuario_id = $1
                 ORDER BY h.oculto_em DESC`,
                [req.idUsuario]
            );
            const historico = rows.map(row => {
                const projeto = lerPerfil(row.dados_json);
                const proposta = (Array.isArray(projeto.listaPropostas) ? projeto.listaPropostas : [])
                    .find(item => proposalBelongsToUser(item, usuario));
                const projetoConcluido = row.status_servico === SERVICE_STATUSES.COMPLETED;
                return {
                    id: row.projeto_id,
                    titulo: String(projeto.titulo || 'Projeto sem título'),
                    papel: row.papel,
                    papelRotulo: row.papel === 'publicado' ? 'Publicado' : 'Candidatura',
                    status: projetoConcluido
                        ? 'concluido'
                        : row.papel === 'candidatura'
                        ? String(proposta && proposta.status || projeto.statusContratacao || 'pendente')
                        : String(projeto.statusContratacao || 'aberto'),
                    statusServico: row.status_servico || null,
                    ocultoEm: row.oculto_em,
                    projeto
                };
            });
            return res.json({ historico });
        }

        const [{ rows: projetosRows }, { rows: ocultos }, { rows: acordos }] = await Promise.all([
            db.query('SELECT id, dados_json, criador_id, criado_em FROM PLATAFORMA_PROJETO ORDER BY criado_em DESC, id DESC'),
            db.query(
                'SELECT projeto_id, papel FROM PROJETO_LISTA_OCULTA WHERE usuario_id = $1',
                [req.idUsuario]
            ),
            db.query('SELECT projeto_id, status_servico FROM ACORDO_PROJETO')
        ]);
        const ocultosSet = new Set(ocultos.map(row => `${row.projeto_id}:${row.papel}`));
        const acordosPorProjeto = new Map(acordos.map(row => [String(row.projeto_id), row.status_servico]));
        const projetos = [];
        for (const row of projetosRows) {
            const projeto = lerPerfil(row.dados_json);
            if (!projeto || !projeto.id) continue;
            if (!projeto.criadorId && row.criador_id) projeto.criadorId = 'db_' + row.criador_id;
            const propostas = Array.isArray(projeto.listaPropostas) ? projeto.listaPropostas : [];
            const eDono = String(row.criador_id || '') === String(req.idUsuario) ||
                usuarioEhDonoProjeto(projeto, usuario);
            const statusServico = acordosPorProjeto.get(String(row.id)) || null;
            const statusProjeto = statusServico === SERVICE_STATUSES.COMPLETED
                ? 'concluido'
                : String(projeto.statusContratacao || 'aberto');
            const propostasUsuario = propostas.filter(item => item && (
                proposalBelongsToUser(item, usuario)
            ));

            if (visao === 'publicados' && eDono && !ocultosSet.has(`${row.id}:publicado`)) {
                projetos.push({
                    ...projeto,
                    papel: 'publicado',
                    status: statusProjeto,
                    statusServico,
                    quantidadePropostas: propostas.length,
                    criadoEm: row.criado_em
                });
            } else if (visao === 'candidaturas' && !eDono && propostasUsuario.length &&
                !ocultosSet.has(`${row.id}:candidatura`)) {
                const proposta = propostasUsuario[propostasUsuario.length - 1];
                projetos.push({
                    ...projeto,
                    papel: 'candidatura',
                    status: statusProjeto.toLowerCase() === 'concluido'
                        ? 'concluido'
                        : String(proposta.status || 'pendente'),
                    statusServico,
                    proposta,
                    chatId: `chat_${row.id}_${proposta.id}`
                });
            }
        }
        return res.json({ projetos });
    } catch (erro) {
        console.error('Erro ao listar projetos do usuário:', erro.message);
        return res.status(500).json({ erro: 'Não foi possível carregar seus projetos.' });
    }
});

app.post('/api/projetos/:id/ocultar', autenticar, async (req, res) => {
    const papel = String(req.body && req.body.papel || '');
    if (!['publicado', 'candidatura'].includes(papel)) {
        return res.status(400).json({ erro: 'Informe se deseja ocultar uma publicação ou candidatura.' });
    }

    try {
        await inicializacaoTabelasExtra;
        const { rows } = await db.query(
            'SELECT dados_json, criador_id FROM PLATAFORMA_PROJETO WHERE id = $1',
            [String(req.params.id)]
        );
        if (!rows.length) return res.status(404).json({ erro: 'Projeto não encontrado.' });

        const usuario = await carregarUsuarioReq(req.idUsuario);
        const projeto = lerPerfil(rows[0].dados_json);
        if (!usuario) return res.status(401).json({ erro: 'Usuário inválido.' });
        if (!projeto.criadorId && rows[0].criador_id) projeto.criadorId = 'db_' + rows[0].criador_id;
        const eDono = String(rows[0].criador_id || '') === String(req.idUsuario) ||
            usuarioEhDonoProjeto(projeto, usuario);
        const propostas = Array.isArray(projeto.listaPropostas) ? projeto.listaPropostas : [];
        const temCandidatura = propostas.some(item => proposalBelongsToUser(item, usuario));
        if ((papel === 'publicado' && !eDono) || (papel === 'candidatura' && (!temCandidatura || eDono))) {
            return res.status(403).json({ erro: 'Você não tem permissão para ocultar este item.' });
        }

        await db.query(
            `INSERT INTO PROJETO_LISTA_OCULTA (usuario_id, projeto_id, papel)
             VALUES ($1, $2, $3)
             ON CONFLICT (usuario_id, projeto_id, papel)
             DO UPDATE SET oculto_em = CURRENT_TIMESTAMP`,
            [req.idUsuario, String(req.params.id), papel]
        );
        return res.json({ mensagem: 'Item movido para o histórico.' });
    } catch (erro) {
        console.error('Erro ao ocultar item da lista:', erro.message);
        return res.status(500).json({ erro: 'Não foi possível mover o item para o histórico.' });
    }
});

app.get('/api/portfolio', autenticarOpcional, async (req, res) => {
    const rawId = String(req.query.usuario_id || '').trim();
    const usuarioId = rawId ? Number(rawId.replace(/^(db_|google_)/i, '')) : req.idUsuario;
    if (!Number.isSafeInteger(usuarioId) || usuarioId < 1) {
        return res.status(rawId ? 400 : 401).json({ erro: rawId ? 'Identificador de perfil inválido.' : 'Não autenticado.' });
    }
    try {
        await inicializacaoTabelasExtra;
        return res.json({ itens: await listarPortfolioUsuario(usuarioId) });
    } catch (erro) {
        console.error('Erro ao listar portfólio:', erro.message);
        return res.status(500).json({ erro: 'Não foi possível carregar o portfólio.' });
    }
});

app.post('/api/portfolio', autenticar, async (req, res) => {
    const projetoId = String(req.body && req.body.projeto_id || '').trim();
    const titulo = String(req.body && req.body.titulo || '').trim();
    const descricao = String(req.body && req.body.descricao || '').trim();
    const modalidade = String(req.body && req.body.modalidade || '').trim().toLowerCase();
    const link = String(req.body && req.body.link || '').trim();
    const observacao = String(req.body && req.body.observacao || '').trim();
    if (!projetoId || !titulo || titulo.length > 200 || !descricao || descricao.length > 10000 ||
        !['digital', 'presencial'].includes(modalidade) || link.length > 500 || observacao.length > 2000) {
        return res.status(400).json({ erro: 'Revise título, descrição, modalidade e limites dos campos do portfólio.' });
    }
    if (link) {
        try {
            const url = new URL(link);
            if (!['http:', 'https:'].includes(url.protocol)) throw new Error('protocolo');
        } catch (erro) {
            return res.status(400).json({ erro: 'Informe um link válido iniciado por http:// ou https://.' });
        }
    }

    try {
        await inicializacaoTabelasExtra;
        const { rows } = await db.query(
            'SELECT id FROM PLATAFORMA_PROJETO WHERE id = $1',
            [projetoId]
        );
        if (!rows.length) return res.status(404).json({ erro: 'Projeto não encontrado.' });
        const usuario = await carregarUsuarioReq(req.idUsuario);
        if (!usuario) return res.status(401).json({ erro: 'Usuário inválido.' });

        const { rows: acordoRows } = await db.query(
            'SELECT status_servico, criador_id, freelancer_id FROM ACORDO_PROJETO WHERE projeto_id = $1',
            [projetoId]
        );
        const acordoConcluido = acordoRows.find(agreement =>
            agreement.status_servico === SERVICE_STATUSES.COMPLETED
        );
        const participanteDoAcordo = acordoConcluido &&
            [Number(acordoConcluido.criador_id), Number(acordoConcluido.freelancer_id)]
                .includes(Number(req.idUsuario));
        if (!acordoConcluido || !participanteDoAcordo) {
            return res.status(403).json({ erro: 'Somente os participantes de um projeto concluído podem adicioná-lo ao portfólio.' });
        }

        const { rows: inseridos } = await db.query(
            `INSERT INTO PORTFOLIO_ITEM (usuario_id, projeto_id, titulo, descricao, modalidade, link, observacao)
             VALUES ($1, $2, $3, $4, $5, NULLIF($6, ''), NULLIF($7, ''))
             ON CONFLICT (usuario_id, projeto_id) DO NOTHING
             RETURNING id_portfolio, projeto_id, titulo, descricao, modalidade, link, observacao, criado_em`,
            [req.idUsuario, projetoId, titulo, descricao, modalidade, link, observacao]
        );
        if (!inseridos.length) return res.status(409).json({ erro: 'Este projeto já está no seu portfólio.' });
        return res.status(201).json({ item: inseridos[0] });
    } catch (erro) {
        console.error('Erro ao adicionar trabalho ao portfólio:', erro.message);
        return res.status(500).json({ erro: 'Não foi possível adicionar o trabalho ao portfólio.' });
    }
});

app.delete('/api/portfolio/:id', autenticar, async (req, res) => {
    const idPortfolio = Number(req.params.id);
    if (!Number.isSafeInteger(idPortfolio) || idPortfolio < 1) {
        return res.status(400).json({ erro: 'Item de portfólio inválido.' });
    }
    try {
        await inicializacaoTabelasExtra;
        const { rowCount } = await db.query(
            'DELETE FROM PORTFOLIO_ITEM WHERE id_portfolio = $1 AND usuario_id = $2',
            [idPortfolio, req.idUsuario]
        );
        if (!rowCount) return res.status(404).json({ erro: 'Item não encontrado no seu portfólio.' });
        return res.json({ mensagem: 'Item removido do portfólio.' });
    } catch (erro) {
        console.error('Erro ao remover item do portfólio:', erro.message);
        return res.status(500).json({ erro: 'Não foi possível remover o item do portfólio.' });
    }
});

app.post('/api/projetos', autenticar, async (req, res) => {
    const projeto = req.body && req.body.projeto;
    if (!projeto || !projeto.id || !projeto.titulo || !projeto.descricao) {
        return res.status(400).json({ erro: 'Dados do projeto inválidos.' });
    }

    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        await client.query('BEGIN');

        const usuario = await carregarUsuarioReq(req.idUsuario, client);
        if (!usuario) {
            await client.query('ROLLBACK');
            return res.status(401).json({ erro: 'Usuário inválido.' });
        }
        const idProjeto = String(projeto.id).slice(0, 80);
        const { rows: existentes } = await client.query(
            'SELECT id, criador_id, dados_json FROM PLATAFORMA_PROJETO WHERE id = $1 FOR UPDATE',
            [idProjeto]
        );

        if (existentes.length > 0) {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'Já existe um projeto com este identificador.' });
        }

        const valorBase = lerValorProposta(projeto.orcamento);
        if (valorBase === null || valorBase <= 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ erro: 'Informe um orçamento válido maior que zero para publicar o projeto.' });
        }

        const perfilUsuario = lerPerfil(usuario.perfil_json);
        const nomeEmpresa = perfilUsuario.empresa || perfilUsuario.nome || usuario.nome;
        const projetoSalvo = {
            id: idProjeto,
            titulo: String(projeto.titulo).trim(),
            categoria: String(projeto.categoria || '').trim(),
            empresa: nomeEmpresa,
            criadorId: 'db_' + usuario.id_usuario,
            criadorEmail: usuario.email,
            statusContratacao: 'aberto',
            freelancerContratado: null,
            localizacao: String(projeto.localizacao || 'Remoto').trim(),
            modalidade: String(projeto.modalidade || 'Remoto').trim(),
            orcamento: valorBase.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
            prazo: String(projeto.prazo || '').trim(),
            habilidades: Array.isArray(projeto.habilidades) ? projeto.habilidades : [],
            propostas: 0,
            listaPropostas: [],
            dataPublicacao: 'Publicado recentemente',
            descricao: String(projeto.descricao).trim()
        };

        await client.query(
            'INSERT INTO PLATAFORMA_PROJETO (id, dados_json, criador_id) VALUES ($1, $2, $3)',
            [idProjeto, JSON.stringify(projetoSalvo), String(usuario.id_usuario)]
        );

        await client.query('COMMIT');
        return res.status(201).json({ mensagem: 'Projeto publicado com sucesso!', projeto: projetoSalvo });
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Erro ao salvar projeto:', erro.message);
        return res.status(500).json({ erro: 'Erro ao salvar projeto' });
    } finally {
        client.release();
    }
});

app.delete('/api/projetos/:id', autenticar, async (req, res) => {
    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        await client.query('BEGIN');
        const idProjeto = String(req.params.id);
        const { rows } = await client.query(
            'SELECT criador_id, dados_json FROM PLATAFORMA_PROJETO WHERE id = $1 FOR UPDATE',
            [idProjeto]
        );
        if (!rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ erro: 'Projeto não encontrado' });
        }
        const usuario = await carregarUsuarioReq(req.idUsuario, client);
        const proj = lerPerfil(rows[0].dados_json);
        if (String(rows[0].criador_id) !== String(req.idUsuario) && !usuarioEhDonoProjeto(proj, usuario)) {
            await client.query('ROLLBACK');
            return res.status(403).json({ erro: 'Você não tem permissão para ocultar este projeto.' });
        }

        await client.query(
            `INSERT INTO PROJETO_LISTA_OCULTA (usuario_id, projeto_id, papel)
             VALUES ($1, $2, 'publicado')
             ON CONFLICT (usuario_id, projeto_id, papel)
             DO UPDATE SET oculto_em = CURRENT_TIMESTAMP`,
            [req.idUsuario, idProjeto]
        );
        await client.query('COMMIT');
        return res.json({ mensagem: 'Projeto movido para o histórico.' });
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        return res.status(500).json({ erro: 'Erro ao excluir projeto' });
    } finally {
        client.release();
    }
});

// Envio de proposta (apenas FREELANCER e somente enquanto nenhuma proposta foi aceita)
app.post('/api/projetos/:id/propostas', autenticar, async (req, res) => {
    const idProjeto = String(req.params.id);
    const { valor, prazo, mensagem } = req.body || {};
    const valorNum = lerValorProposta(valor);
    const prazoTxt = String(prazo || '').trim();
    const msgTxt = String(mensagem || '').trim();

    if (valorNum === null || valorNum <= 0 || !prazoTxt || !msgTxt) {
        return res.status(400).json({ erro: 'Informe valor válido, prazo e mensagem para a proposta.' });
    }
    if (contemTermoExplicito(msgTxt)) {
        return res.status(400).json({ erro: 'A mensagem contém termos impróprios. Revise antes de enviar.' });
    }

    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        await client.query('BEGIN');

        const usuario = await carregarUsuarioReq(req.idUsuario, client);
        if (!usuario) {
            await client.query('ROLLBACK');
            return res.status(401).json({ erro: 'Usuário inválido.' });
        }
        const { rows } = await client.query('SELECT dados_json, criador_id FROM PLATAFORMA_PROJETO WHERE id = $1 FOR UPDATE', [idProjeto]);
        if (!rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ erro: 'Projeto não encontrado.' });
        }

        const projeto = lerPerfil(rows[0].dados_json);
        if (!projeto.criadorId && rows[0].criador_id) projeto.criadorId = 'db_' + rows[0].criador_id;

        if (usuarioEhDonoProjeto(projeto, usuario)) {
            await client.query('ROLLBACK');
            return res.status(403).json({ erro: 'Você não pode enviar proposta para o próprio projeto.' });
        }

        const lista = Array.isArray(projeto.listaPropostas) ? projeto.listaPropostas : [];
        const jaAceitou = Boolean(
            projeto.propostaAceitaId ||
            (projeto.statusContratacao && projeto.statusContratacao !== 'aberto') ||
            lista.some(p => String(p.status || '').toLowerCase() === 'aceita')
        );
        if (jaAceitou) {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'Este projeto já teve uma proposta aceita e não aceita mais novas propostas.' });
        }

        const jaEnviou = lista.some(p =>
            p && String(p.status || 'pendente').toLowerCase() === 'pendente' && (
                normalizarIdNum(p.usuarioId) === Number(usuario.id_usuario) ||
                (p.usuarioEmail && String(p.usuarioEmail).trim().toLowerCase() === String(usuario.email).trim().toLowerCase())
            )
        );
        if (jaEnviou) {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'Você já possui uma proposta em análise para este projeto.' });
        }

        const perfilU = lerPerfil(usuario.perfil_json);
        const agora = new Date();
        const novaProposta = {
            id: `prop_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
            usuarioId: 'db_' + usuario.id_usuario,
            usuarioNome: perfilU.nome || usuario.nome,
            usuarioEmail: usuario.email,
            usuarioFoto: perfilU.foto || usuario.foto_perfil || '',
            valor: valorNum.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
            prazo: prazoTxt,
            mensagem: msgTxt,
            status: 'pendente',
            data: agora.toLocaleDateString('pt-BR'),
            criadaEm: agora.toISOString()
        };

        lista.push(novaProposta);
        projeto.listaPropostas = lista;
        projeto.propostas = lista.length;

        await client.query(
            'UPDATE PLATAFORMA_PROJETO SET dados_json = $1, atualizado_em = CURRENT_TIMESTAMP WHERE id = $2',
            [JSON.stringify(projeto), idProjeto]
        );

        await client.query('COMMIT');
        return res.status(201).json({ mensagem: 'Proposta enviada com sucesso!', proposta: novaProposta, projeto });
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Erro ao enviar proposta:', erro.message);
        return res.status(500).json({ erro: 'Erro ao enviar proposta.' });
    } finally {
        client.release();
    }
});

// Aceitar proposta (empresa dona do projeto) -> bloqueia novas propostas e garante custódia
app.post('/api/projetos/:id/propostas/:propostaId/aceitar', autenticar, async (req, res) => {
    const idProjeto = String(req.params.id);
    const idProposta = String(req.params.propostaId);
    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        await client.query('BEGIN');

        const usuario = await carregarUsuarioReq(req.idUsuario, client);
        if (!usuario) {
            await client.query('ROLLBACK');
            return res.status(401).json({ erro: 'Usuário inválido.' });
        }

        const { rows } = await client.query('SELECT dados_json, criador_id FROM PLATAFORMA_PROJETO WHERE id = $1 FOR UPDATE', [idProjeto]);
        if (!rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ erro: 'Projeto não encontrado.' });
        }
        const projeto = lerPerfil(rows[0].dados_json);
        if (!projeto.criadorId && rows[0].criador_id) projeto.criadorId = 'db_' + rows[0].criador_id;

        if (!usuarioEhDonoProjeto(projeto, usuario)) {
            await client.query('ROLLBACK');
            return res.status(403).json({ erro: 'Você não tem permissão para gerenciar propostas deste projeto.' });
        }

        const lista = Array.isArray(projeto.listaPropostas) ? projeto.listaPropostas : [];
        if (projeto.propostaAceitaId || (projeto.statusContratacao && projeto.statusContratacao !== 'aberto')) {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'Já existe uma proposta aceita para este projeto.' });
        }

        const prop = lista.find(p => String(p.id) === idProposta);
        if (!prop) {
            await client.query('ROLLBACK');
            return res.status(404).json({ erro: 'Proposta não encontrada.' });
        }

        const valorAcordado = lerValorProposta(prop.valor);
        if (valorAcordado === null || valorAcordado <= 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ erro: 'Valor da proposta inválido.' });
        }

        // Resolve ID numérico do freelancer no banco
        let freelancerDbId = normalizarIdNum(prop.usuarioId);
        if (!freelancerDbId && prop.usuarioEmail) {
            const { rows: rowsFree } = await client.query('SELECT id_usuario FROM USUARIO WHERE LOWER(email) = LOWER($1)', [prop.usuarioEmail]);
            if (rowsFree.length) freelancerDbId = rowsFree[0].id_usuario;
        }
        if (!freelancerDbId) {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'Não foi possível identificar a conta do freelancer desta proposta.' });
        }

        lista.forEach(p => {
            if (String(p.id) === idProposta) {
                p.status = 'aceita';
            } else if (String(p.status || 'pendente').toLowerCase() === 'pendente') {
                p.status = 'recusada';
            }
        });

        projeto.listaPropostas = lista;
        projeto.statusContratacao = 'em_andamento';
        projeto.freelancerContratado = prop.usuarioNome;
        projeto.freelancerContratadoId = freelancerDbId ? ('db_' + freelancerDbId) : prop.usuarioId;
        projeto.freelancerContratadoEmail = prop.usuarioEmail || '';
        projeto.propostaAceitaId = prop.id;
        projeto.entregaStatus = 'EM_EXECUCAO';
        projeto.pagamentoStatus = 'DIRETO_ENTRE_AS_PARTES';
        const modalidadeAcordo = String(projeto.modalidade || '').toLowerCase() === 'presencial' ? 'presencial' : 'digital';
        await client.query(
            `INSERT INTO ACORDO_PROJETO
             (projeto_id, criador_id, freelancer_id, escopo, valor_acordado, prazo, modalidade)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (projeto_id) DO UPDATE SET
                 criador_id = EXCLUDED.criador_id,
                 freelancer_id = EXCLUDED.freelancer_id,
                 escopo = EXCLUDED.escopo,
                 valor_acordado = EXCLUDED.valor_acordado,
                 prazo = EXCLUDED.prazo,
                 modalidade = EXCLUDED.modalidade,
                 confirmado_criador_em = NULL,
                 confirmado_freelancer_em = NULL,
                 confirmado_execucao_criador_em = NULL,
                 confirmado_execucao_freelancer_em = NULL,
                 status = 'AGUARDANDO_CONFIRMACOES',
                 atualizado_em = CURRENT_TIMESTAMP`,
            [idProjeto, usuario.id_usuario, freelancerDbId, String(projeto.descricao || '').trim(), valorAcordado, String(prop.prazo || projeto.prazo || '').trim(), modalidadeAcordo]
        );
        await client.query(
            `INSERT INTO ACORDO_ETAPA (projeto_id, usuario_id, etapa, descricao)
             VALUES ($1, $2, 'PROPOSTA_ACEITA', 'Proposta aceita; aguardando confirmação mútua do resumo do acordo.')`,
            [idProjeto, usuario.id_usuario]
        );
        const { rows: acordoCriado } = await client.query('SELECT * FROM ACORDO_PROJETO WHERE projeto_id = $1', [idProjeto]);
        await registrarHistoricoAcordo(client, {
            projetoId: idProjeto,
            usuarioId: usuario.id_usuario,
            evento: 'PROPOSTA_ACEITA',
            descricao: 'Proposta inicial aceita; aguardando confirmação mútua.',
            snapshot: acordoCriado[0]
        });

        await client.query(
            'UPDATE PLATAFORMA_PROJETO SET dados_json = $1, criador_id = COALESCE(criador_id, $2), atualizado_em = CURRENT_TIMESTAMP WHERE id = $3',
            [JSON.stringify(projeto), String(usuario.id_usuario), idProjeto]
        );

        await client.query('COMMIT');
        return res.json({ mensagem: 'Proposta aceita. O pagamento será combinado diretamente entre as partes.', projeto });
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Erro ao aceitar proposta:', erro.message);
        return res.status(500).json({ erro: 'Erro ao aceitar proposta.' });
    } finally {
        client.release();
    }
});

app.get('/api/chats/:chatId/propostas', autenticar, async (req, res) => {
    const chatId = String(req.params.chatId || '');
    try {
        await inicializacaoTabelasExtra;
        if (!(await usuarioParticipaNaSala(chatId, req.idUsuario))) {
            return res.status(403).json({ erro: 'Você não participa desta conversa.' });
        }
        const { rows: salas } = await db.query('SELECT * FROM CHAT_SALA WHERE id_sala = $1', [chatId]);
        if (!salas.length || !salas[0].projeto_id) return res.status(404).json({ erro: 'Conversa de projeto não encontrada.' });
        const { rows: propostas } = await db.query(
            `SELECT p.*, remetente.nome AS remetente_nome, destinatario.nome AS destinatario_nome
             FROM ACORDO_PROPOSTA p
             JOIN USUARIO remetente ON remetente.id_usuario = p.remetente_id
             JOIN USUARIO destinatario ON destinatario.id_usuario = p.destinatario_id
             WHERE p.chat_id = $1 ORDER BY p.id_proposta`,
            [chatId]
        );
        const { rows: historico } = await db.query(
            `SELECT h.*, u.nome AS usuario_nome
             FROM ACORDO_HISTORICO h LEFT JOIN USUARIO u ON u.id_usuario = h.usuario_id
             WHERE h.projeto_id = $1 ORDER BY h.id_historico`,
            [String(salas[0].projeto_id)]
        );
        return res.json({ propostas, historico });
    } catch (erro) {
        console.error('Erro ao carregar propostas do chat:', erro.message);
        return res.status(500).json({ erro: 'Não foi possível carregar as propostas.' });
    }
});

app.post('/api/chats/:chatId/propostas', autenticar, async (req, res) => {
    const chatId = String(req.params.chatId || '');
    const escopo = String((req.body || {}).escopo || '').trim();
    const valor = lerValorProposta((req.body || {}).valor);
    const prazo = String((req.body || {}).prazo || '').trim();
    const modalidade = String((req.body || {}).modalidade || '').toLowerCase();
    if (!escopo || escopo.length > 10000 || valor === null || valor <= 0 ||
        !prazo || prazo.length > 160 || !['digital', 'presencial'].includes(modalidade)) {
        return res.status(400).json({ erro: 'Informe escopo, valor positivo, prazo e modalidade digital ou presencial.' });
    }

    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        await client.query('BEGIN');
        const { rows: salas } = await client.query('SELECT * FROM CHAT_SALA WHERE id_sala = $1 FOR UPDATE', [chatId]);
        if (!salas.length || !salas[0].projeto_id) {
            await client.query('ROLLBACK');
            return res.status(404).json({ erro: 'Conversa de projeto não encontrada.' });
        }
        const sala = salas[0];
        if (!(await usuarioParticipaNaSala(chatId, req.idUsuario))) {
            await client.query('ROLLBACK');
            return res.status(403).json({ erro: 'Você não participa desta conversa.' });
        }
        const emails = [sala.participante1_email, sala.participante2_email].map(email => String(email || '').toLowerCase());
        const { rows: usuarios } = await client.query(
            `SELECT id_usuario, nome, email FROM USUARIO
             WHERE LOWER(email) = LOWER($1) OR LOWER(email) = LOWER($2)`,
            emails
        );
        const porEmail = new Map(usuarios.map(usuario => [String(usuario.email).toLowerCase(), usuario]));
        const participantes = emails.map(email => porEmail.get(email)).filter(Boolean);
        if (participantes.length !== 2 || !participantes.some(usuario => Number(usuario.id_usuario) === Number(req.idUsuario))) {
            await client.query('ROLLBACK');
            return res.status(403).json({ erro: 'Não foi possível validar os dois participantes do projeto.' });
        }
        const { rows: projetos } = await client.query(
            'SELECT criador_id, dados_json FROM PLATAFORMA_PROJETO WHERE id = $1 FOR UPDATE',
            [String(sala.projeto_id)]
        );
        if (!projetos.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ erro: 'Projeto não encontrado.' });
        }
        const projeto = lerPerfil(projetos[0].dados_json);
        const donoId = normalizarIdNum(projetos[0].criador_id || projeto.criadorId);
        const donoEmail = String(projeto.criadorEmail || '').trim().toLowerCase();
        const criador = participantes.find(usuario =>
            (donoId && Number(usuario.id_usuario) === donoId) ||
            (donoEmail && String(usuario.email).toLowerCase() === donoEmail)
        );
        const freelancer = participantes.find(usuario => !criador || Number(usuario.id_usuario) !== Number(criador.id_usuario));
        if (!criador || !freelancer) {
            await client.query('ROLLBACK');
            return res.status(403).json({ erro: 'A conversa não corresponde aos participantes do projeto.' });
        }
        const uid = Number(req.idUsuario);
        const destinatario = participantes.find(usuario => Number(usuario.id_usuario) !== uid);
        const { rows: acordos } = await client.query('SELECT status FROM ACORDO_PROJETO WHERE projeto_id = $1 FOR UPDATE', [String(sala.projeto_id)]);
        if (acordos[0] && acordos[0].status === 'CONCLUIDO') {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'Um acordo concluído não pode receber novas propostas.' });
        }
        const { rows: substituidas } = await client.query(
            `UPDATE ACORDO_PROPOSTA SET status = 'SUBSTITUIDA', atualizado_em = CURRENT_TIMESTAMP
             WHERE chat_id = $1 AND status = 'PENDENTE'
             RETURNING *`,
            [chatId]
        );
        for (const anterior of substituidas) {
            await registrarHistoricoAcordo(client, {
                projetoId: String(sala.projeto_id),
                usuarioId: req.idUsuario,
                propostaId: anterior.id_proposta,
                evento: 'PROPOSTA_SUBSTITUIDA',
                descricao: 'Proposta pendente substituída por uma nova proposta/contraproposta.',
                snapshot: { ...anterior, status: 'SUBSTITUIDA' }
            });
        }
        const { rows: propostas } = await client.query(
            `INSERT INTO ACORDO_PROPOSTA
             (projeto_id, chat_id, remetente_id, destinatario_id, escopo, valor, prazo, modalidade)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
            [String(sala.projeto_id), chatId, uid, destinatario.id_usuario, escopo, valor, prazo, modalidade]
        );
        const proposta = propostas[0];
        await registrarHistoricoAcordo(client, {
            projetoId: String(sala.projeto_id),
            usuarioId: uid,
            propostaId: proposta.id_proposta,
            evento: 'PROPOSTA_ENVIADA',
            descricao: 'Nova proposta enviada no chat.',
            snapshot: { escopo, valor, prazo, modalidade, status: 'PROPOSTA_PENDENTE' }
        });
        await client.query('COMMIT');
        return res.status(201).json({ mensagem: 'Proposta enviada.', proposta });
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Erro ao enviar proposta pelo chat:', erro.message);
        return res.status(500).json({ erro: 'Não foi possível enviar a proposta.' });
    } finally {
        client.release();
    }
});

app.post('/api/chats/:chatId/propostas/:proposalId/aceitar', autenticar, async (req, res) => {
    const chatId = String(req.params.chatId || '');
    const proposalId = Number(req.params.proposalId);
    if (!Number.isSafeInteger(proposalId) || proposalId < 1) return res.status(400).json({ erro: 'Proposta inválida.' });
    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        await client.query('BEGIN');
        const { rows: salas } = await client.query('SELECT * FROM CHAT_SALA WHERE id_sala = $1 FOR UPDATE', [chatId]);
        if (!salas.length || !salas[0].projeto_id || !(await usuarioParticipaNaSala(chatId, req.idUsuario))) {
            await client.query('ROLLBACK');
            return res.status(403).json({ erro: 'Você não participa desta conversa de projeto.' });
        }
        const sala = salas[0];
        const { rows: propostas } = await client.query(
            'SELECT * FROM ACORDO_PROPOSTA WHERE id_proposta = $1 AND chat_id = $2 FOR UPDATE',
            [proposalId, chatId]
        );
        const proposta = propostas[0];
        if (!proposta || Number(proposta.destinatario_id) !== Number(req.idUsuario) || proposta.status !== 'PENDENTE') {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'Esta proposta não está disponível para aceite por você.' });
        }
        const { rows: projetoRows } = await client.query(
            'SELECT criador_id, dados_json FROM PLATAFORMA_PROJETO WHERE id = $1 FOR UPDATE',
            [String(sala.projeto_id)]
        );
        if (!projetoRows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ erro: 'Projeto não encontrado.' });
        }
        const projeto = lerPerfil(projetoRows[0].dados_json);
        const donoId = normalizarIdNum(projetoRows[0].criador_id || projeto.criadorId);
        const donoEmail = String(projeto.criadorEmail || '').trim().toLowerCase();
        const { rows: usuarios } = await client.query(
            `SELECT id_usuario, nome, email FROM USUARIO
             WHERE LOWER(email) = LOWER($1) OR LOWER(email) = LOWER($2)`,
            [String(sala.participante1_email || ''), String(sala.participante2_email || '')]
        );
        const participantes = usuarios.filter(usuario => [sala.participante1_email, sala.participante2_email]
            .some(email => String(email || '').toLowerCase() === String(usuario.email || '').toLowerCase()));
        const criador = participantes.find(usuario =>
            (donoId && Number(usuario.id_usuario) === donoId) ||
            (donoEmail && String(usuario.email).toLowerCase() === donoEmail)
        );
        const freelancer = participantes.find(usuario => !criador || Number(usuario.id_usuario) !== Number(criador.id_usuario));
        if (!criador || !freelancer || participantes.length !== 2) {
            await client.query('ROLLBACK');
            return res.status(403).json({ erro: 'A conversa não corresponde aos participantes do projeto.' });
        }
        const { rows: existing } = await client.query('SELECT * FROM ACORDO_PROJETO WHERE projeto_id = $1 FOR UPDATE', [String(sala.projeto_id)]);
        const current = existing[0];
        if (current && (
            Number(current.criador_id) !== Number(criador.id_usuario) ||
            Number(current.freelancer_id) !== Number(freelancer.id_usuario) ||
            current.status === 'CONCLUIDO'
        )) {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'Este acordo não pode receber novas propostas.' });
        }
        const { rows: substituidas } = await client.query(
            `UPDATE ACORDO_PROPOSTA SET status = 'SUBSTITUIDA', atualizado_em = CURRENT_TIMESTAMP
             WHERE chat_id = $1 AND status = 'PENDENTE' AND id_proposta <> $2
             RETURNING *`,
            [chatId, proposalId]
        );
        for (const anterior of substituidas) {
            await registrarHistoricoAcordo(client, {
                projetoId: String(sala.projeto_id),
                usuarioId: req.idUsuario,
                propostaId: anterior.id_proposta,
                evento: 'PROPOSTA_SUBSTITUIDA',
                descricao: 'Proposta anterior substituída por uma proposta aceita.',
                snapshot: { ...anterior, status: 'SUBSTITUIDA' }
            });
        }
        await client.query(
            "UPDATE ACORDO_PROPOSTA SET status = 'ACEITA', atualizado_em = CURRENT_TIMESTAMP WHERE id_proposta = $1",
            [proposalId]
        );
        if (current) {
            await client.query(
                `UPDATE ACORDO_PROJETO SET escopo = $2, valor_acordado = $3, prazo = $4, modalidade = $5,
                    confirmado_criador_em = NULL, confirmado_freelancer_em = NULL,
                    confirmado_execucao_criador_em = NULL, confirmado_execucao_freelancer_em = NULL,
                    status = 'AGUARDANDO_CONFIRMACOES', atualizado_em = CURRENT_TIMESTAMP
                 WHERE projeto_id = $1`,
                [String(sala.projeto_id), proposta.escopo, proposta.valor, proposta.prazo, proposta.modalidade]
            );
        } else {
            await client.query(
                `INSERT INTO ACORDO_PROJETO
                 (projeto_id, criador_id, freelancer_id, escopo, valor_acordado, prazo, modalidade)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                [String(sala.projeto_id), criador.id_usuario, freelancer.id_usuario, proposta.escopo, proposta.valor, proposta.prazo, proposta.modalidade]
            );
        }
        const { rows: agreementRows } = await client.query('SELECT * FROM ACORDO_PROJETO WHERE projeto_id = $1', [String(sala.projeto_id)]);
        const agreement = agreementRows[0];
        const summary = 'Proposta aceita no chat; ambas as partes precisam confirmar o novo resumo.';
        await client.query(
            `INSERT INTO ACORDO_ETAPA (projeto_id, usuario_id, etapa, descricao)
             VALUES ($1, $2, 'PROPOSTA_ACEITA', $3)`,
            [String(sala.projeto_id), req.idUsuario, summary]
        );
        await registrarHistoricoAcordo(client, {
            projetoId: String(sala.projeto_id),
            usuarioId: req.idUsuario,
            propostaId: proposalId,
            evento: 'PROPOSTA_ACEITA',
            descricao: summary,
            snapshot: agreement
        });
        projeto.statusContratacao = 'em_andamento';
        projeto.freelancerContratado = freelancer.nome;
        projeto.freelancerContratadoId = `db_${freelancer.id_usuario}`;
        projeto.freelancerContratadoEmail = freelancer.email;
        projeto.propostaChatAceitaId = String(proposalId);
        projeto.entregaStatus = 'EM_EXECUCAO';
        projeto.pagamentoStatus = 'DIRETO_ENTRE_AS_PARTES';
        await client.query(
            `UPDATE PLATAFORMA_PROJETO
             SET dados_json = $1, criador_id = COALESCE(criador_id, $2), atualizado_em = CURRENT_TIMESTAMP
             WHERE id = $3`,
            [JSON.stringify(projeto), String(criador.id_usuario), String(sala.projeto_id)]
        );
        await client.query('COMMIT');
        return res.json({ mensagem: 'Proposta aceita. O resumo do acordo precisa de confirmação mútua.', acordo: agreement });
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Erro ao aceitar proposta do chat:', erro.message);
        return res.status(500).json({ erro: 'Não foi possível aceitar a proposta.' });
    } finally {
        client.release();
    }
});

app.get('/api/projetos/:id/acordo', autenticar, async (req, res) => {
    try {
        await inicializacaoTabelasExtra;
        const { rows } = await db.query(
            `SELECT a.*, c.nome AS criador_nome, f.nome AS freelancer_nome
             FROM ACORDO_PROJETO a
             JOIN USUARIO c ON c.id_usuario = a.criador_id
             JOIN USUARIO f ON f.id_usuario = a.freelancer_id
             WHERE a.projeto_id = $1`,
            [String(req.params.id)]
        );
        if (!rows.length) return res.status(404).json({ erro: 'Este projeto ainda não tem um acordo.' });
        const acordo = rows[0];
        if (![acordo.criador_id, acordo.freelancer_id].includes(Number(req.idUsuario))) {
            return res.status(403).json({ erro: 'Você não participa deste acordo.' });
        }
        const { rows: etapas } = await db.query(
            `SELECT e.etapa, e.descricao, e.criado_em, u.nome AS usuario_nome
             FROM ACORDO_ETAPA e LEFT JOIN USUARIO u ON u.id_usuario = e.usuario_id
             WHERE e.projeto_id = $1 ORDER BY e.id_etapa`,
            [String(req.params.id)]
        );
        const { rows: historico } = await db.query(
            `SELECT h.*, u.nome AS usuario_nome
             FROM ACORDO_HISTORICO h LEFT JOIN USUARIO u ON u.id_usuario = h.usuario_id
             WHERE h.projeto_id = $1 ORDER BY h.id_historico`,
            [String(req.params.id)]
        );
        return res.json({ acordo, etapas, historico });
    } catch (erro) {
        console.error('Erro ao carregar acordo:', erro.message);
        return res.status(500).json({ erro: 'Erro ao carregar o acordo.' });
    }
});

app.put('/api/projetos/:id/acordo', autenticar, async (req, res) => {
    const projetoId = String(req.params.id);
    const escopo = String((req.body || {}).escopo || '').trim();
    const valor = lerValorProposta((req.body || {}).valor);
    const prazo = String((req.body || {}).prazo || '').trim();
    const modalidade = String((req.body || {}).modalidade || '').toLowerCase();
    if (!escopo || escopo.length > 10000 || valor === null || valor <= 0 || !prazo || prazo.length > 160 || !['digital', 'presencial'].includes(modalidade)) {
        return res.status(400).json({ erro: 'Informe escopo, valor positivo, prazo e modalidade digital ou presencial.' });
    }

    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        await client.query('BEGIN');
        const { rows } = await client.query('SELECT * FROM ACORDO_PROJETO WHERE projeto_id = $1 FOR UPDATE', [projetoId]);
        if (!rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ erro: 'Este projeto ainda não tem um acordo.' });
        }
        const atual = rows[0];
        if (![Number(atual.criador_id), Number(atual.freelancer_id)].includes(Number(req.idUsuario))) {
            await client.query('ROLLBACK');
            return res.status(403).json({ erro: 'Você não participa deste acordo.' });
        }
        if (atual.status_servico !== SERVICE_STATUSES.NEGOTIATION) {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'O resumo do acordo não pode ser alterado após o início do serviço.' });
        }
        const mudou = atual.escopo !== escopo || Number(atual.valor_acordado) !== valor ||
            atual.prazo !== prazo || atual.modalidade !== modalidade;
        if (mudou) {
            await client.query(
                `UPDATE ACORDO_PROJETO SET escopo = $2, valor_acordado = $3, prazo = $4, modalidade = $5,
                    confirmado_criador_em = NULL, confirmado_freelancer_em = NULL,
                    confirmado_execucao_criador_em = NULL, confirmado_execucao_freelancer_em = NULL,
                    confirmou_servico_criador_em = NULL, confirmou_servico_freelancer_em = NULL,
                    confirmou_quitacao_criador_em = NULL, confirmou_quitacao_freelancer_em = NULL,
                    quitado_concluido_em = NULL, status_servico = $6,
                    status = 'AGUARDANDO_CONFIRMACOES', atualizado_em = CURRENT_TIMESTAMP
                 WHERE projeto_id = $1`,
                [projetoId, escopo, valor, prazo, modalidade, SERVICE_STATUSES.NEGOTIATION]
            );
            await client.query(
                `INSERT INTO ACORDO_ETAPA (projeto_id, usuario_id, etapa, descricao)
                 VALUES ($1, $2, 'ACORDO_ALTERADO', 'Resumo alterado; ambas as partes precisam confirmar novamente.')`,
                [projetoId, req.idUsuario]
            );
            await registrarHistoricoAcordo(client, {
                projetoId,
                usuarioId: req.idUsuario,
                evento: 'ACORDO_ALTERADO',
                descricao: 'Resumo alterado; ambas as partes precisam confirmar novamente.',
                snapshot: { escopo, valor, prazo, modalidade, status: 'AGUARDANDO_CONFIRMACOES' }
            });
        }
        const { rows: atualizado } = await client.query('SELECT * FROM ACORDO_PROJETO WHERE projeto_id = $1', [projetoId]);
        await client.query('COMMIT');
        return res.json({ acordo: atualizado[0], exigeNovaConfirmacao: mudou });
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Erro ao atualizar acordo:', erro.message);
        return res.status(500).json({ erro: 'Erro ao atualizar o acordo.' });
    } finally {
        client.release();
    }
});

app.post('/api/projetos/:id/acordo/confirmar', autenticar, async (req, res) => {
    const projetoId = String(req.params.id);
    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        await client.query('BEGIN');
        const { rows } = await client.query('SELECT * FROM ACORDO_PROJETO WHERE projeto_id = $1 FOR UPDATE', [projetoId]);
        if (!rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ erro: 'Este projeto ainda não tem um acordo.' });
        }
        const atual = rows[0];
        const uid = Number(req.idUsuario);
        if (![Number(atual.criador_id), Number(atual.freelancer_id)].includes(uid)) {
            await client.query('ROLLBACK');
            return res.status(403).json({ erro: 'Você não participa deste acordo.' });
        }
        if (atual.status === 'CONCLUIDO') {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'Este acordo já foi concluído.' });
        }
        const coluna = uid === Number(atual.criador_id) ? 'confirmado_criador_em' : 'confirmado_freelancer_em';
        const confirmacaoContratante = uid === Number(atual.criador_id) ? true : Boolean(atual.confirmado_criador_em);
        const confirmacaoFreelancer = uid === Number(atual.freelancer_id) ? true : Boolean(atual.confirmado_freelancer_em);
        const status = confirmacaoContratante && confirmacaoFreelancer ? 'ATIVO' : 'AGUARDANDO_CONFIRMACOES';
        const { rows: atualizado } = await client.query(
            `UPDATE ACORDO_PROJETO SET ${coluna} = COALESCE(${coluna}, CURRENT_TIMESTAMP),
                status = $2, atualizado_em = CURRENT_TIMESTAMP
             WHERE projeto_id = $1 RETURNING *`,
            [projetoId, status]
        );
        await client.query(
            `INSERT INTO ACORDO_ETAPA (projeto_id, usuario_id, etapa, descricao)
             VALUES ($1, $2, 'ACORDO_CONFIRMADO', $3)`,
            [projetoId, req.idUsuario, status === 'ATIVO' ? 'Confirmação mútua concluída.' : 'Uma das partes confirmou o acordo.']
        );
        await registrarHistoricoAcordo(client, {
            projetoId,
            usuarioId: req.idUsuario,
            evento: 'ACORDO_CONFIRMADO',
            descricao: status === 'ATIVO' ? 'Confirmação mútua concluída.' : 'Uma das partes confirmou o acordo.',
            snapshot: atualizado[0]
        });
        await client.query('COMMIT');
        return res.json({ acordo: atualizado[0] });
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Erro ao confirmar acordo:', erro.message);
        return res.status(500).json({ erro: 'Erro ao confirmar o acordo.' });
    } finally {
        client.release();
    }
});

app.post('/api/projetos/:id/acordo/etapas', autenticar, async (req, res) => {
    const projetoId = String(req.params.id);
    const acao = String((req.body || {}).acao || '');
    const descricao = String((req.body || {}).descricao || '').trim().slice(0, 3000);
    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        await client.query('BEGIN');
        const { rows } = await client.query('SELECT * FROM ACORDO_PROJETO WHERE projeto_id = $1 FOR UPDATE', [projetoId]);
        if (!rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ erro: 'Este projeto ainda não tem um acordo.' });
        }
        const acordo = rows[0];
        const uid = Number(req.idUsuario);
        const ehCriador = uid === Number(acordo.criador_id);
        const ehFreelancer = uid === Number(acordo.freelancer_id);
        if (!ehCriador && !ehFreelancer) {
            await client.query('ROLLBACK');
            return res.status(403).json({ erro: 'Você não participa deste acordo.' });
        }
        if (acordo.status === 'CONCLUIDO') {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'Este acordo já foi concluído.' });
        }
        if (acao === 'iniciar') {
            if (acordo.status !== 'ATIVO') {
                await client.query('ROLLBACK');
                return res.status(409).json({ erro: 'As duas partes precisam confirmar o acordo antes do início.' });
            }
            await client.query(
                `UPDATE ACORDO_PROJETO SET status = 'EM_EXECUCAO', status_servico = $2,
                    atualizado_em = CURRENT_TIMESTAMP WHERE projeto_id = $1`,
                [projetoId, SERVICE_STATUSES.IN_PROGRESS]
            );
        } else if (acao === 'registrar_entrega') {
            if (acordo.modalidade !== 'digital' || !ehFreelancer || acordo.status !== 'EM_EXECUCAO' || !descricao) {
                await client.query('ROLLBACK');
                return res.status(409).json({ erro: 'Somente o freelancer pode registrar uma entrega descrita em um acordo digital em execução.' });
            }
            await client.query(
                `UPDATE ACORDO_PROJETO SET status = 'ENTREGA_REGISTRADA',
                    status_servico = $2, atualizado_em = CURRENT_TIMESTAMP WHERE projeto_id = $1`,
                [projetoId, SERVICE_STATUSES.AWAITING_SETTLEMENT]
            );
        } else if (acao === 'confirmar_entrega') {
            if (acordo.modalidade !== 'digital' || !ehCriador || acordo.status !== 'ENTREGA_REGISTRADA') {
                await client.query('ROLLBACK');
                return res.status(409).json({ erro: 'A entrega digital só pode ser confirmada pelo contratante após o registro do freelancer.' });
            }
            await client.query(
                `UPDATE ACORDO_PROJETO SET
                    confirmou_servico_criador_em = COALESCE(confirmou_servico_criador_em, CURRENT_TIMESTAMP),
                    status_servico = $2, atualizado_em = CURRENT_TIMESTAMP WHERE projeto_id = $1`,
                [projetoId, SERVICE_STATUSES.AWAITING_SETTLEMENT]
            );
        } else if (acao === 'confirmar_execucao') {
            if (acordo.modalidade !== 'presencial' || acordo.status !== 'EM_EXECUCAO') {
                await client.query('ROLLBACK');
                return res.status(409).json({ erro: 'A confirmação no local exige um acordo presencial em execução.' });
            }
            const coluna = ehCriador ? 'confirmado_execucao_criador_em' : 'confirmado_execucao_freelancer_em';
            const colunaServico = ehCriador ? 'confirmou_servico_criador_em' : 'confirmou_servico_freelancer_em';
            await client.query(
                `UPDATE ACORDO_PROJETO SET ${coluna} = COALESCE(${coluna}, CURRENT_TIMESTAMP),
                    ${colunaServico} = COALESCE(${colunaServico}, CURRENT_TIMESTAMP),
                    status_servico = $2, atualizado_em = CURRENT_TIMESTAMP WHERE projeto_id = $1`,
                [projetoId, SERVICE_STATUSES.AWAITING_SETTLEMENT]
            );
        } else {
            await client.query('ROLLBACK');
            return res.status(400).json({ erro: 'Ação de etapa inválida.' });
        }

        await client.query(
            `INSERT INTO ACORDO_ETAPA (projeto_id, usuario_id, etapa, descricao) VALUES ($1, $2, $3, $4)`,
            [projetoId, uid, acao.toUpperCase(), descricao || null]
        );
        const { rows: acordoHistorico } = await client.query('SELECT * FROM ACORDO_PROJETO WHERE projeto_id = $1', [projetoId]);
        await registrarHistoricoAcordo(client, {
            projetoId,
            usuarioId: uid,
            evento: acao.toUpperCase(),
            descricao: descricao || `Etapa registrada: ${acao}.`,
            snapshot: acordoHistorico[0]
        });
        const { rows: atualizado } = await client.query('SELECT * FROM ACORDO_PROJETO WHERE projeto_id = $1', [projetoId]);
        await client.query('COMMIT');
        return res.json({ acordo: atualizado[0] });
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Erro ao registrar etapa do acordo:', erro.message);
        return res.status(500).json({ erro: 'Erro ao registrar etapa do acordo.' });
    } finally {
        client.release();
    }
});

app.post('/api/projetos/:id/acordo/confirmacoes-finais', autenticar, async (req, res) => {
    const projetoId = String(req.params.id);
    const acao = String((req.body || {}).acao || '');
    if (!['confirmar_servico', 'confirmar_quitacao'].includes(acao)) {
        return res.status(400).json({ erro: 'Ação de confirmação inválida.' });
    }

    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        await client.query('BEGIN');
        const { rows } = await client.query(
            'SELECT * FROM ACORDO_PROJETO WHERE projeto_id = $1 FOR UPDATE',
            [projetoId]
        );
        if (!rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ erro: 'Este projeto ainda não tem um acordo.' });
        }

        const acordo = rows[0];
        const uid = Number(req.idUsuario);
        const ehCriador = uid === Number(acordo.criador_id);
        const ehFreelancer = uid === Number(acordo.freelancer_id);
        if (!ehCriador && !ehFreelancer) {
            await client.query('ROLLBACK');
            return res.status(403).json({ erro: 'Você não participa deste acordo.' });
        }
        if (acordo.status_servico === SERVICE_STATUSES.COMPLETED) {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'O serviço já foi concluído e quitado.' });
        }

        const role = ehCriador ? 'contratante' : 'freelancer';
        const column = acao === 'confirmar_servico'
            ? `confirmou_servico_${ehCriador ? 'criador' : 'freelancer'}_em`
            : `confirmou_quitacao_${ehCriador ? 'criador' : 'freelancer'}_em`;
        if (acao === 'confirmar_servico' &&
            ![SERVICE_STATUSES.IN_PROGRESS, SERVICE_STATUSES.AWAITING_SETTLEMENT].includes(acordo.status_servico)) {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'O serviço precisa estar em andamento antes da confirmação de conclusão.' });
        }
        if (acao === 'confirmar_quitacao' &&
            (acordo.status_servico !== SERVICE_STATUSES.AWAITING_SETTLEMENT ||
                !acordo.confirmou_servico_criador_em || !acordo.confirmou_servico_freelancer_em)) {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'Ambas as partes precisam confirmar o serviço concluído antes da quitação.' });
        }
        if (acordo[column]) {
            await client.query('COMMIT');
            return res.json({ acordo });
        }

        const confirmations = { ...acordo, [column]: true };
        const statusServico = deriveServiceStatus(acordo.status_servico, confirmations);
        const { rows: updated } = await client.query(
            `UPDATE ACORDO_PROJETO SET ${column} = COALESCE(${column}, CURRENT_TIMESTAMP),
                status_servico = $2,
                status = CASE WHEN $2 = $3 THEN 'CONCLUIDO' ELSE status END,
                quitado_concluido_em = CASE WHEN $2 = $3 THEN COALESCE(quitado_concluido_em, CURRENT_TIMESTAMP) ELSE quitado_concluido_em END,
                atualizado_em = CURRENT_TIMESTAMP
             WHERE projeto_id = $1 RETURNING *`,
            [projetoId, statusServico, SERVICE_STATUSES.COMPLETED]
        );
        const descricao = acao === 'confirmar_servico'
            ? `${role === 'contratante' ? 'Contratante' : 'Freelancer'} confirmou o serviço concluído.`
            : `${role === 'contratante' ? 'Contratante' : 'Freelancer'} confirmou o acerto / sem pendências.`;
        await client.query(
            `INSERT INTO ACORDO_ETAPA (projeto_id, usuario_id, etapa, descricao)
             VALUES ($1, $2, $3, $4)`,
            [projetoId, uid, acao.toUpperCase(), descricao]
        );
        await registrarHistoricoAcordo(client, {
            projetoId,
            usuarioId: uid,
            evento: acao.toUpperCase(),
            descricao,
            snapshot: updated[0]
        });

        if (statusServico === SERVICE_STATUSES.COMPLETED) {
            const { rows: projetos } = await client.query(
                'SELECT dados_json FROM PLATAFORMA_PROJETO WHERE id = $1 FOR UPDATE',
                [projetoId]
            );
            if (projetos.length) {
                const projeto = lerPerfil(projetos[0].dados_json);
                projeto.statusContratacao = 'concluido';
                projeto.entregaStatus = 'CONCLUIDO';
                await client.query(
                    'UPDATE PLATAFORMA_PROJETO SET dados_json = $1, atualizado_em = CURRENT_TIMESTAMP WHERE id = $2',
                    [JSON.stringify(projeto), projetoId]
                );
            }
        }

        await client.query('COMMIT');
        return res.json({ acordo: updated[0] });
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Erro ao confirmar conclusão e quitação:', erro.message);
        return res.status(500).json({ erro: 'Não foi possível registrar a confirmação.' });
    } finally {
        client.release();
    }
});

app.post('/api/projetos/:id/propostas/:propostaId/recusar', autenticar, async (req, res) => {
    const idProjeto = String(req.params.id);
    const idProposta = String(req.params.propostaId);
    try {
        await inicializacaoTabelasExtra;
        const usuario = await carregarUsuarioReq(req.idUsuario);
        const { rows } = await db.query('SELECT dados_json, criador_id FROM PLATAFORMA_PROJETO WHERE id = $1', [idProjeto]);
        if (!rows.length) return res.status(404).json({ erro: 'Projeto não encontrado.' });
        const projeto = lerPerfil(rows[0].dados_json);
        if (!projeto.criadorId && rows[0].criador_id) projeto.criadorId = 'db_' + rows[0].criador_id;
        if (!usuarioEhDonoProjeto(projeto, usuario)) {
            return res.status(403).json({ erro: 'Sem permissão para recusar propostas deste projeto.' });
        }
        const lista = Array.isArray(projeto.listaPropostas) ? projeto.listaPropostas : [];
        const prop = lista.find(p => String(p.id) === idProposta);
        if (!prop) return res.status(404).json({ erro: 'Proposta não encontrada.' });
        if (prop.status === 'aceita') return res.status(409).json({ erro: 'Não é possível recusar uma proposta já aceita.' });
        prop.status = 'recusada';
        await db.query('UPDATE PLATAFORMA_PROJETO SET dados_json = $1, atualizado_em = CURRENT_TIMESTAMP WHERE id = $2', [JSON.stringify(projeto), idProjeto]);
        return res.json({ mensagem: 'Proposta recusada.', projeto });
    } catch (erro) {
        return res.status(500).json({ erro: 'Erro ao recusar proposta.' });
    }
});

// Freelancer marca trabalho como entregue -> inicia contagem de 7 dias
app.post('/api/projetos/:id/entregar', autenticar, async (req, res) => {
    const idProjeto = String(req.params.id);
    const notaEntrega = String((req.body && req.body.notaEntrega) || '').trim();
    const linkEntrega = String((req.body && req.body.linkEntrega) || '').trim().slice(0, 500);
    if (!notaEntrega) {
        return res.status(400).json({ erro: 'Descreva o que foi entregue para registrar a entrega.' });
    }

    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        await client.query('BEGIN');

        const usuario = await carregarUsuarioReq(req.idUsuario, client);
        const { rows } = await client.query('SELECT dados_json FROM PLATAFORMA_PROJETO WHERE id = $1 FOR UPDATE', [idProjeto]);
        if (!rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ erro: 'Projeto não encontrado.' });
        }
        const projeto = lerPerfil(rows[0].dados_json);
        const { rows: rowsCust } = await client.query('SELECT * FROM CUSTODIA_PROJETO WHERE projeto_id = $1 FOR UPDATE', [idProjeto]);
        const cust = rowsCust[0] || null;

        if (!usuarioEhFreelancerProjeto(projeto, usuario, cust)) {
            await client.query('ROLLBACK');
            return res.status(403).json({ erro: 'Apenas o freelancer contratado pode marcar a entrega.' });
        }
        if (!cust || !['EM_CUSTODIA', 'EM_DISPUTA'].includes(cust.status)) {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'Este projeto não está em execução aguardando entrega.' });
        }

        const { rows: updCust } = await client.query(
            `UPDATE CUSTODIA_PROJETO
             SET status = 'ENTREGUE',
                 nota_entrega = $2,
                 link_entrega = $3,
                 entregue_em = CURRENT_TIMESTAMP,
                 prazo_aprovacao_em = CURRENT_TIMESTAMP + INTERVAL '7 days',
                 disputa_aberta = FALSE,
                 atualizado_em = CURRENT_TIMESTAMP
             WHERE projeto_id = $1
             RETURNING *`,
            [idProjeto, notaEntrega, linkEntrega]
        );

        const custFmt = formatarCustodiaParaFront(updCust[0]);
        projeto.entregaStatus = 'ENTREGUE';
        projeto.notaEntrega = notaEntrega;
        projeto.linkEntrega = linkEntrega;
        projeto.entregueEm = custFmt.entregueEm;
        projeto.prazoAprovacaoEm = custFmt.prazoAprovacaoEm;
        projeto.custodia = custFmt;

        await client.query(
            'UPDATE PLATAFORMA_PROJETO SET dados_json = $1, atualizado_em = CURRENT_TIMESTAMP WHERE id = $2',
            [JSON.stringify(projeto), idProjeto]
        );

        await postarMensagemSistemaSalaProjeto(
            idProjeto,
            cust.proposta_id || projeto.propostaAceitaId,
            `📦 O freelancer marcou o trabalho como entregue! A empresa tem até 7 dias para aprovar e liberar o pagamento ou abrir disputa no suporte caso haja divergência.`,
            client
        );

        await client.query('COMMIT');
        return res.json({ mensagem: 'Entrega registrada! Prazo de 7 dias para aprovação iniciado.', projeto });
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Erro ao registrar entrega:', erro.message);
        return res.status(500).json({ erro: 'Erro ao registrar entrega.' });
    } finally {
        client.release();
    }
});

// Empresa aprova entrega e libera pagamento ao freelancer
app.post('/api/projetos/:id/aprovar-entrega', autenticar, async (req, res) => {
    const idProjeto = String(req.params.id);
    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        await client.query('BEGIN');

        const usuario = await carregarUsuarioReq(req.idUsuario, client);
        const { rows } = await client.query('SELECT dados_json, criador_id FROM PLATAFORMA_PROJETO WHERE id = $1 FOR UPDATE', [idProjeto]);
        if (!rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ erro: 'Projeto não encontrado.' });
        }
        const projeto = lerPerfil(rows[0].dados_json);
        if (!projeto.criadorId && rows[0].criador_id) projeto.criadorId = 'db_' + rows[0].criador_id;
        if (!usuarioEhDonoProjeto(projeto, usuario)) {
            await client.query('ROLLBACK');
            return res.status(403).json({ erro: 'Apenas a empresa contratante pode aprovar a entrega.' });
        }

        const { rows: rowsCust } = await client.query('SELECT * FROM CUSTODIA_PROJETO WHERE projeto_id = $1 FOR UPDATE', [idProjeto]);
        const cust = rowsCust[0];
        if (!cust || cust.status !== 'ENTREGUE') {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'A liberação só pode ser aprovada após o freelancer registrar a entrega (e sem disputa ativa).' });
        }

        const custLiberada = await liberarCustodiaProjeto({
            projetoId: idProjeto,
            tipoLiberacao: 'APROVACAO_EMPRESA',
            usuarioDisparo: usuario,
            client
        });

        const { rows: rowsFinal } = await client.query('SELECT dados_json FROM PLATAFORMA_PROJETO WHERE id = $1', [idProjeto]);
        const projFinal = lerPerfil(rowsFinal[0].dados_json);
        projFinal.custodia = formatarCustodiaParaFront(custLiberada);

        await client.query('COMMIT');
        return res.json({
            mensagem: 'Entrega aprovada. O repasse Pix foi colocado na fila do Asaas e o projeto será concluído após a confirmação bancária.',
            projeto: projFinal
        });
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Erro ao aprovar entrega:', erro.message);
        const status = /Asaas como provedor ativo|chave Pix válida/i.test(erro.message) ? 409 : 500;
        return res.status(status).json({ erro: status === 409 ? erro.message : 'Erro ao aprovar entrega.' });
    } finally {
        client.release();
    }
});

// Avaliação após conclusão do projeto -> salva em AVALIACAO_PLATAFORMA e aparece no perfil público
app.post('/api/projetos/:id/avaliar', autenticar, async (req, res) => {
    const idProjeto = String(req.params.id);
    const { estrelas, comentario, tags } = req.body || {};
    const nota = Number(estrelas);
    const comentTxt = String(comentario || '').trim();
    const tagsArr = Array.isArray(tags) ? tags.map(t => String(t).trim()).filter(Boolean) : [];

    if (!Number.isInteger(nota) || nota < 1 || nota > 5 || !comentTxt) {
        return res.status(400).json({ erro: 'Informe nota de 1 a 5 estrelas e um comentário.' });
    }

    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        await client.query('BEGIN');

        const usuario = await carregarUsuarioReq(req.idUsuario, client);
        if (!usuario) {
            await client.query('ROLLBACK');
            return res.status(401).json({ erro: 'Usuário inválido.' });
        }

        const { rows } = await client.query('SELECT dados_json, criador_id FROM PLATAFORMA_PROJETO WHERE id = $1 FOR UPDATE', [idProjeto]);
        if (!rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ erro: 'Projeto não encontrado.' });
        }
        const projeto = lerPerfil(rows[0].dados_json);
        if (!projeto.criadorId && rows[0].criador_id) projeto.criadorId = 'db_' + rows[0].criador_id;
        const { rows: rowsCust } = await client.query('SELECT * FROM CUSTODIA_PROJETO WHERE projeto_id = $1', [idProjeto]);
        const cust = rowsCust[0] || null;

        if (String(projeto.statusContratacao || '').toLowerCase() !== 'concluido') {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'O projeto precisa estar concluído (entrega aprovada ou pagamento liberado) para enviar avaliação.' });
        }

        const souDono = usuarioEhDonoProjeto(projeto, usuario);
        const souFree = usuarioEhFreelancerProjeto(projeto, usuario, cust);
        if (!souDono && !souFree) {
            await client.query('ROLLBACK');
            return res.status(403).json({ erro: 'Você não participa deste projeto.' });
        }

        const papel = souDono ? 'contratante' : 'freelancer';
        if ((papel === 'contratante' && projeto.avaliacaoContratante) || (papel === 'freelancer' && projeto.avaliacaoFreelancer)) {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'Você já enviou sua avaliação para este projeto.' });
        }

        let avaliadoId = null;
        let avaliadoEmail = '';
        if (papel === 'contratante') {
            avaliadoId = (cust && cust.freelancer_id) || normalizarIdNum(projeto.freelancerContratadoId);
            avaliadoEmail = String(projeto.freelancerContratadoEmail || '').trim().toLowerCase();
            if (!avaliadoId && avaliadoEmail) {
                const rF = await client.query('SELECT id_usuario FROM USUARIO WHERE LOWER(email) = $1', [avaliadoEmail]);
                if (rF.rows.length) avaliadoId = rF.rows[0].id_usuario;
            }
        } else {
            avaliadoId = (cust && cust.empresa_id) || normalizarIdNum(projeto.criadorId);
            avaliadoEmail = String(projeto.criadorEmail || '').trim().toLowerCase();
            if (!avaliadoId && avaliadoEmail) {
                const rC = await client.query('SELECT id_usuario FROM USUARIO WHERE LOWER(email) = $1', [avaliadoEmail]);
                if (rC.rows.length) avaliadoId = rC.rows[0].id_usuario;
            }
        }

        const perfilAvaliador = lerPerfil(usuario.perfil_json);
        const nomeAutor = perfilAvaliador.empresa || perfilAvaliador.nome || usuario.nome;
        const idAval = `aval_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
        const novaAvaliacao = {
            id: idAval,
            autor: nomeAutor,
            projeto: projeto.titulo,
            projetoId: idProjeto,
            papelAvaliador: papel,
            estrelas: nota,
            comentario: comentTxt,
            tags: tagsArr,
            data: new Date().toLocaleDateString('pt-BR')
        };

        await client.query(
            `INSERT INTO AVALIACAO_PLATAFORMA
             (id_avaliacao, projeto_id, projeto_titulo, avaliador_id, avaliador_nome, avaliado_id, avaliado_email, papel_avaliador, estrelas, comentario, tags_json)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [idAval, idProjeto, projeto.titulo, usuario.id_usuario, nomeAutor, avaliadoId, avaliadoEmail || null, papel, nota, comentTxt, JSON.stringify(tagsArr)]
        );

        if (papel === 'contratante') {
            projeto.avaliacaoContratante = novaAvaliacao;
        } else {
            projeto.avaliacaoFreelancer = novaAvaliacao;
        }

        await client.query(
            'UPDATE PLATAFORMA_PROJETO SET dados_json = $1, atualizado_em = CURRENT_TIMESTAMP WHERE id = $2',
            [JSON.stringify(projeto), idProjeto]
        );

        if (avaliadoId) {
            const { rows: rowsAlvo } = await client.query('SELECT id_usuario, email, perfil_json FROM USUARIO WHERE id_usuario = $1 FOR UPDATE', [avaliadoId]);
            if (rowsAlvo.length) {
                const alvo = rowsAlvo[0];
                const pAlvo = lerPerfil(alvo.perfil_json);
                const listaAv = Array.isArray(pAlvo.avaliacoes) ? pAlvo.avaliacoes : [];
                listaAv.unshift(novaAvaliacao);
                pAlvo.avaliacoes = listaAv;
                const { rows: rowsNotas } = await client.query(
                    'SELECT AVG(estrelas)::numeric(3,2) AS media FROM AVALIACAO_PLATAFORMA WHERE avaliado_id = $1',
                    [avaliadoId]
                );
                const media = Number((rowsNotas[0] && rowsNotas[0].media) || nota);
                await client.query(
                    'UPDATE USUARIO SET perfil_json = $1, avaliacao_media = $2 WHERE id_usuario = $3',
                    [JSON.stringify(pAlvo), media, avaliadoId]
                );
            }
        }

        await postarMensagemSistemaSalaProjeto(
            idProjeto,
            projeto.propostaAceitaId,
            `⭐ ${nomeAutor} avaliou a parceria com ${nota} estrelas: "${comentTxt}"`,
            client
        );

        await client.query('COMMIT');
        return res.status(201).json({ mensagem: 'Avaliação registrada e publicada no perfil!', avaliacao: novaAvaliacao, projeto });
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Erro ao registrar avaliação:', erro.message);
        return res.status(500).json({ erro: 'Erro ao registrar avaliação.' });
    } finally {
        client.release();
    }
});

// ====================================================================
// CARTEIRA DIGITAL DA EMPRESA & TAXA DE 20% FREELINK
// ====================================================================
app.get('/api/carteira', autenticar, async (req, res) => {
    try {
        await inicializacaoTabelasExtra;
        await processarLiberacoesAutomaticas();
        const usuario = await carregarUsuarioReq(req.idUsuario);
        if (!usuario || usuario.tipo_usuario !== 'CLIENTE') {
            return res.status(403).json({ erro: 'A carteira digital de aportes é exclusiva para contas de empresa.' });
        }
        const carteira = await garantirCarteiraEmpresa(usuario.id_usuario);
        const { rows: transacoes } = await db.query(
            `SELECT * FROM CARTEIRA_TRANSACAO WHERE id_usuario = $1 ORDER BY id_transacao DESC LIMIT 50`,
            [usuario.id_usuario]
        );
        res.json({
            carteira: {
                saldoDisponivel: Number(carteira.saldo_disponivel || 0),
                saldoRetido: Number(carteira.saldo_retido || 0),
                totalAportadoBase: Number(carteira.total_aportado_base || 0),
                totalTaxasPagas: Number(carteira.total_taxas_pagas || 0)
            },
            transacoes: transacoes.map(t => ({
                id: t.id_transacao,
                projetoId: t.projeto_id,
                tipo: t.tipo,
                meioPagamento: t.meio_pagamento,
                valorBase: Number(t.valor_base || 0),
                taxaPlataforma: Number(t.taxa_plataforma || 0),
                valorTotal: Number(t.valor_total || 0),
                status: t.status,
                referenciaExterna: t.referencia_externa,
                detalhes: lerPerfil(t.detalhes_json),
                criadoEm: t.criado_em
            })),
            meiosPagamento: paymentGateway.listarMeiosPagamento()
        });
    } catch (erro) {
        console.error('Erro ao buscar carteira:', erro.message);
        return res.status(500).json({ erro: 'Erro ao consultar carteira digital.' });
    }
});

app.post('/api/carteira/calcular', autenticar, (req, res) => {
    const valorBase = lerValorProposta(req.body && req.body.valorBase);
    const calc = paymentGateway.calcularValoresAporte(valorBase);
    if (!calc) return res.status(400).json({ erro: 'Informe um valor válido maior que zero.' });
    return res.json(calc);
});

app.post('/api/carteira/depositos', autenticar, async (req, res) => {
    const { valorBase, meioPagamento, dadosCartao } = req.body || {};
    const valorNum = lerValorProposta(valorBase);
    if (valorNum === null || valorNum <= 0) {
        return res.status(400).json({ erro: 'Informe um valor base válido maior que zero.' });
    }

    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        const usuario = await carregarUsuarioReq(req.idUsuario, client);
        if (!usuario || usuario.tipo_usuario !== 'CLIENTE') {
            return res.status(403).json({ erro: 'Apenas empresas podem adicionar saldo na carteira.' });
        }

        const cobranca = await paymentGateway.iniciarCobrancaCarteira({
            meioPagamento,
            valorBase: valorNum,
            usuario,
            dadosCartao
        });
        if (!cobranca.ok) {
            return res.status(400).json({ erro: cobranca.erro });
        }

        await client.query('BEGIN');
        await garantirCarteiraEmpresa(usuario.id_usuario, client);

        const { rows: rowsTrans } = await client.query(
            `INSERT INTO CARTEIRA_TRANSACAO
             (id_usuario, tipo, meio_pagamento, valor_base, taxa_plataforma, valor_total, status, referencia_externa, detalhes_json)
             VALUES ($1, 'DEPOSITO', $2, $3, $4, $5, $6, $7, $8)
             RETURNING *`,
            [
                usuario.id_usuario,
                cobranca.meioPagamento,
                cobranca.valorBase,
                cobranca.taxaPlataforma,
                cobranca.valorTotal,
                cobranca.status,
                cobranca.referenciaExterna,
                JSON.stringify(cobranca.detalhes || {})
            ]
        );
        const transacao = rowsTrans[0];

        if (cobranca.status === 'CONCLUIDA') {
            await client.query(
                `UPDATE CARTEIRA_EMPRESA
                 SET saldo_disponivel = saldo_disponivel + $1,
                     total_aportado_base = total_aportado_base + $1,
                     total_taxas_pagas = total_taxas_pagas + $2,
                     atualizado_em = CURRENT_TIMESTAMP
                 WHERE id_usuario = $3`,
                [cobranca.valorBase, cobranca.taxaPlataforma, usuario.id_usuario]
            );
            await client.query(
                `INSERT INTO RECEITA_PLATAFORMA (id_usuario_empresa, id_transacao, valor_base, percentual_taxa, valor_taxa, meio_pagamento)
                 VALUES ($1, $2, $3, $4, $5, $6)`,
                [usuario.id_usuario, transacao.id_transacao, cobranca.valorBase, cobranca.percentualTaxa, cobranca.taxaPlataforma, cobranca.meioPagamento]
            );
        }

        const carteiraAtual = await garantirCarteiraEmpresa(usuario.id_usuario, client);
        await client.query('COMMIT');

        return res.status(201).json({
            mensagem: cobranca.status === 'CONCLUIDA'
                ? 'Saldo adicionado à carteira e taxa de 20% do FreeLink registrada!'
                : 'Cobrança gerada! Conclua o pagamento para creditar o saldo na carteira.',
            cobranca,
            transacao: {
                id: transacao.id_transacao,
                status: transacao.status,
                meioPagamento: transacao.meio_pagamento,
                valorBase: Number(transacao.valor_base),
                taxaPlataforma: Number(transacao.taxa_plataforma),
                valorTotal: Number(transacao.valor_total),
                referenciaExterna: transacao.referencia_externa,
                detalhes: cobranca.detalhes
            },
            carteira: {
                saldoDisponivel: Number(carteiraAtual.saldo_disponivel || 0),
                saldoRetido: Number(carteiraAtual.saldo_retido || 0),
                totalAportadoBase: Number(carteiraAtual.total_aportado_base || 0),
                totalTaxasPagas: Number(carteiraAtual.total_taxas_pagas || 0)
            }
        });
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Erro ao processar depósito:', erro.message);
        return res.status(500).json({ erro: 'Erro ao processar depósito na carteira.' });
    } finally {
        client.release();
    }
});

app.post('/api/webhooks/mercadopago', async (req, res) => {
    if (paymentGateway.obterProvedorAtivo() !== 'mercadopago') {
        return res.status(503).json({ erro: 'Webhook do gateway não está configurado.' });
    }

    const signatureParts = String(req.headers['x-signature'] || '')
        .split(',')
        .map(part => part.trim().split('='))
        .filter(part => part.length === 2);
    const signature = Object.fromEntries(signatureParts);
    const requestId = String(req.headers['x-request-id'] || '');
    const paymentId = String((req.body && req.body.data && req.body.data.id) || req.query['data.id'] || '').trim();
    if (!signature.ts || !signature.v1 || !requestId || !paymentId) {
        return res.status(400).json({ erro: 'Assinatura ou dados do webhook inválidos.' });
    }

    const manifest = `id:${paymentId.toLowerCase()};request-id:${requestId};ts:${signature.ts};`;
    const assinaturaEsperada = crypto
        .createHmac('sha256', process.env.MERCADOPAGO_WEBHOOK_SECRET)
        .update(manifest)
        .digest('hex');
    const assinaturaRecebida = Buffer.from(signature.v1, 'hex');
    const assinaturaCalculada = Buffer.from(assinaturaEsperada, 'hex');
    if (assinaturaRecebida.length !== assinaturaCalculada.length ||
        !crypto.timingSafeEqual(assinaturaRecebida, assinaturaCalculada)) {
        return res.status(401).json({ erro: 'Assinatura do webhook inválida.' });
    }

    const tipoNotificacao = String((req.body && (req.body.type || req.body.action)) || '');
    if (tipoNotificacao && !tipoNotificacao.toLowerCase().includes('payment')) {
        return res.sendStatus(200);
    }

    let pagamento;
    try {
        const gatewayResponse = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`, {
            headers: { Authorization: `Bearer ${process.env.MERCADOPAGO_ACCESS_TOKEN}` }
        });
        pagamento = await gatewayResponse.json();
        if (!gatewayResponse.ok) {
            console.error('Mercado Pago não confirmou pagamento notificado:', pagamento.message || gatewayResponse.status);
            return res.status(502).json({ erro: 'Não foi possível validar o pagamento no gateway.' });
        }
    } catch (erro) {
        console.error('Falha ao consultar pagamento notificado:', erro.message);
        return res.status(502).json({ erro: 'Falha ao consultar o pagamento no gateway.' });
    }

    const referencia = String(pagamento.external_reference || '');
    if (!referencia) return res.status(400).json({ erro: 'Pagamento sem referência de cobrança FreeLink.' });

    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        await client.query('BEGIN');
        const { rows } = await client.query(
            `SELECT * FROM CARTEIRA_TRANSACAO
             WHERE referencia_externa = $1 AND tipo = 'DEPOSITO'
             FOR UPDATE`,
            [referencia]
        );
        if (!rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ erro: 'Cobrança FreeLink não encontrada.' });
        }

        const transacao = rows[0];
        if (String(pagamento.external_reference) !== String(transacao.referencia_externa)) {
            await client.query('ROLLBACK');
            return res.status(400).json({ erro: 'A referência do pagamento não corresponde à cobrança.' });
        }
        if (transacao.status !== 'PENDENTE') {
            await client.query('COMMIT');
            return res.sendStatus(200);
        }

        const statusGateway = String(pagamento.status || '').toLowerCase();
        const novoStatus = statusGateway === 'approved'
            ? 'CONCLUIDA'
            : (['rejected', 'cancelled'].includes(statusGateway) ? 'FALHOU' : 'PENDENTE');
        await client.query(
            'UPDATE CARTEIRA_TRANSACAO SET status = $1 WHERE id_transacao = $2',
            [novoStatus, transacao.id_transacao]
        );

        if (novoStatus === 'CONCLUIDA') {
            const empresa = await carregarUsuarioReq(transacao.id_usuario, client);
            if (!empresa || empresa.tipo_usuario !== 'CLIENTE') {
                await client.query('ROLLBACK');
                return res.status(409).json({ erro: 'A cobrança não pertence a uma conta de empresa.' });
            }
            await garantirCarteiraEmpresa(empresa.id_usuario, client);
            await client.query(
                `UPDATE CARTEIRA_EMPRESA
                 SET saldo_disponivel = saldo_disponivel + $1,
                     total_aportado_base = total_aportado_base + $1,
                     total_taxas_pagas = total_taxas_pagas + $2,
                     atualizado_em = CURRENT_TIMESTAMP
                 WHERE id_usuario = $3`,
                [transacao.valor_base, transacao.taxa_plataforma, empresa.id_usuario]
            );
            await client.query(
                `INSERT INTO RECEITA_PLATAFORMA (id_usuario_empresa, id_transacao, valor_base, percentual_taxa, valor_taxa, meio_pagamento)
                 VALUES ($1, $2, $3, 20.00, $4, $5)`,
                [empresa.id_usuario, transacao.id_transacao, transacao.valor_base, transacao.taxa_plataforma, transacao.meio_pagamento]
            );
        }

        await client.query('COMMIT');
        return res.sendStatus(200);
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Erro ao processar webhook do gateway:', erro.message);
        return res.status(500).json({ erro: 'Erro ao atualizar o pagamento notificado.' });
    } finally {
        client.release();
    }
});

app.post('/api/webhooks/asaas', async (req, res) => {
    if (paymentGateway.obterProvedorAtivo() !== 'asaas') {
        return res.status(503).json({ erro: 'Webhook Asaas não está configurado.' });
    }

    const tokenEsperado = Buffer.from(String(process.env.ASAAS_WEBHOOK_TOKEN || ''));
    const tokenRecebido = Buffer.from(String(req.headers['asaas-access-token'] || ''));
    if (!tokenEsperado.length || tokenEsperado.length !== tokenRecebido.length ||
        !crypto.timingSafeEqual(tokenEsperado, tokenRecebido)) {
        return res.status(401).json({ erro: 'Token do webhook Asaas inválido.' });
    }

    const evento = req.body || {};
    const eventoId = String(evento.id || '').trim();
    const tipoEvento = String(evento.event || '').trim().toUpperCase();
    if (!eventoId || !tipoEvento) {
        return res.status(400).json({ erro: 'Evento Asaas inválido.' });
    }

    if (tipoEvento === 'PAYMENT_RECEIVED') {
        const pagamento = evento.payment || {};
        const referencia = String(pagamento.externalReference || '');
        const idPagamento = String(pagamento.id || '');
        if (!referencia || !idPagamento || String(pagamento.status || '').toUpperCase() !== 'RECEIVED') {
            return res.status(400).json({ erro: 'Notificação de pagamento sem dados de recebimento válidos.' });
        }

        const client = await db.connect();
        try {
            await inicializacaoTabelasExtra;
            await client.query('BEGIN');
            const { rows } = await client.query(
                `SELECT * FROM CARTEIRA_TRANSACAO
                 WHERE referencia_externa = $1 AND tipo = 'DEPOSITO'
                 FOR UPDATE`,
                [referencia]
            );
            if (!rows.length) {
                await client.query('ROLLBACK');
                return res.status(404).json({ erro: 'Cobrança FreeLink não encontrada.' });
            }
            const transacao = rows[0];
            const detalhes = lerPerfil(transacao.detalhes_json);
            if (String(detalhes.idGateway || '') !== idPagamento ||
                paymentGateway.arredondarMoeda(pagamento.value) !== paymentGateway.arredondarMoeda(transacao.valor_total)) {
                await client.query('ROLLBACK');
                return res.status(409).json({ erro: 'Pagamento Asaas não corresponde à cobrança registrada.' });
            }
            const { rows: eventoInserido } = await client.query(
                `INSERT INTO ASAAS_EVENTO_PROCESSADO (evento_id)
                 VALUES ($1) ON CONFLICT (evento_id) DO NOTHING RETURNING evento_id`,
                [eventoId]
            );
            if (!eventoInserido.length || transacao.status !== 'PENDENTE') {
                await client.query('COMMIT');
                return res.sendStatus(200);
            }

            const empresa = await carregarUsuarioReq(transacao.id_usuario, client);
            if (!empresa || empresa.tipo_usuario !== 'CLIENTE') {
                await client.query('ROLLBACK');
                return res.status(409).json({ erro: 'A cobrança não pertence a uma conta de empresa.' });
            }
            await client.query(
                `UPDATE CARTEIRA_TRANSACAO
                 SET status = 'CONCLUIDA'
                 WHERE id_transacao = $1`,
                [transacao.id_transacao]
            );
            await garantirCarteiraEmpresa(empresa.id_usuario, client);
            await client.query(
                `UPDATE CARTEIRA_EMPRESA
                 SET saldo_disponivel = saldo_disponivel + $1,
                     total_aportado_base = total_aportado_base + $1,
                     total_taxas_pagas = total_taxas_pagas + $2,
                     atualizado_em = CURRENT_TIMESTAMP
                 WHERE id_usuario = $3`,
                [transacao.valor_base, transacao.taxa_plataforma, empresa.id_usuario]
            );
            await client.query(
                `INSERT INTO RECEITA_PLATAFORMA
                 (id_usuario_empresa, id_transacao, valor_base, percentual_taxa, valor_taxa, meio_pagamento)
                 VALUES ($1, $2, $3, 20.00, $4, $5)`,
                [empresa.id_usuario, transacao.id_transacao, transacao.valor_base, transacao.taxa_plataforma, transacao.meio_pagamento]
            );
            await client.query('COMMIT');
            return res.sendStatus(200);
        } catch (erro) {
            await client.query('ROLLBACK').catch(() => {});
            console.error('Erro ao processar pagamento recebido pelo Asaas:', erro.message);
            return res.status(500).json({ erro: 'Erro ao atualizar o pagamento notificado.' });
        } finally {
            client.release();
        }
    }

    if (tipoEvento.startsWith('TRANSFER_')) {
        const transferencia = evento.transfer || {};
        const referencia = String(transferencia.externalReference || '');
        const idTransferencia = String(transferencia.id || '');
        if (!referencia && !idTransferencia) return res.status(400).json({ erro: 'Evento de transferência sem identificador.' });
        try {
            await inicializacaoTabelasExtra;
            const { rows } = await db.query(
                `SELECT projeto_id, referencia_externa, valor
                 FROM REPASSE_FREELANCER
                 WHERE ($1 <> '' AND referencia_externa = $1)
                    OR ($2 <> '' AND asaas_transfer_id = $2)
                 LIMIT 1`,
                [referencia, idTransferencia]
            );
            if (!rows.length) return res.sendStatus(200);
            const repasse = rows[0];
            const statusGateway = String(transferencia.status || '').toUpperCase();
            const statusRepasse = tipoEvento === 'TRANSFER_DONE' || statusGateway === 'DONE'
                ? 'CONCLUIDO'
                : (['TRANSFER_FAILED', 'TRANSFER_CANCELLED'].includes(tipoEvento) ||
                    ['FAILED', 'CANCELLED'].includes(statusGateway)
                    ? 'FALHOU'
                    : 'PROCESSANDO');
            const atualizado = await atualizarResultadoRepasse({
                projetoId: repasse.projeto_id,
                status: statusRepasse,
                idGateway: idTransferencia,
                referenciaExterna: referencia || repasse.referencia_externa,
                valor: transferencia.value == null ? repasse.valor : transferencia.value,
                comprovanteUrl: transferencia.transactionReceiptUrl || null,
                motivoFalha: transferencia.failReason || null
            });
            if (!atualizado) return res.status(409).json({ erro: 'Transferência não corresponde ao repasse registrado.' });
            await db.query(
                `INSERT INTO ASAAS_EVENTO_PROCESSADO (evento_id)
                 VALUES ($1) ON CONFLICT (evento_id) DO NOTHING`,
                [eventoId]
            );
            return res.sendStatus(200);
        } catch (erro) {
            console.error('Erro ao processar transferência notificada pelo Asaas:', erro.message);
            return res.status(500).json({ erro: 'Erro ao atualizar o repasse notificado.' });
        }
    }

    return res.sendStatus(200);
});

app.post('/api/carteira/depositos/:id/confirmar', autenticar, async (req, res) => {
    const idTransacao = Number(req.params.id);
    if (!Number.isSafeInteger(idTransacao) || idTransacao < 1) {
        return res.status(400).json({ erro: 'Transação inválida.' });
    }
    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        await client.query('BEGIN');

        if (paymentGateway.obterProvedorAtivo() !== 'sandbox') {
            await client.query('ROLLBACK');
            return res.status(403).json({ erro: 'Confirmação manual disponível apenas em modo sandbox. Em produção use o webhook do gateway.' });
        }

        const usuario = await carregarUsuarioReq(req.idUsuario, client);
        if (!usuario || usuario.tipo_usuario !== 'CLIENTE') {
            await client.query('ROLLBACK');
            return res.status(403).json({ erro: 'Apenas empresas podem confirmar aportes da carteira.' });
        }

        const { rows } = await client.query(
            'SELECT * FROM CARTEIRA_TRANSACAO WHERE id_transacao = $1 AND id_usuario = $2 FOR UPDATE',
            [idTransacao, req.idUsuario]
        );
        if (!rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ erro: 'Transação não encontrada.' });
        }
        const t = rows[0];
        if (!['PIX', 'BOLETO'].includes(String(t.meio_pagamento || '').toUpperCase())) {
            await client.query('ROLLBACK');
            return res.status(400).json({ erro: 'Apenas cobranças Pix ou boleto pendentes podem ser simuladas.' });
        }
        if (t.status === 'CONCLUIDA') {
            const cart = await garantirCarteiraEmpresa(req.idUsuario, client);
            await client.query('COMMIT');
            return res.json({
                mensagem: 'Pagamento já confirmado.',
                carteira: {
                    saldoDisponivel: Number(cart.saldo_disponivel || 0),
                    saldoRetido: Number(cart.saldo_retido || 0),
                    totalAportadoBase: Number(cart.total_aportado_base || 0),
                    totalTaxasPagas: Number(cart.total_taxas_pagas || 0)
                }
            });
        }

        if (t.status !== 'PENDENTE') {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'Esta cobrança não está pendente e não pode ser confirmada.' });
        }

        await client.query("UPDATE CARTEIRA_TRANSACAO SET status = 'CONCLUIDA' WHERE id_transacao = $1", [idTransacao]);
        await garantirCarteiraEmpresa(req.idUsuario, client);
        await client.query(
            `UPDATE CARTEIRA_EMPRESA
             SET saldo_disponivel = saldo_disponivel + $1,
                 total_aportado_base = total_aportado_base + $1,
                 total_taxas_pagas = total_taxas_pagas + $2,
                 atualizado_em = CURRENT_TIMESTAMP
             WHERE id_usuario = $3`,
            [t.valor_base, t.taxa_plataforma, req.idUsuario]
        );
        await client.query(
            `INSERT INTO RECEITA_PLATAFORMA (id_usuario_empresa, id_transacao, valor_base, percentual_taxa, valor_taxa, meio_pagamento)
             VALUES ($1, $2, $3, 20.00, $4, $5)`,
            [req.idUsuario, t.id_transacao, t.valor_base, t.taxa_plataforma, t.meio_pagamento]
        );

        const cart = await garantirCarteiraEmpresa(req.idUsuario, client);
        await client.query('COMMIT');
        return res.json({
            mensagem: 'Pagamento confirmado e saldo creditado na carteira!',
            carteira: {
                saldoDisponivel: Number(cart.saldo_disponivel || 0),
                saldoRetido: Number(cart.saldo_retido || 0),
                totalAportadoBase: Number(cart.total_aportado_base || 0),
                totalTaxasPagas: Number(cart.total_taxas_pagas || 0)
            }
        });
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Erro ao confirmar depósito:', erro.message);
        return res.status(500).json({ erro: 'Erro ao confirmar depósito.' });
    } finally {
        client.release();
    }
});

// ====================================================================
// DADOS BANCÁRIOS & RECEBIMENTOS DO FREELANCER
// ====================================================================
app.get('/api/freelancer/dados-bancarios', autenticar, async (req, res) => {
    try {
        await inicializacaoTabelasExtra;
        await processarLiberacoesAutomaticas();
        const usuario = await carregarUsuarioReq(req.idUsuario);
        if (!usuario || usuario.tipo_usuario !== 'FREELANCER') {
            return res.status(403).json({ erro: 'Área exclusiva para contas de freelancer.' });
        }
        const [{ rows: rowsBanco }, { rows: rowsCust }] = await Promise.all([
            db.query('SELECT * FROM DADOS_BANCARIOS WHERE id_usuario = $1', [usuario.id_usuario]),
            db.query(
                `SELECT c.*, p.dados_json AS projeto_json,
                        r.status AS repasse_status, r.comprovante_url AS repasse_comprovante_url,
                        r.motivo_falha AS repasse_motivo_falha
                 FROM CUSTODIA_PROJETO c
                 LEFT JOIN PLATAFORMA_PROJETO p ON p.id = c.projeto_id
                 LEFT JOIN REPASSE_FREELANCER r ON r.projeto_id = c.projeto_id
                 WHERE c.freelancer_id = $1
                 ORDER BY c.atualizado_em DESC`,
                [usuario.id_usuario]
            )
        ]);
        const b = rowsBanco[0] || null;
        res.json({
            dadosBancarios: b ? {
                titularNome: b.titular_nome,
                titularDocumento: b.titular_documento,
                banco: b.banco,
                tipoConta: b.tipo_conta,
                agencia: b.agencia || '',
                conta: b.conta || '',
                pixTipo: b.pix_tipo || '',
                pixChave: b.pix_chave,
                atualizadoEm: b.atualizado_em
            } : null,
            recebimentos: rowsCust.map(c => {
                const proj = lerPerfil(c.projeto_json);
                return {
                    projetoId: c.projeto_id,
                    projetoTitulo: proj.titulo || `Projeto #${c.projeto_id}`,
                    empresa: proj.empresa || 'Empresa',
                    valorAcordado: Number(c.valor_acordado || 0),
                    status: c.status,
                    entregueEm: c.entregue_em,
                    prazoAprovacaoEm: c.prazo_aprovacao_em,
                    liberadoEm: c.liberado_em,
                    tipoLiberacao: c.tipo_liberacao,
                    repasseStatus: c.repasse_status || null,
                    comprovanteRepasse: c.repasse_comprovante_url || null,
                    motivoFalhaRepasse: c.repasse_motivo_falha || null,
                    dadosBancariosSnapshot: c.dados_bancarios_snapshot ? lerPerfil(c.dados_bancarios_snapshot) : null
                };
            })
        });
    } catch (erro) {
        console.error('Erro ao buscar dados bancários:', erro.message);
        return res.status(500).json({ erro: 'Erro ao carregar dados bancários.' });
    }
});

app.put('/api/freelancer/dados-bancarios', autenticar, async (req, res) => {
    const { titularNome, titularDocumento, banco, tipoConta, agencia, conta, pixTipo, pixChave } = req.body || {};
    const titular = String(titularNome || '').trim();
    const doc = String(titularDocumento || '').replace(/\D/g, '').slice(0, 14);
    const bancoTxt = String(banco || '').trim();
    const tipoTxt = String(tipoConta || '').trim();
    const pixTxt = String(pixChave || '').trim();

    if (!titular || doc.length < 11 || !bancoTxt || !tipoTxt || !pixTxt) {
        return res.status(400).json({ erro: 'Preencha titular, CPF/CNPJ do titular, banco, tipo de conta e chave Pix.' });
    }

    try {
        await inicializacaoTabelasExtra;
        const usuario = await carregarUsuarioReq(req.idUsuario);
        if (!usuario || usuario.tipo_usuario !== 'FREELANCER') {
            return res.status(403).json({ erro: 'Apenas freelancers podem cadastrar dados bancários de recebimento.' });
        }

        const { rows } = await db.query(
            `INSERT INTO DADOS_BANCARIOS
             (id_usuario, titular_nome, titular_documento, banco, tipo_conta, agencia, conta, pix_tipo, pix_chave)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (id_usuario) DO UPDATE SET
                 titular_nome = EXCLUDED.titular_nome,
                 titular_documento = EXCLUDED.titular_documento,
                 banco = EXCLUDED.banco,
                 tipo_conta = EXCLUDED.tipo_conta,
                 agencia = EXCLUDED.agencia,
                 conta = EXCLUDED.conta,
                 pix_tipo = EXCLUDED.pix_tipo,
                 pix_chave = EXCLUDED.pix_chave,
                 atualizado_em = CURRENT_TIMESTAMP
             RETURNING *`,
            [
                usuario.id_usuario,
                titular.slice(0, 150),
                doc,
                bancoTxt.slice(0, 100),
                tipoTxt.slice(0, 30),
                String(agencia || '').trim().slice(0, 20),
                String(conta || '').trim().slice(0, 30),
                String(pixTipo || '').trim().slice(0, 30),
                pixTxt.slice(0, 150)
            ]
        );
        const b = rows[0];
        return res.json({
            mensagem: 'Dados bancários salvos com sucesso!',
            dadosBancarios: {
                titularNome: b.titular_nome,
                titularDocumento: b.titular_documento,
                banco: b.banco,
                tipoConta: b.tipo_conta,
                agencia: b.agencia || '',
                conta: b.conta || '',
                pixTipo: b.pix_tipo || '',
                pixChave: b.pix_chave,
                atualizadoEm: b.atualizado_em
            }
        });
    } catch (erro) {
        console.error('Erro ao salvar dados bancários:', erro.message);
        return res.status(500).json({ erro: 'Erro ao salvar dados bancários.' });
    }
});

// ====================================================================
// CANAL DE SUPORTE / MEDIAÇÃO COM ENVIO DE IMAGENS (PROVAS)
// ====================================================================
const MIME_EXTENSOES = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif'
};

function validarESalvarAnexosSuporte(anexos) {
    if (!Array.isArray(anexos) || !anexos.length) return [];
    if (anexos.length > 4) {
        throw new Error('Envie no máximo 4 imagens de prova por mensagem.');
    }
    const salvos = [];
    for (const item of anexos) {
        if (!item || typeof item.dataUrl !== 'string') continue;
        const match = item.dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i);
        if (!match) {
            throw new Error('Formato de imagem inválido. Envie PNG, JPG, WEBP ou GIF.');
        }
        const mime = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
        const ext = MIME_EXTENSOES[mime] || 'png';
        const buffer = Buffer.from(match[2], 'base64');
        if (buffer.length > 3 * 1024 * 1024) {
            throw new Error('Cada imagem de prova deve ter no máximo 3 MB.');
        }
        const nomeSeguro = String(item.nome || `prova.${ext}`).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
        const nomeDisco = `suporte_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`;
        const caminhoCompleto = path.join(SUPPORT_UPLOAD_DIR, nomeDisco);
        try {
            fs.mkdirSync(SUPPORT_UPLOAD_DIR, { recursive: true });
            fs.writeFileSync(caminhoCompleto, buffer);
        } catch (errDisk) {
            console.warn('Aviso ao gravar anexo em disco (mantendo cópia em banco):', errDisk.message);
        }
        salvos.push({
            nomeArquivo: nomeSeguro,
            mimeType: mime,
            tamanhoBytes: buffer.length,
            caminhoArquivo: nomeDisco,
            dadosBase64: match[2]
        });
    }
    return salvos;
}

async function usuarioTemAcessoChamado(chamado, usuario, client = db) {
    if (!chamado || !usuario) return false;
    if (ehAdminSuporte(usuario)) return true;
    if (Number(chamado.id_usuario_abertura) === Number(usuario.id_usuario)) return true;
    if (chamado.projeto_id) {
        const [{ rows: rProj }, { rows: rCust }] = await Promise.all([
            client.query('SELECT dados_json, criador_id FROM PLATAFORMA_PROJETO WHERE id = $1', [String(chamado.projeto_id)]),
            client.query('SELECT * FROM CUSTODIA_PROJETO WHERE projeto_id = $1', [String(chamado.projeto_id)])
        ]);
        if (rProj.length) {
            const p = lerPerfil(rProj[0].dados_json);
            if (!p.criadorId && rProj[0].criador_id) p.criadorId = 'db_' + rProj[0].criador_id;
            const cust = rCust[0] || null;
            if (usuarioEhDonoProjeto(p, usuario) || usuarioEhFreelancerProjeto(p, usuario, cust)) return true;
        }
    }
    return false;
}

app.get('/api/suporte/chamados', autenticar, async (req, res) => {
    try {
        await inicializacaoTabelasExtra;
        const usuario = await carregarUsuarioReq(req.idUsuario);
        if (!usuario) return res.status(401).json({ erro: 'Usuário inválido.' });
        const admin = ehAdminSuporte(usuario);

        const [{ rows: chamadosRows }, { rows: projetosRows }, { rows: custRows }] = await Promise.all([
            db.query(
                `SELECT c.*, u.nome AS usuario_abertura_nome, u.email AS usuario_abertura_email,
                        (SELECT COUNT(*) FROM SUPORTE_ANEXO a WHERE a.id_chamado = c.id_chamado) AS total_anexos
                 FROM SUPORTE_CHAMADO c
                 LEFT JOIN USUARIO u ON u.id_usuario = c.id_usuario_abertura
                 ORDER BY c.atualizado_em DESC, c.id_chamado DESC`
            ),
            db.query('SELECT dados_json, criador_id FROM PLATAFORMA_PROJETO ORDER BY criado_em DESC'),
            db.query('SELECT * FROM CUSTODIA_PROJETO')
        ]);

        const mapaCust = new Map(custRows.map(c => [String(c.projeto_id), c]));
        const projetosUsuario = [];
        const idsProjetosUsuario = new Set();

        for (const r of projetosRows) {
            const p = lerPerfil(r.dados_json);
            if (!p || !p.id) continue;
            if (!p.criadorId && r.criador_id) p.criadorId = 'db_' + r.criador_id;
            const cust = mapaCust.get(String(p.id)) || null;
            if (usuarioEhDonoProjeto(p, usuario) || usuarioEhFreelancerProjeto(p, usuario, cust)) {
                idsProjetosUsuario.add(String(p.id));
                projetosUsuario.push({
                    id: p.id,
                    titulo: p.titulo,
                    empresa: p.empresa,
                    statusContratacao: p.statusContratacao || 'aberto',
                    custodiaStatus: cust ? cust.status : null
                });
            }
        }

        const visiveis = chamadosRows.filter(c =>
            admin ||
            Number(c.id_usuario_abertura) === Number(usuario.id_usuario) ||
            (c.projeto_id && idsProjetosUsuario.has(String(c.projeto_id)))
        );

        res.json({
            admin,
            chamados: visiveis.map(c => ({
                id: c.id_chamado,
                usuarioAberturaId: c.id_usuario_abertura,
                usuarioAberturaNome: c.usuario_abertura_nome,
                usuarioAberturaEmail: c.usuario_abertura_email,
                tipoUsuarioAbertura: c.tipo_usuario_abertura,
                projetoId: c.projeto_id,
                categoria: c.categoria,
                assunto: c.assunto,
                descricao: c.descricao,
                status: c.status,
                resolucao: c.resolucao || '',
                totalAnexos: Number(c.total_anexos || 0),
                criadoEm: c.criado_em,
                atualizadoEm: c.atualizado_em
            })),
            projetosUsuario
        });
    } catch (erro) {
        console.error('Erro ao listar chamados:', erro.message);
        return res.status(500).json({ erro: 'Erro ao listar chamados de suporte.' });
    }
});

app.get('/api/suporte/chamados/:id', autenticar, async (req, res) => {
    const idChamado = Number(req.params.id);
    if (!Number.isSafeInteger(idChamado) || idChamado < 1) return res.status(400).json({ erro: 'Chamado inválido.' });
    try {
        await inicializacaoTabelasExtra;
        const usuario = await carregarUsuarioReq(req.idUsuario);
        const { rows: rowsC } = await db.query(
            `SELECT c.*, u.nome AS usuario_abertura_nome, u.email AS usuario_abertura_email
             FROM SUPORTE_CHAMADO c
             LEFT JOIN USUARIO u ON u.id_usuario = c.id_usuario_abertura
             WHERE c.id_chamado = $1`,
            [idChamado]
        );
        if (!rowsC.length) return res.status(404).json({ erro: 'Chamado não encontrado.' });
        const chamado = rowsC[0];
        if (!(await usuarioTemAcessoChamado(chamado, usuario))) {
            return res.status(403).json({ erro: 'Sem permissão para acessar este chamado.' });
        }

        const [{ rows: msgs }, { rows: anexos }] = await Promise.all([
            db.query('SELECT * FROM SUPORTE_MENSAGEM WHERE id_chamado = $1 ORDER BY id_mensagem ASC', [idChamado]),
            db.query('SELECT id_anexo, id_chamado, id_mensagem, nome_arquivo, mime_type, tamanho_bytes, criado_em FROM SUPORTE_ANEXO WHERE id_chamado = $1 ORDER BY id_anexo ASC', [idChamado])
        ]);

        let custodia = null;
        if (chamado.projeto_id) {
            const { rows: rowsCust } = await db.query(
                `SELECT c.*, r.status AS repasse_status, r.motivo_falha AS repasse_motivo_falha
                 FROM CUSTODIA_PROJETO c
                 LEFT JOIN REPASSE_FREELANCER r ON r.projeto_id = c.projeto_id
                 WHERE c.projeto_id = $1`,
                [String(chamado.projeto_id)]
            );
            if (rowsCust.length) custodia = formatarCustodiaParaFront(rowsCust[0]);
        }

        res.json({
            admin: ehAdminSuporte(usuario),
            chamado: {
                id: chamado.id_chamado,
                usuarioAberturaNome: chamado.usuario_abertura_nome,
                usuarioAberturaEmail: chamado.usuario_abertura_email,
                tipoUsuarioAbertura: chamado.tipo_usuario_abertura,
                projetoId: chamado.projeto_id,
                categoria: chamado.categoria,
                assunto: chamado.assunto,
                descricao: chamado.descricao,
                status: chamado.status,
                resolucao: chamado.resolucao || '',
                criadoEm: chamado.criado_em,
                atualizadoEm: chamado.atualizado_em
            },
            custodia,
            mensagens: msgs.map(m => ({
                id: m.id_mensagem,
                remetenteNome: m.remetente_nome,
                remetentePapel: m.remetente_papel,
                mensagem: m.mensagem,
                criadoEm: m.criado_em,
                anexos: anexos
                    .filter(a => Number(a.id_mensagem) === Number(m.id_mensagem))
                    .map(a => ({
                        id: a.id_anexo,
                        nomeArquivo: a.nome_arquivo,
                        mimeType: a.mime_type,
                        tamanhoBytes: a.tamanho_bytes,
                        url: `/api/suporte/anexos/${a.id_anexo}`
                    }))
            })),
            anexos: anexos.map(a => ({
                id: a.id_anexo,
                idMensagem: a.id_mensagem,
                nomeArquivo: a.nome_arquivo,
                mimeType: a.mime_type,
                tamanhoBytes: a.tamanho_bytes,
                url: `/api/suporte/anexos/${a.id_anexo}`
            }))
        });
    } catch (erro) {
        console.error('Erro ao buscar chamado:', erro.message);
        return res.status(500).json({ erro: 'Erro ao carregar detalhes do chamado.' });
    }
});

app.post('/api/suporte/chamados', autenticar, async (req, res) => {
    const { categoria, assunto, descricao, projetoId, anexos, abrirDisputa } = req.body || {};
    const catTxt = String(categoria || '').trim();
    const assuntoTxt = String(assunto || '').trim();
    const descTxt = String(descricao || '').trim();
    const projIdTxt = projetoId ? String(projetoId).trim().slice(0, 80) : null;

    if (!catTxt || !assuntoTxt || !descTxt) {
        return res.status(400).json({ erro: 'Informe categoria, assunto e descrição do problema.' });
    }

    let anexosValidados = [];
    try {
        anexosValidados = validarESalvarAnexosSuporte(anexos);
    } catch (errAnexo) {
        return res.status(400).json({ erro: errAnexo.message });
    }

    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        await client.query('BEGIN');

        const usuario = await carregarUsuarioReq(req.idUsuario, client);
        if (!usuario) {
            await client.query('ROLLBACK');
            return res.status(401).json({ erro: 'Usuário inválido.' });
        }
        const perfilU = lerPerfil(usuario.perfil_json);
        const nomeUser = perfilU.empresa || perfilU.nome || usuario.nome;
        const papelUser = ehAdminSuporte(usuario)
            ? 'SUPORTE_FREELINK'
            : (usuario.tipo_usuario === 'CLIENTE' ? 'EMPRESA' : 'FREELANCER');

        let projetoRelacionado = null;
        if (projIdTxt) {
            const [{ rows: rowsProj }, { rows: rowsCust }] = await Promise.all([
                client.query('SELECT dados_json, criador_id FROM PLATAFORMA_PROJETO WHERE id = $1 FOR SHARE', [projIdTxt]),
                client.query('SELECT * FROM CUSTODIA_PROJETO WHERE projeto_id = $1 FOR SHARE', [projIdTxt])
            ]);
            if (!rowsProj.length) {
                await client.query('ROLLBACK');
                return res.status(404).json({ erro: 'Projeto relacionado não encontrado.' });
            }
            projetoRelacionado = lerPerfil(rowsProj[0].dados_json);
            if (!pHasCreator(projetoRelacionado) && rowsProj[0].criador_id) {
                projetoRelacionado.criadorId = 'db_' + rowsProj[0].criador_id;
            }
            const custodiaRelacionada = rowsCust[0] || null;
            if (!usuarioEhDonoProjeto(projetoRelacionado, usuario) &&
                !usuarioEhFreelancerProjeto(projetoRelacionado, usuario, custodiaRelacionada)) {
                await client.query('ROLLBACK');
                return res.status(403).json({ erro: 'Você não participa do projeto selecionado.' });
            }
        }

        const { rows: rowsCham } = await client.query(
            `INSERT INTO SUPORTE_CHAMADO (id_usuario_abertura, tipo_usuario_abertura, projeto_id, categoria, assunto, descricao, status)
             VALUES ($1, $2, $3, $4, $5, $6, 'ABERTO')
             RETURNING *`,
            [usuario.id_usuario, usuario.tipo_usuario, projIdTxt, catTxt.slice(0, 80), assuntoTxt.slice(0, 200), descTxt]
        );
        const chamado = rowsCham[0];

        const { rows: rowsMsg } = await client.query(
            `INSERT INTO SUPORTE_MENSAGEM (id_chamado, id_usuario, remetente_nome, remetente_papel, mensagem)
             VALUES ($1, $2, $3, $4, $5) RETURNING *`,
            [chamado.id_chamado, usuario.id_usuario, nomeUser, papelUser, descTxt]
        );
        const msgInicial = rowsMsg[0];

        for (const a of anexosValidados) {
            await client.query(
                `INSERT INTO SUPORTE_ANEXO
                 (id_chamado, id_mensagem, id_usuario, nome_arquivo, mime_type, tamanho_bytes, caminho_arquivo, dados_base64)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                [chamado.id_chamado, msgInicial.id_mensagem, usuario.id_usuario, a.nomeArquivo, a.mimeType, a.tamanhoBytes, a.caminhoArquivo, a.dadosBase64]
            );
        }

        // Se for disputa em projeto com custódia ativa, bloqueia a liberação automática de 7 dias
        if (projIdTxt && abrirDisputa === true) {
            const { rows: rowsProj } = await client.query('SELECT dados_json, criador_id FROM PLATAFORMA_PROJETO WHERE id = $1 FOR UPDATE', [projIdTxt]);
            const { rows: rowsCust } = await client.query('SELECT * FROM CUSTODIA_PROJETO WHERE projeto_id = $1 FOR UPDATE', [projIdTxt]);
            if (rowsProj.length && rowsCust.length) {
                const proj = lerPerfil(rowsProj[0].dados_json);
                if (!pHasCreator(proj) && rowsProj[0].criador_id) proj.criadorId = 'db_' + rowsProj[0].criador_id;
                const cust = rowsCust[0];
                const participa = usuarioEhDonoProjeto(proj, usuario) || usuarioEhFreelancerProjeto(proj, usuario, cust);
                if (participa && ['EM_CUSTODIA', 'ENTREGUE'].includes(cust.status)) {
                    await client.query(
                        `UPDATE CUSTODIA_PROJETO
                         SET status = 'EM_DISPUTA',
                             disputa_aberta = TRUE,
                             disputa_chamado_id = $2,
                             atualizado_em = CURRENT_TIMESTAMP
                         WHERE projeto_id = $1`,
                        [projIdTxt, chamado.id_chamado]
                    );
                    proj.entregaStatus = 'EM_DISPUTA';
                    proj.disputaAberta = true;
                    proj.disputaChamadoId = chamado.id_chamado;
                    await client.query(
                        'UPDATE PLATAFORMA_PROJETO SET dados_json = $1, atualizado_em = CURRENT_TIMESTAMP WHERE id = $2',
                        [JSON.stringify(proj), projIdTxt]
                    );
                    await postarMensagemSistemaSalaProjeto(
                        projIdTxt,
                        cust.proposta_id || proj.propostaAceitaId,
                        `⚠️ Disputa/Suporte #${chamado.id_chamado} aberto por ${nomeUser}. A liberação automática de pagamento foi pausada até mediação da equipe FreeLink.`,
                        client
                    );
                }
            }
        }

        await client.query('COMMIT');
        return res.status(201).json({
            mensagem: 'Chamado de suporte aberto com sucesso!',
            chamadoId: chamado.id_chamado
        });
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Erro ao abrir chamado:', erro.message);
        return res.status(500).json({ erro: 'Erro ao abrir chamado de suporte.' });
    } finally {
        client.release();
    }
});

function pHasCreator(proj) {
    return Boolean(proj && proj.criadorId);
}

app.post('/api/suporte/chamados/:id/mensagens', autenticar, async (req, res) => {
    const idChamado = Number(req.params.id);
    if (!Number.isSafeInteger(idChamado) || idChamado < 1) return res.status(400).json({ erro: 'Chamado inválido.' });
    const { mensagem, anexos } = req.body || {};
    const msgTxt = String(mensagem || '').trim();
    if (!msgTxt && (!Array.isArray(anexos) || !anexos.length)) {
        return res.status(400).json({ erro: 'Escreva uma mensagem ou anexe uma imagem de prova.' });
    }

    let anexosValidados = [];
    try {
        anexosValidados = validarESalvarAnexosSuporte(anexos);
    } catch (errAnexo) {
        return res.status(400).json({ erro: errAnexo.message });
    }

    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        await client.query('BEGIN');

        const usuario = await carregarUsuarioReq(req.idUsuario, client);
        const { rows: rowsC } = await client.query('SELECT * FROM SUPORTE_CHAMADO WHERE id_chamado = $1 FOR UPDATE', [idChamado]);
        if (!rowsC.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ erro: 'Chamado não encontrado.' });
        }
        const chamado = rowsC[0];
        if (!(await usuarioTemAcessoChamado(chamado, usuario, client))) {
            await client.query('ROLLBACK');
            return res.status(403).json({ erro: 'Sem permissão neste chamado.' });
        }

        const perfilU = lerPerfil(usuario.perfil_json);
        const nomeUser = perfilU.empresa || perfilU.nome || usuario.nome;
        const papel = ehAdminSuporte(usuario)
            ? 'SUPORTE_FREELINK'
            : (usuario.tipo_usuario === 'CLIENTE' ? 'EMPRESA' : 'FREELANCER');

        const { rows: rowsMsg } = await client.query(
            `INSERT INTO SUPORTE_MENSAGEM (id_chamado, id_usuario, remetente_nome, remetente_papel, mensagem)
             VALUES ($1, $2, $3, $4, $5) RETURNING *`,
            [idChamado, usuario.id_usuario, nomeUser, papel, msgTxt || '[Imagem de prova anexada]']
        );
        const novaMsg = rowsMsg[0];

        for (const a of anexosValidados) {
            await client.query(
                `INSERT INTO SUPORTE_ANEXO
                 (id_chamado, id_mensagem, id_usuario, nome_arquivo, mime_type, tamanho_bytes, caminho_arquivo, dados_base64)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                [idChamado, novaMsg.id_mensagem, usuario.id_usuario, a.nomeArquivo, a.mimeType, a.tamanhoBytes, a.caminhoArquivo, a.dadosBase64]
            );
        }

        const novoStatus = ehAdminSuporte(usuario) && chamado.status === 'ABERTO' ? 'EM_ANALISE' : chamado.status;
        await client.query('UPDATE SUPORTE_CHAMADO SET status = $1, atualizado_em = CURRENT_TIMESTAMP WHERE id_chamado = $2', [novoStatus, idChamado]);

        await client.query('COMMIT');
        return res.status(201).json({ mensagem: 'Resposta registrada no chamado.' });
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Erro ao responder chamado:', erro.message);
        return res.status(500).json({ erro: 'Erro ao responder chamado.' });
    } finally {
        client.release();
    }
});

app.post('/api/suporte/chamados/:id/resolver', autenticar, async (req, res) => {
    const idChamado = Number(req.params.id);
    if (!Number.isSafeInteger(idChamado) || idChamado < 1) return res.status(400).json({ erro: 'Chamado inválido.' });
    const { acao, resolucao } = req.body || {};
    const acoesPermitidas = ['ENCERRAR'];
    const resolucaoTxt = String(resolucao || '').trim();
    if (!acoesPermitidas.includes(String(acao || ''))) {
        return res.status(400).json({ erro: 'Informe uma decisão de mediação válida.' });
    }

    const client = await db.connect();
    try {
        await inicializacaoTabelasExtra;
        await client.query('BEGIN');

        const usuario = await carregarUsuarioReq(req.idUsuario, client);
        if (!ehAdminSuporte(usuario)) {
            await client.query('ROLLBACK');
            return res.status(403).json({ erro: 'Apenas a moderação FreeLink pode encerrar/mediar disputas.' });
        }

        const { rows: rowsC } = await client.query('SELECT * FROM SUPORTE_CHAMADO WHERE id_chamado = $1 FOR UPDATE', [idChamado]);
        if (!rowsC.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ erro: 'Chamado não encontrado.' });
        }
        const chamado = rowsC[0];

        if (!chamado.projeto_id && acao !== 'ENCERRAR') {
            await client.query('ROLLBACK');
            return res.status(400).json({ erro: 'A decisão financeira exige um projeto relacionado ao chamado.' });
        }

        let repasseAguardandoConfirmacao = false;
        let repasseReenviado = false;
        let repasseAuditoria = '';
        if (chamado.projeto_id && acao === 'LIBERAR_FREELANCER') {
            const { rows: rowsCust } = await client.query(
                'SELECT * FROM CUSTODIA_PROJETO WHERE projeto_id = $1 FOR UPDATE',
                [String(chamado.projeto_id)]
            );
            if (!rowsCust.length || rowsCust[0].status !== 'EM_DISPUTA' || !rowsCust[0].entregue_em) {
                await client.query('ROLLBACK');
                return res.status(409).json({ erro: 'Só é possível liberar pagamento de uma entrega registrada que está em disputa.' });
            }
            await liberarCustodiaProjeto({
                projetoId: chamado.projeto_id,
                tipoLiberacao: 'MEDIACAO_SUPORTE',
                usuarioDisparo: usuario,
                client
            });
            repasseAguardandoConfirmacao = true;
        } else if (chamado.projeto_id && acao === 'REENVIAR_REPASSE') {
            if (paymentGateway.obterProvedorAtivo() !== 'asaas') {
                await client.query('ROLLBACK');
                return res.status(409).json({ erro: 'Configure o Asaas como provedor ativo antes de autorizar uma nova tentativa de repasse.' });
            }
            if (!resolucaoTxt) {
                await client.query('ROLLBACK');
                return res.status(400).json({ erro: 'Registre que a transferência anterior foi verificada no Asaas antes de autorizar outra tentativa.' });
            }
            const { rows: rowsCust } = await client.query(
                'SELECT * FROM CUSTODIA_PROJETO WHERE projeto_id = $1 FOR UPDATE',
                [String(chamado.projeto_id)]
            );
            const { rows: rowsRepasse } = await client.query(
                'SELECT * FROM REPASSE_FREELANCER WHERE projeto_id = $1 FOR UPDATE',
                [String(chamado.projeto_id)]
            );
            if (!rowsCust.length || !rowsRepasse.length ||
                !['REPASSE_PENDENTE', 'REPASSE_FALHOU'].includes(rowsCust[0].status) ||
                !['FALHOU', 'RECONCILIAR'].includes(rowsRepasse[0].status)) {
                await client.query('ROLLBACK');
                return res.status(409).json({ erro: 'Só é possível tentar novamente um repasse falho ou em reconciliação, após verificar seu estado no Asaas.' });
            }
            const repasseAnterior = rowsRepasse[0];
            const novaReferencia = `freelink-projeto-${String(chamado.projeto_id).slice(0, 80)}-r${crypto.randomBytes(5).toString('hex')}`;
            repasseAuditoria = ` Tentativa anterior: referência ${repasseAnterior.referencia_externa}${repasseAnterior.asaas_transfer_id ? `, transferência ${repasseAnterior.asaas_transfer_id}` : ''}.`;
            await client.query(
                `UPDATE REPASSE_FREELANCER
                 SET status = 'PENDENTE', motivo_falha = NULL, tentativa_em = NULL,
                     asaas_transfer_id = NULL, referencia_externa = $2,
                     atualizado_em = CURRENT_TIMESTAMP
                 WHERE projeto_id = $1`,
                [String(chamado.projeto_id), novaReferencia]
            );
            await client.query(
                `UPDATE CUSTODIA_PROJETO
                 SET status = 'REPASSE_PENDENTE', atualizado_em = CURRENT_TIMESTAMP
                 WHERE projeto_id = $1`,
                [String(chamado.projeto_id)]
            );
            const { rows: rowsProj } = await client.query(
                'SELECT dados_json FROM PLATAFORMA_PROJETO WHERE id = $1 FOR UPDATE',
                [String(chamado.projeto_id)]
            );
            if (rowsProj.length) {
                const projeto = lerPerfil(rowsProj[0].dados_json);
                projeto.pagamentoStatus = 'REPASSE_PENDENTE';
                projeto.repasseStatus = 'PENDENTE';
                await client.query(
                    'UPDATE PLATAFORMA_PROJETO SET dados_json = $1, atualizado_em = CURRENT_TIMESTAMP WHERE id = $2',
                    [JSON.stringify(projeto), String(chamado.projeto_id)]
                );
            }
            repasseReenviado = true;
        } else if (chamado.projeto_id && acao === 'ESTORNAR_EMPRESA') {
            const { rows: rowsCust } = await client.query('SELECT * FROM CUSTODIA_PROJETO WHERE projeto_id = $1 FOR UPDATE', [String(chamado.projeto_id)]);
            if (!rowsCust.length || rowsCust[0].status !== 'EM_DISPUTA') {
                await client.query('ROLLBACK');
                return res.status(409).json({ erro: 'Só é possível estornar um projeto com disputa aberta.' });
            }
            if (rowsCust.length && ['EM_CUSTODIA', 'ENTREGUE', 'EM_DISPUTA'].includes(rowsCust[0].status)) {
                const cust = rowsCust[0];
                const valorEstorno = paymentGateway.arredondarMoeda(cust.valor_acordado || cust.valor_orcamento_retido || 0);
                await garantirCarteiraEmpresa(cust.empresa_id, client);
                await client.query(
                    `UPDATE CARTEIRA_EMPRESA
                     SET saldo_retido = GREATEST(0, saldo_retido - $1),
                         saldo_disponivel = saldo_disponivel + $1,
                         atualizado_em = CURRENT_TIMESTAMP
                     WHERE id_usuario = $2`,
                    [valorEstorno, cust.empresa_id]
                );
                await client.query(
                    `INSERT INTO CARTEIRA_TRANSACAO
                     (id_usuario, projeto_id, tipo, meio_pagamento, valor_base, taxa_plataforma, valor_total, status, detalhes_json)
                     VALUES ($1, $2, 'ESTORNO_DISPUTA', 'CARTEIRA_INTERNA', $3, 0, $3, 'CONCLUIDA', $4)`,
                    [cust.empresa_id, String(chamado.projeto_id), valorEstorno, JSON.stringify({ chamadoId: idChamado, resolucao: resolucaoTxt })]
                );
                await client.query(
                    `UPDATE CUSTODIA_PROJETO SET status = 'ESTORNADO', disputa_aberta = FALSE, atualizado_em = CURRENT_TIMESTAMP WHERE projeto_id = $1`,
                    [String(chamado.projeto_id)]
                );
                const { rows: rProj } = await client.query('SELECT dados_json FROM PLATAFORMA_PROJETO WHERE id = $1 FOR UPDATE', [String(chamado.projeto_id)]);
                if (rProj.length) {
                    const p = lerPerfil(rProj[0].dados_json);
                    p.statusContratacao = 'concluido';
                    p.entregaStatus = 'ESTORNADO';
                    p.pagamentoStatus = 'ESTORNADO';
                    await client.query('UPDATE PLATAFORMA_PROJETO SET dados_json = $1, atualizado_em = CURRENT_TIMESTAMP WHERE id = $2', [JSON.stringify(p), String(chamado.projeto_id)]);
                }
            }
        }

        const statusChamado = 'RESOLVIDO';
        const resolucaoChamado = resolucaoTxt || 'Chamado encerrado pela equipe FreeLink.';
        await client.query(
            `UPDATE SUPORTE_CHAMADO
             SET status = $2, resolucao = $3, atualizado_em = CURRENT_TIMESTAMP
             WHERE id_chamado = $1`,
            [idChamado, statusChamado, resolucaoChamado]
        );
        if (resolucaoTxt) {
            await client.query(
                `INSERT INTO SUPORTE_MENSAGEM (id_chamado, id_usuario, remetente_nome, remetente_papel, mensagem)
                 VALUES ($1, $2, 'Suporte FreeLink', 'SUPORTE_FREELINK', $3)`,
                [idChamado, usuario.id_usuario, `Resolução oficial: ${resolucaoTxt}`]
            );
        }

        await client.query('COMMIT');
        return res.json({ mensagem: 'Chamado encerrado com sucesso.' });
    } catch (erro) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Erro ao resolver chamado:', erro.message);
        if (/Asaas como provedor ativo|chave Pix válida/.test(erro.message)) {
            return res.status(409).json({ erro: erro.message });
        }
        return res.status(500).json({ erro: 'Erro ao resolver chamado.' });
    } finally {
        client.release();
    }
});

app.get('/api/suporte/anexos/:id', autenticar, async (req, res) => {
    const idAnexo = Number(req.params.id);
    if (!Number.isSafeInteger(idAnexo) || idAnexo < 1) return res.status(400).send('Anexo inválido');
    try {
        await inicializacaoTabelasExtra;
        const usuario = await carregarUsuarioReq(req.idUsuario);
        const { rows } = await db.query(
            `SELECT a.*, c.id_usuario_abertura, c.projeto_id
             FROM SUPORTE_ANEXO a
             JOIN SUPORTE_CHAMADO c ON c.id_chamado = a.id_chamado
             WHERE a.id_anexo = $1`,
            [idAnexo]
        );
        if (!rows.length) return res.status(404).send('Anexo não encontrado');
        const anexo = rows[0];
        if (!(await usuarioTemAcessoChamado(anexo, usuario))) {
            return res.status(403).send('Sem permissão');
        }
        res.setHeader('Content-Type', anexo.mime_type || 'image/png');
        res.setHeader('Cache-Control', 'private, max-age=3600');
        if (anexo.caminho_arquivo) {
            const caminho = path.join(SUPPORT_UPLOAD_DIR, path.basename(anexo.caminho_arquivo));
            if (fs.existsSync(caminho)) {
                return res.sendFile(caminho);
            }
        }
        if (anexo.dados_base64) {
            return res.send(Buffer.from(anexo.dados_base64, 'base64'));
        }
        return res.status(404).send('Arquivo não disponível');
    } catch (erro) {
        return res.status(500).send('Erro ao ler anexo');
    }
});

// ====================================================================
// CHAT DE CONVERSA REAL NO POSTGRESQL + TABELAS EXTRAS
// ====================================================================
async function garantirTabelasExtra() {
    const comandos = [
        `CREATE OR REPLACE FUNCTION atualizar_timestamp()
        RETURNS TRIGGER AS $$
        BEGIN
            NEW.atualizado_em = CURRENT_TIMESTAMP;
            RETURN NEW;
        END;
        $$ LANGUAGE plpgsql`,
        `CREATE TABLE IF NOT EXISTS PLATAFORMA_PROJETO (
            id VARCHAR(80) PRIMARY KEY,
            dados_json TEXT NOT NULL,
            criador_id VARCHAR(80),
            criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            atualizado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`,
        `ALTER TABLE PLATAFORMA_PROJETO ADD COLUMN IF NOT EXISTS criador_id VARCHAR(80)`,
        `ALTER TABLE USUARIO ADD COLUMN IF NOT EXISTS cnpj CHAR(14)`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_usuario_cnpj_unique ON USUARIO (cnpj) WHERE cnpj IS NOT NULL`,
        `CREATE TABLE IF NOT EXISTS ACORDO_PROJETO (
            projeto_id VARCHAR(80) PRIMARY KEY REFERENCES PLATAFORMA_PROJETO(id) ON DELETE CASCADE,
            criador_id INT NOT NULL REFERENCES USUARIO(id_usuario),
            freelancer_id INT NOT NULL REFERENCES USUARIO(id_usuario),
            escopo TEXT NOT NULL,
            valor_acordado NUMERIC(12,2) NOT NULL CHECK (valor_acordado > 0),
            prazo VARCHAR(160) NOT NULL,
            modalidade VARCHAR(12) NOT NULL CHECK (modalidade IN ('digital', 'presencial')),
            confirmado_criador_em TIMESTAMPTZ,
            confirmado_freelancer_em TIMESTAMPTZ,
            confirmado_execucao_criador_em TIMESTAMPTZ,
            confirmado_execucao_freelancer_em TIMESTAMPTZ,
            status_servico VARCHAR(32) NOT NULL DEFAULT 'em_negociacao'
                CONSTRAINT chk_acordo_status_servico
                CHECK (status_servico IN ('em_negociacao', 'em_andamento', 'aguardando_quitacao', 'quitado_concluido')),
            confirmou_servico_criador_em TIMESTAMPTZ,
            confirmou_servico_freelancer_em TIMESTAMPTZ,
            confirmou_quitacao_criador_em TIMESTAMPTZ,
            confirmou_quitacao_freelancer_em TIMESTAMPTZ,
            quitado_concluido_em TIMESTAMPTZ,
            status VARCHAR(32) NOT NULL DEFAULT 'AGUARDANDO_CONFIRMACOES'
                CHECK (status IN ('AGUARDANDO_CONFIRMACOES', 'ATIVO', 'EM_EXECUCAO', 'ENTREGA_REGISTRADA', 'CONCLUIDO')),
            criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            atualizado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `ALTER TABLE ACORDO_PROJETO ADD COLUMN IF NOT EXISTS status_servico VARCHAR(32) NOT NULL DEFAULT 'em_negociacao'`,
        `ALTER TABLE ACORDO_PROJETO ADD COLUMN IF NOT EXISTS confirmou_servico_criador_em TIMESTAMPTZ`,
        `ALTER TABLE ACORDO_PROJETO ADD COLUMN IF NOT EXISTS confirmou_servico_freelancer_em TIMESTAMPTZ`,
        `ALTER TABLE ACORDO_PROJETO ADD COLUMN IF NOT EXISTS confirmou_quitacao_criador_em TIMESTAMPTZ`,
        `ALTER TABLE ACORDO_PROJETO ADD COLUMN IF NOT EXISTS confirmou_quitacao_freelancer_em TIMESTAMPTZ`,
        `ALTER TABLE ACORDO_PROJETO ADD COLUMN IF NOT EXISTS quitado_concluido_em TIMESTAMPTZ`,
        `UPDATE ACORDO_PROJETO
            SET status_servico = CASE
                WHEN status IN ('CONCLUIDO', 'ENTREGA_REGISTRADA') THEN 'aguardando_quitacao'
                WHEN status = 'EM_EXECUCAO' THEN 'em_andamento'
                ELSE 'em_negociacao'
            END
            WHERE status_servico = 'em_negociacao' AND status IN ('CONCLUIDO', 'ENTREGA_REGISTRADA', 'EM_EXECUCAO')`,
        `DO $$
            BEGIN
                IF NOT EXISTS (
                    SELECT 1 FROM pg_constraint WHERE conname = 'chk_acordo_status_servico'
                ) THEN
                    ALTER TABLE ACORDO_PROJETO
                        ADD CONSTRAINT chk_acordo_status_servico
                        CHECK (status_servico IN ('em_negociacao', 'em_andamento', 'aguardando_quitacao', 'quitado_concluido'));
                END IF;
            END
        $$`,
        `CREATE TABLE IF NOT EXISTS ACORDO_ETAPA (
            id_etapa SERIAL PRIMARY KEY,
            projeto_id VARCHAR(80) NOT NULL REFERENCES ACORDO_PROJETO(projeto_id) ON DELETE CASCADE,
            usuario_id INT REFERENCES USUARIO(id_usuario) ON DELETE SET NULL,
            etapa VARCHAR(40) NOT NULL,
            descricao TEXT,
            criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE INDEX IF NOT EXISTS idx_acordo_etapa_projeto ON ACORDO_ETAPA (projeto_id, id_etapa)`,
        `CREATE TABLE IF NOT EXISTS ACORDO_PROPOSTA (
            id_proposta SERIAL PRIMARY KEY,
            projeto_id VARCHAR(80) NOT NULL REFERENCES PLATAFORMA_PROJETO(id) ON DELETE CASCADE,
            chat_id VARCHAR(120) NOT NULL,
            remetente_id INT NOT NULL REFERENCES USUARIO(id_usuario),
            destinatario_id INT NOT NULL REFERENCES USUARIO(id_usuario),
            escopo TEXT NOT NULL,
            valor NUMERIC(12,2) NOT NULL CHECK (valor > 0),
            prazo VARCHAR(160) NOT NULL,
            modalidade VARCHAR(12) NOT NULL CHECK (modalidade IN ('digital', 'presencial')),
            status VARCHAR(16) NOT NULL DEFAULT 'PENDENTE'
                CHECK (status IN ('PENDENTE', 'ACEITA', 'SUBSTITUIDA')),
            criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            atualizado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CHECK (remetente_id <> destinatario_id)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_acordo_proposta_chat ON ACORDO_PROPOSTA (chat_id, id_proposta)`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_acordo_proposta_pendente_chat
            ON ACORDO_PROPOSTA (chat_id) WHERE status = 'PENDENTE'`,
        `CREATE TABLE IF NOT EXISTS ACORDO_HISTORICO (
            id_historico SERIAL PRIMARY KEY,
            projeto_id VARCHAR(80) NOT NULL REFERENCES PLATAFORMA_PROJETO(id) ON DELETE CASCADE,
            usuario_id INT REFERENCES USUARIO(id_usuario) ON DELETE SET NULL,
            proposta_id INT REFERENCES ACORDO_PROPOSTA(id_proposta) ON DELETE SET NULL,
            evento VARCHAR(40) NOT NULL,
            descricao TEXT,
            escopo TEXT,
            valor NUMERIC(12,2),
            prazo VARCHAR(160),
            modalidade VARCHAR(12),
            status VARCHAR(32),
            status_servico VARCHAR(32),
            criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `ALTER TABLE ACORDO_HISTORICO ADD COLUMN IF NOT EXISTS status_servico VARCHAR(32)`,
        `CREATE INDEX IF NOT EXISTS idx_acordo_historico_projeto ON ACORDO_HISTORICO (projeto_id, id_historico)`,
        `UPDATE PLATAFORMA_PROJETO AS p
            SET criador_id = u.id_usuario::text
            FROM USUARIO AS u
            WHERE p.criador_id IS NULL
              AND (p.dados_json::jsonb ->> 'criadorId') IN (u.id_usuario::text, 'db_' || u.id_usuario::text)`,
        `DROP TRIGGER IF EXISTS trg_plataforma_projeto_atualizado_em ON PLATAFORMA_PROJETO`,
        `CREATE TRIGGER trg_plataforma_projeto_atualizado_em
            BEFORE UPDATE ON PLATAFORMA_PROJETO
            FOR EACH ROW
            EXECUTE FUNCTION atualizar_timestamp()`,
        `CREATE TABLE IF NOT EXISTS CHAT_SALA (
            id_sala VARCHAR(120) PRIMARY KEY,
            titulo VARCHAR(200),
            projeto_id VARCHAR(80),
            proposta_id VARCHAR(80),
            participante1_email VARCHAR(150),
            participante1_nome VARCHAR(150),
            participante2_email VARCHAR(150),
            participante2_nome VARCHAR(150),
            criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            atualizado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`,
        `DROP TRIGGER IF EXISTS trg_chat_sala_atualizado_em ON CHAT_SALA`,
        `CREATE TRIGGER trg_chat_sala_atualizado_em
            BEFORE UPDATE ON CHAT_SALA
            FOR EACH ROW
            EXECUTE FUNCTION atualizar_timestamp()`,
        `CREATE TABLE IF NOT EXISTS CHAT_MENSAGEM (
            id_mensagem SERIAL PRIMARY KEY,
            id_sala VARCHAR(120) NOT NULL,
            remetente_id VARCHAR(80),
            remetente_email VARCHAR(150),
            remetente_nome VARCHAR(150) NOT NULL,
            conteudo TEXT NOT NULL,
            criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
            resposta_para_id INTEGER REFERENCES CHAT_MENSAGEM(id_mensagem) ON DELETE SET NULL,
            editado_em TIMESTAMPTZ,
            apagado_em TIMESTAMPTZ
        )`,
        `ALTER TABLE CHAT_MENSAGEM ADD COLUMN IF NOT EXISTS resposta_para_id INTEGER REFERENCES CHAT_MENSAGEM(id_mensagem) ON DELETE SET NULL`,
        `ALTER TABLE CHAT_MENSAGEM ADD COLUMN IF NOT EXISTS editado_em TIMESTAMPTZ`,
        `ALTER TABLE CHAT_MENSAGEM ADD COLUMN IF NOT EXISTS apagado_em TIMESTAMPTZ`,
        `CREATE TABLE IF NOT EXISTS CHAT_PREFERENCIA_USUARIO (
            id_usuario INT NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
            id_sala VARCHAR(120) NOT NULL REFERENCES CHAT_SALA(id_sala) ON DELETE CASCADE,
            conversa_apagada_em TIMESTAMPTZ,
            PRIMARY KEY (id_usuario, id_sala)
        )`,
        `CREATE TABLE IF NOT EXISTS CHAT_MENSAGEM_OCULTA (
            id_usuario INT NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
            id_mensagem INTEGER NOT NULL REFERENCES CHAT_MENSAGEM(id_mensagem) ON DELETE CASCADE,
            ocultada_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (id_usuario, id_mensagem)
        )`,
        `DO $$
        DECLARE tipo_criado_em TEXT;
        BEGIN
            SELECT data_type INTO tipo_criado_em
            FROM information_schema.columns
            WHERE table_schema = current_schema()
              AND table_name = 'chat_mensagem'
              AND column_name = 'criado_em';
            IF tipo_criado_em = 'timestamp without time zone' THEN
                ALTER TABLE CHAT_MENSAGEM
                ALTER COLUMN criado_em TYPE TIMESTAMPTZ
                USING criado_em AT TIME ZONE current_setting('TIMEZONE');
            END IF;
        END $$`,
        `CREATE INDEX IF NOT EXISTS idx_chat_sala ON CHAT_MENSAGEM (id_sala, id_mensagem)`,
        `CREATE TABLE IF NOT EXISTS CARTEIRA_EMPRESA (
            id_carteira SERIAL PRIMARY KEY,
            id_usuario INT UNIQUE NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
            saldo_disponivel DECIMAL(12,2) NOT NULL DEFAULT 0.00 CHECK (saldo_disponivel >= 0),
            saldo_retido DECIMAL(12,2) NOT NULL DEFAULT 0.00 CHECK (saldo_retido >= 0),
            total_aportado_base DECIMAL(12,2) NOT NULL DEFAULT 0.00,
            total_taxas_pagas DECIMAL(12,2) NOT NULL DEFAULT 0.00,
            atualizado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS CARTEIRA_TRANSACAO (
            id_transacao SERIAL PRIMARY KEY,
            id_usuario INT NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
            projeto_id VARCHAR(80),
            tipo VARCHAR(40) NOT NULL CHECK (tipo IN (
                'DEPOSITO', 'RETENCAO_PROJETO', 'AJUSTE_PROJETO_RETORNO',
                'AJUSTE_PROJETO_ADICIONAL', 'LIBERACAO_FREELANCER',
                'LIBERACAO_AUTOMATICA_7_DIAS', 'ESTORNO_PROJETO', 'ESTORNO_DISPUTA'
            )),
            meio_pagamento VARCHAR(40),
            valor_base DECIMAL(12,2) NOT NULL DEFAULT 0.00,
            taxa_plataforma DECIMAL(12,2) NOT NULL DEFAULT 0.00,
            valor_total DECIMAL(12,2) NOT NULL DEFAULT 0.00,
            status VARCHAR(30) NOT NULL DEFAULT 'CONCLUIDA',
            referencia_externa VARCHAR(120),
            detalhes_json TEXT,
            criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE INDEX IF NOT EXISTS idx_carteira_transacao_usuario ON CARTEIRA_TRANSACAO (id_usuario, id_transacao DESC)`,
        `CREATE TABLE IF NOT EXISTS RECEITA_PLATAFORMA (
            id_receita SERIAL PRIMARY KEY,
            id_usuario_empresa INT NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
            id_transacao INT REFERENCES CARTEIRA_TRANSACAO(id_transacao) ON DELETE SET NULL,
            projeto_id VARCHAR(80),
            valor_base DECIMAL(12,2) NOT NULL,
            percentual_taxa DECIMAL(5,2) NOT NULL DEFAULT 20.00,
            valor_taxa DECIMAL(12,2) NOT NULL,
            meio_pagamento VARCHAR(40),
            criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS CUSTODIA_PROJETO (
            projeto_id VARCHAR(80) PRIMARY KEY,
            empresa_id INT NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
            freelancer_id INT REFERENCES USUARIO(id_usuario) ON DELETE SET NULL,
            proposta_id VARCHAR(80),
            valor_orcamento_retido DECIMAL(12,2) NOT NULL DEFAULT 0.00,
            valor_acordado DECIMAL(12,2) NOT NULL DEFAULT 0.00,
            status VARCHAR(30) NOT NULL DEFAULT 'ORCAMENTO_RETIDO' CHECK (status IN (
                'ORCAMENTO_RETIDO', 'EM_CUSTODIA', 'ENTREGUE', 'EM_DISPUTA',
                'REPASSE_PENDENTE', 'REPASSE_FALHOU', 'LIBERADO', 'ESTORNADO'
            )),
            nota_entrega TEXT,
            link_entrega VARCHAR(500),
            entregue_em TIMESTAMPTZ,
            prazo_aprovacao_em TIMESTAMPTZ,
            disputa_aberta BOOLEAN NOT NULL DEFAULT FALSE,
            disputa_chamado_id INT,
            liberado_em TIMESTAMPTZ,
            tipo_liberacao VARCHAR(40),
            dados_bancarios_snapshot TEXT,
            atualizado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
        )`,
        `ALTER TABLE CUSTODIA_PROJETO DROP CONSTRAINT IF EXISTS custodia_projeto_status_check`,
        `ALTER TABLE CUSTODIA_PROJETO ADD CONSTRAINT custodia_projeto_status_check CHECK (status IN (
            'ORCAMENTO_RETIDO', 'EM_CUSTODIA', 'ENTREGUE', 'EM_DISPUTA',
            'REPASSE_PENDENTE', 'REPASSE_FALHOU', 'LIBERADO', 'ESTORNADO'
        ))`,
        `CREATE INDEX IF NOT EXISTS idx_custodia_prazo ON CUSTODIA_PROJETO (status, disputa_aberta, prazo_aprovacao_em)`,
        `CREATE TABLE IF NOT EXISTS REPASSE_FREELANCER (
            projeto_id VARCHAR(80) PRIMARY KEY REFERENCES CUSTODIA_PROJETO(projeto_id) ON DELETE CASCADE,
            freelancer_id INT NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
            valor DECIMAL(12,2) NOT NULL CHECK (valor > 0),
            status VARCHAR(24) NOT NULL DEFAULT 'PENDENTE' CHECK (status IN (
                'PENDENTE', 'ENVIANDO', 'PROCESSANDO', 'CONCLUIDO', 'FALHOU', 'RECONCILIAR'
            )),
            asaas_transfer_id VARCHAR(80) UNIQUE,
            referencia_externa VARCHAR(120) NOT NULL UNIQUE,
            dados_bancarios_snapshot TEXT NOT NULL,
            motivo_falha TEXT,
            comprovante_url TEXT,
            tentativa_em TIMESTAMPTZ,
            criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
            atualizado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS ASAAS_EVENTO_PROCESSADO (
            evento_id VARCHAR(180) PRIMARY KEY,
            processado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS DADOS_BANCARIOS (
            id_dados_bancarios SERIAL PRIMARY KEY,
            id_usuario INT UNIQUE NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
            titular_nome VARCHAR(150) NOT NULL,
            titular_documento VARCHAR(20) NOT NULL,
            banco VARCHAR(100) NOT NULL,
            tipo_conta VARCHAR(30) NOT NULL,
            agencia VARCHAR(20),
            conta VARCHAR(30),
            pix_tipo VARCHAR(30),
            pix_chave VARCHAR(150) NOT NULL,
            atualizado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS SUPORTE_CHAMADO (
            id_chamado SERIAL PRIMARY KEY,
            id_usuario_abertura INT NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
            tipo_usuario_abertura VARCHAR(20) NOT NULL,
            projeto_id VARCHAR(80),
            categoria VARCHAR(80) NOT NULL,
            assunto VARCHAR(200) NOT NULL,
            descricao TEXT NOT NULL,
            status VARCHAR(30) NOT NULL DEFAULT 'ABERTO' CHECK (status IN ('ABERTO', 'EM_ANALISE', 'RESOLVIDO', 'ENCERRADO')),
            resolucao TEXT,
            criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
            atualizado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE INDEX IF NOT EXISTS idx_suporte_chamado_usuario ON SUPORTE_CHAMADO (id_usuario_abertura, id_chamado DESC)`,
        `CREATE TABLE IF NOT EXISTS SUPORTE_MENSAGEM (
            id_mensagem SERIAL PRIMARY KEY,
            id_chamado INT NOT NULL REFERENCES SUPORTE_CHAMADO(id_chamado) ON DELETE CASCADE,
            id_usuario INT REFERENCES USUARIO(id_usuario) ON DELETE SET NULL,
            remetente_nome VARCHAR(150) NOT NULL,
            remetente_papel VARCHAR(30) NOT NULL,
            mensagem TEXT NOT NULL,
            criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS SUPORTE_ANEXO (
            id_anexo SERIAL PRIMARY KEY,
            id_chamado INT NOT NULL REFERENCES SUPORTE_CHAMADO(id_chamado) ON DELETE CASCADE,
            id_mensagem INT REFERENCES SUPORTE_MENSAGEM(id_mensagem) ON DELETE CASCADE,
            id_usuario INT NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
            nome_arquivo VARCHAR(255) NOT NULL,
            mime_type VARCHAR(80) NOT NULL,
            tamanho_bytes INT NOT NULL,
            caminho_arquivo VARCHAR(255),
            dados_base64 TEXT,
            criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS AVALIACAO_PLATAFORMA (
            id_avaliacao VARCHAR(80) PRIMARY KEY,
            projeto_id VARCHAR(80) NOT NULL,
            projeto_titulo VARCHAR(200),
            avaliador_id INT REFERENCES USUARIO(id_usuario) ON DELETE SET NULL,
            avaliador_nome VARCHAR(150) NOT NULL,
            avaliado_id INT REFERENCES USUARIO(id_usuario) ON DELETE SET NULL,
            avaliado_email VARCHAR(150),
            papel_avaliador VARCHAR(20) NOT NULL CHECK (papel_avaliador IN ('contratante', 'freelancer')),
            estrelas SMALLINT NOT NULL CHECK (estrelas >= 1 AND estrelas <= 5),
            comentario TEXT NOT NULL,
            tags_json TEXT,
            criado_em TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE INDEX IF NOT EXISTS idx_avaliacao_avaliado ON AVALIACAO_PLATAFORMA (avaliado_id, avaliado_email)`,
        `CREATE TABLE IF NOT EXISTS USUARIO_REDEFINICAO_SENHA (
            id_usuario INT PRIMARY KEY REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
            token_hash CHAR(64) UNIQUE NOT NULL,
            expira_em TIMESTAMPTZ NOT NULL,
            criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS PROJETO_LISTA_OCULTA (
            usuario_id INT NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
            projeto_id VARCHAR(80) NOT NULL REFERENCES PLATAFORMA_PROJETO(id) ON DELETE CASCADE,
            papel VARCHAR(16) NOT NULL CHECK (papel IN ('publicado', 'candidatura')),
            oculto_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (usuario_id, projeto_id, papel)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_projeto_lista_oculta_usuario
            ON PROJETO_LISTA_OCULTA (usuario_id, oculto_em DESC)`,
        `CREATE TABLE IF NOT EXISTS PORTFOLIO_ITEM (
            id_portfolio BIGSERIAL PRIMARY KEY,
            usuario_id INT NOT NULL REFERENCES USUARIO(id_usuario) ON DELETE CASCADE,
            projeto_id VARCHAR(80) REFERENCES PLATAFORMA_PROJETO(id) ON DELETE SET NULL,
            titulo VARCHAR(200) NOT NULL,
            descricao TEXT NOT NULL,
            modalidade VARCHAR(12) NOT NULL CHECK (modalidade IN ('digital', 'presencial')),
            link VARCHAR(500),
            observacao TEXT,
            criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE (usuario_id, projeto_id)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_portfolio_item_usuario
            ON PORTFOLIO_ITEM (usuario_id, criado_em DESC)`
    ];
    for (const sql of comandos) {
        try {
            await db.query(sql);
        } catch (err) {
            console.error('Erro ao criar tabela/trigger auxiliar:', err.message);
            throw err;
        }
    }
    await semearUsuariosDemo();
}

async function semearUsuariosDemo() {
    const demos = [
        {
            nome: 'Lucas Desenvolvedor',
            email: 'lucas@freelink.com',
            senha: '123456',
            tipo: 'FREELANCER',
            perfil: {
                nome: 'Lucas Desenvolvedor',
                especialidade: 'Desenvolvedor Front-End & UI/UX',
                localizacao: 'São Paulo - SP (Remoto)',
                valorDiaria: '400,00',
                disponibilidade: '30-40 horas/semana',
                tempoResposta: '< 1 hora',
                bio: 'Desenvolvedor Front-End especializado na criação de interfaces web modernas, responsivas e de alta conversão.',
                habilidades: 'HTML5, CSS3, JavaScript Vanilla, UI/UX Design, Figma, Mobile First, Performance Web, Git',
                experienciaTexto: 'Engenheiro Front-End Pleno\nTechLabs Soluções\n2022 - Atual\nDesenvolvimento de interfaces SaaS e landing pages com foco em Core Web Vitals.',
                portfolioTexto: 'Plataforma SaaS de Gestão Financeira\nDashboard moderna desenvolvida com foco em alta usabilidade e performance.\nHTML5, CSS3, JavaScript, Charts',
                avaliacoes: [
                    {
                        id: 'aval_seed_1',
                        autor: 'TechStart Soluções',
                        projeto: 'Desenvolvimento de Landing Page',
                        estrelas: 5,
                        comentario: 'Excelente profissional! Entregou antes do prazo com fidelidade visual perfeita e código extremamente limpo.',
                        tags: ['Pontualidade', 'Qualidade Técnica', 'Comunicação Clara'],
                        data: 'Há 2 semanas'
                    },
                    {
                        id: 'aval_seed_2',
                        autor: 'Studio Criativo Digital',
                        projeto: 'Interface Web Responsiva',
                        estrelas: 5,
                        comentario: 'Muito prestativo, comunicação ágil e trabalho impecável. Recomendo com certeza!',
                        tags: ['Proatividade', 'Qualidade Técnica', 'Recomendo'],
                        data: 'Há 1 mês'
                    }
                ]
            }
        },
        {
            nome: 'Aluno TCC FreeLink',
            email: 'aluno@freelink.com',
            senha: '123456',
            tipo: 'FREELANCER',
            perfil: {
                nome: 'Aluno TCC FreeLink',
                especialidade: 'Desenvolvedor Full Stack & Mobile',
                localizacao: 'Brasil (Remoto)',
                valorDiaria: '350,00',
                disponibilidade: '20-30 horas/semana',
                tempoResposta: '< 2 horas',
                bio: 'Estudante e entusiasta de tecnologia focado em desenvolvimento web moderno, modular e acessível.',
                habilidades: 'HTML5, CSS3, JavaScript, Node.js, Banco de Dados, Git, APIs REST',
                experienciaTexto: 'Desenvolvedor de Software Freelancer\nAutônomo\n2023 - Atual\nDesenvolvimento de projetos acadêmicos e soluções web sob medida.',
                portfolioTexto: 'Portal de Vagas e Marketplace Freelance\nSistema web completo desenvolvido com Vanilla JS e PostgreSQL.\nHTML5, CSS3, JavaScript, Node.js',
                avaliacoes: [
                    {
                        id: 'aval_seed_3',
                        autor: 'E-commerce Bem Estar',
                        projeto: 'Otimização de Página Web',
                        estrelas: 5,
                        comentario: 'Excelente dedicação e pontualidade na entrega dos entregáveis.',
                        tags: ['Pontualidade', 'Comprometimento'],
                        data: 'Há 3 semanas'
                    }
                ]
            }
        },
        {
            nome: 'Admin FreeLink',
            email: 'admin@freelink.com',
            senha: 'admin',
            tipo: 'CLIENTE',
            perfil: {
                nome: 'Admin FreeLink',
                empresa: 'FreeLink Intermediação',
                razaoSocial: 'FreeLink Tecnologia e Intermediação Ltda.',
                tipoPessoa: 'PJ',
                setor: 'Plataforma & Mediação Digital',
                porte: 'Pequena (10 a 49 func.)',
                orcamentoMedio: 'R$ 2.000 a R$ 5.000',
                responsavel: 'Equipe Administrativa FreeLink',
                cargoResponsavel: 'Administrador da Plataforma',
                especialidade: 'Empresa · Plataforma & Mediação Digital',
                localizacao: 'São Paulo - SP',
                modeloTrabalho: 'Remoto / Híbrido',
                sobreEmpresa: 'Equipe gestora e mediadora da plataforma FreeLink, garantindo segurança nas contratações e mediação imparcial.',
                bio: 'Equipe gestora e mediadora da plataforma FreeLink, garantindo segurança nas contratações e mediação imparcial.',
                servicosContratados: 'Desenvolvimento Web, Segurança da Informação, Suporte Técnico, Design UI/UX'
            }
        },
        {
            nome: 'TechStart Soluções',
            email: 'contato@techstart.com',
            senha: '123456',
            tipo: 'CLIENTE',
            perfil: {
                nome: 'TechStart Soluções',
                empresa: 'TechStart Soluções',
                razaoSocial: 'TechStart Soluções Digitais Ltda.',
                tipoPessoa: 'PJ',
                setor: 'Tecnologia & SaaS',
                porte: 'Pequena (10 a 49 func.)',
                orcamentoMedio: 'R$ 2.000 a R$ 5.000',
                responsavel: 'Mariana Costa',
                cargoResponsavel: 'Head de Produto',
                dataFundacao: '2021-04-12',
                telefoneComercial: '(11) 3456-7890',
                site: 'https://techstart.com.br',
                modeloTrabalho: 'Remoto',
                especialidade: 'Empresa · Tecnologia & SaaS',
                localizacao: 'São Paulo - SP',
                sobreEmpresa: 'Startup em rápido crescimento focada em soluções SaaS e inteligência digital para pequenas e médias empresas.',
                bio: 'Startup em rápido crescimento focada em soluções SaaS e inteligência digital para pequenas e médias empresas.',
                servicosContratados: 'Desenvolvimento Front-End, UI/UX Design, Copywriting, Integração de APIs',
                avaliacoes: [
                    {
                        id: 'aval_seed_4',
                        autor: 'Lucas Desenvolvedor',
                        projeto: 'Landing Page Responsiva',
                        estrelas: 5,
                        comentario: 'Cliente nota 10! Briefing detalhado, comunicação clara e suporte excelente durante o desenvolvimento.',
                        tags: ['Briefing Claro', 'Pagamento Pontual', 'Boa Comunicação'],
                        data: 'Há 1 semana'
                    }
                ]
            }
        }
    ];

    for (const d of demos) {
        try {
            const { rows } = await db.query('SELECT id_usuario, perfil_json FROM USUARIO WHERE LOWER(email) = $1', [d.email]);
            if (rows && rows.length > 0) {
                const perfilAtual = lerPerfil(rows[0].perfil_json);
                const avaliacoesSeed = Array.isArray(d.perfil.avaliacoes) ? d.perfil.avaliacoes : [];
                const avaliacoesAtuais = Array.isArray(perfilAtual.avaliacoes) ? perfilAtual.avaliacoes : [];
                if (avaliacoesSeed.length && !avaliacoesAtuais.length) {
                    const { rows: avaliacoesBanco } = await db.query(
                        `SELECT id_avaliacao FROM AVALIACAO_PLATAFORMA
                         WHERE avaliado_id = $1 OR LOWER(avaliado_email) = $2
                         LIMIT 1`,
                        [rows[0].id_usuario, d.email]
                    );
                    if (!avaliacoesBanco.length) {
                        perfilAtual.avaliacoes = avaliacoesSeed;
                        await db.query(
                            'UPDATE USUARIO SET perfil_json = $1 WHERE id_usuario = $2',
                            [JSON.stringify(perfilAtual), rows[0].id_usuario]
                        );
                    }
                }
                continue;
            }
            const senhaHash = hashSenha(d.senha);
            await db.query(
                'INSERT INTO USUARIO (nome, email, senha, tipo_usuario, biografia, perfil_json) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (email) DO NOTHING',
                [d.nome, d.email, senhaHash, d.tipo, d.perfil.bio, JSON.stringify(d.perfil)]
            );
        } catch (err) {
            console.error('Erro ao semear usuário demo:', err.message);
        }
    }
}
const inicializacaoTabelasExtra = garantirTabelasExtra();

function formatarMsgChat(m) {
    const d = m.criado_em ? new Date(m.criado_em) : null;
    const instanteValido = d && Number.isFinite(d.getTime()) ? d : null;
    return {
        id: m.id_mensagem,
        remetenteId: m.remetente_id,
        remetenteEmail: m.remetente_email || '',
        remetenteNome: m.remetente_nome,
        texto: m.apagado_em ? 'Mensagem apagada' : m.conteudo,
        dataHora: instanteValido
            ? instanteValido.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' })
            : '',
        criadoEm: instanteValido ? instanteValido.toISOString() : null,
        respostaPara: m.resposta_para_id ? {
            id: m.resposta_para_id,
            remetenteNome: m.resposta_para_remetente_nome || 'Mensagem',
            texto: m.resposta_para_apagada_em ? 'Mensagem apagada' : (m.resposta_para_conteudo || '')
        } : null,
        editado: Boolean(m.editado_em),
        apagada: Boolean(m.apagado_em)
    };
}

async function usuarioParticipaNaSala(idSala, idUsuario) {
    const { rows } = await db.query(
        `SELECT 1
         FROM CHAT_SALA s
         JOIN USUARIO u ON u.id_usuario = $2
         WHERE s.id_sala = $1
           AND (LOWER(s.participante1_email) = LOWER(u.email)
             OR LOWER(s.participante2_email) = LOWER(u.email))`,
        [idSala, idUsuario]
    );
    return rows.length > 0;
}

// Lista conversas do usuário autenticado
app.get('/api/chats', autenticar, async (req, res) => {
    try {
        await inicializacaoTabelasExtra;
        const { rows: rowsU } = await db.query('SELECT email FROM USUARIO WHERE id_usuario = $1', [req.idUsuario]);
        if (!rowsU.length) return res.status(401).json({ erro: 'Usuário inválido' });
        const email = String(rowsU[0].email || '').toLowerCase();
        const sql = `
            SELECT * FROM (
                SELECT s.*,
                       (SELECT m.id_mensagem FROM CHAT_MENSAGEM m
                        WHERE m.id_sala = s.id_sala
                          AND NOT EXISTS (SELECT 1 FROM CHAT_MENSAGEM_OCULTA o WHERE o.id_mensagem = m.id_mensagem AND o.id_usuario = $2)
                        ORDER BY m.id_mensagem DESC LIMIT 1) AS ultimo_id_mensagem,
                       (SELECT m.conteudo FROM CHAT_MENSAGEM m
                        WHERE m.id_sala = s.id_sala
                          AND NOT EXISTS (SELECT 1 FROM CHAT_MENSAGEM_OCULTA o WHERE o.id_mensagem = m.id_mensagem AND o.id_usuario = $2)
                        ORDER BY m.id_mensagem DESC LIMIT 1) AS ultima_mensagem,
                       (SELECT m.remetente_nome FROM CHAT_MENSAGEM m
                        WHERE m.id_sala = s.id_sala
                          AND NOT EXISTS (SELECT 1 FROM CHAT_MENSAGEM_OCULTA o WHERE o.id_mensagem = m.id_mensagem AND o.id_usuario = $2)
                        ORDER BY m.id_mensagem DESC LIMIT 1) AS ultimo_remetente,
                       (SELECT m.remetente_email FROM CHAT_MENSAGEM m
                        WHERE m.id_sala = s.id_sala
                          AND NOT EXISTS (SELECT 1 FROM CHAT_MENSAGEM_OCULTA o WHERE o.id_mensagem = m.id_mensagem AND o.id_usuario = $2)
                        ORDER BY m.id_mensagem DESC LIMIT 1) AS ultimo_remetente_email,
                       (SELECT m.criado_em FROM CHAT_MENSAGEM m
                        WHERE m.id_sala = s.id_sala
                          AND NOT EXISTS (SELECT 1 FROM CHAT_MENSAGEM_OCULTA o WHERE o.id_mensagem = m.id_mensagem AND o.id_usuario = $2)
                        ORDER BY m.id_mensagem DESC LIMIT 1) AS ultima_data
                FROM CHAT_SALA s
                WHERE (LOWER(s.participante1_email) = $1 OR LOWER(s.participante2_email) = $1)
                  AND NOT EXISTS (
                      SELECT 1 FROM CHAT_PREFERENCIA_USUARIO p
                      WHERE p.id_usuario = $2 AND p.id_sala = s.id_sala AND p.conversa_apagada_em IS NOT NULL
                  )
            ) AS conversas
            ORDER BY COALESCE(conversas.ultima_data, conversas.atualizado_em) DESC
        `;
        const { rows: salas } = await db.query(sql, [email, req.idUsuario]);
        res.json({ chats: salas });
    } catch (erro) {
        console.error('Erro ao buscar conversas:', erro.message);
        return res.status(500).json({ erro: 'Erro ao buscar conversas' });
    }
});

app.delete('/api/chats/:chatId', autenticar, async (req, res) => {
    const chatId = String(req.params.chatId || '').slice(0, 120);
    if (!chatId) return res.status(400).json({ erro: 'Identificador da conversa inválido.' });

    try {
        await inicializacaoTabelasExtra;
        if (!(await usuarioParticipaNaSala(chatId, req.idUsuario))) {
            return res.status(404).json({ erro: 'Conversa não encontrada.' });
        }
        await db.query(
            `INSERT INTO CHAT_PREFERENCIA_USUARIO (id_usuario, id_sala, conversa_apagada_em)
             VALUES ($1, $2, CURRENT_TIMESTAMP)
             ON CONFLICT (id_usuario, id_sala)
             DO UPDATE SET conversa_apagada_em = CURRENT_TIMESTAMP`,
            [req.idUsuario, chatId]
        );
        return res.json({ ok: true });
    } catch (erro) {
        console.error('Erro ao apagar conversa do chat:', erro.message);
        return res.status(500).json({ erro: 'Não foi possível apagar a conversa.' });
    }
});

// Abre ou cria uma sala de chat e retorna suas mensagens
app.post('/api/chats/abrir', autenticar, async (req, res) => {
    const { idSala, titulo, projetoId, propostaId, outroEmail, outroNome, mensagemSistema, mensagemBot } = req.body || {};
    if (!idSala) return res.status(400).json({ erro: 'idSala obrigatório' });
    if ([mensagemSistema, mensagemBot].some(texto => texto && contemConteudoProibidoChat(texto))) {
        return res.status(400).json({ erro: 'A mensagem contém termos impróprios. Revise o texto antes de enviar.' });
    }
    const salaId = String(idSala).slice(0, 120);
    const isSalaBot = salaId.startsWith('bot_');

    try {
        await inicializacaoTabelasExtra;
        const { rows: rowsU } = await db.query('SELECT id_usuario, nome, email, perfil_json FROM USUARIO WHERE id_usuario = $1', [req.idUsuario]);
        if (!rowsU.length) return res.status(401).json({ erro: 'Usuário inválido' });
        const eu = rowsU[0];
        const meuPerfil = lerPerfil(eu.perfil_json);
        const meuNome = meuPerfil.nome || eu.nome;
        const meuEmail = String(eu.email || '').toLowerCase();
        const emailOutro = isSalaBot ? 'bot@freelink.com' : String(outroEmail || '').trim().toLowerCase();
        const nomeOutro = isSalaBot ? 'Assistente FreeLink' : String(outroNome || '').slice(0, 150);
        const tituloSala = String(titulo || (isSalaBot ? 'Assistente de Perfil' : 'Conversa FreeLink')).slice(0, 200);

        const { rows: rowsSala } = await db.query('SELECT * FROM CHAT_SALA WHERE id_sala = $1', [salaId]);

        if (!rowsSala.length) {
            const sqlInsert = `
                INSERT INTO CHAT_SALA (id_sala, titulo, projeto_id, proposta_id, participante1_email, participante1_nome, participante2_email, participante2_nome)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                ON CONFLICT (id_sala) DO NOTHING
            `;
            await db.query(
                sqlInsert,
                [salaId, tituloSala, projetoId ? String(projetoId).slice(0, 80) : null, propostaId ? String(propostaId).slice(0, 80) : null, meuEmail, meuNome, emailOutro, nomeOutro]
            );
        } else {
            const atual = rowsSala[0];
            let p1Email = String(atual.participante1_email || '').toLowerCase();
            let p1Nome = atual.participante1_nome || '';
            let p2Email = String(atual.participante2_email || '').toLowerCase();
            let p2Nome = atual.participante2_nome || '';

            if (p1Email === meuEmail) {
                p1Nome = meuNome || p1Nome;
                if (!p2Email && emailOutro && emailOutro !== meuEmail) p2Email = emailOutro;
                if (!p2Nome && nomeOutro) p2Nome = nomeOutro;
            } else if (p2Email === meuEmail) {
                p2Nome = meuNome || p2Nome;
                if (!p1Email && emailOutro && emailOutro !== meuEmail) p1Email = emailOutro;
                if (!p1Nome && nomeOutro) p1Nome = nomeOutro;
            } else if (!p1Email) {
                p1Email = meuEmail;
                p1Nome = meuNome;
            } else if (!p2Email) {
                p2Email = meuEmail;
                p2Nome = meuNome;
            }

            await db.query(
                "UPDATE CHAT_SALA SET titulo = COALESCE(NULLIF($1, ''), titulo), participante1_email = $2, participante1_nome = $3, participante2_email = $4, participante2_nome = $5, atualizado_em = CURRENT_TIMESTAMP WHERE id_sala = $6",
                [titulo ? tituloSala : '', p1Email, p1Nome, p2Email, p2Nome, salaId]
            );
        }

        if (!(await usuarioParticipaNaSala(salaId, req.idUsuario))) {
            return res.status(403).json({ erro: 'Você não participa desta conversa.' });
        }
        await db.query(
            `INSERT INTO CHAT_PREFERENCIA_USUARIO (id_usuario, id_sala, conversa_apagada_em)
             VALUES ($1, $2, NULL)
             ON CONFLICT (id_usuario, id_sala)
             DO UPDATE SET conversa_apagada_em = NULL`,
            [req.idUsuario, salaId]
        );

        const { rows: msgs } = await db.query(
            `SELECT m.*, r.remetente_nome AS resposta_para_remetente_nome,
                    r.conteudo AS resposta_para_conteudo, r.apagado_em AS resposta_para_apagada_em
             FROM CHAT_MENSAGEM m
             LEFT JOIN CHAT_MENSAGEM r
               ON r.id_mensagem = m.resposta_para_id
              AND NOT EXISTS (SELECT 1 FROM CHAT_MENSAGEM_OCULTA o WHERE o.id_mensagem = r.id_mensagem AND o.id_usuario = $2)
             WHERE m.id_sala = $1
               AND NOT EXISTS (SELECT 1 FROM CHAT_MENSAGEM_OCULTA o WHERE o.id_mensagem = m.id_mensagem AND o.id_usuario = $2)
             ORDER BY m.id_mensagem ASC`,
            [salaId, req.idUsuario]
        );
        const textoInicial = mensagemBot || mensagemSistema;
        if (msgs.length === 0 && textoInicial) {
            const { rows: mensagensExistentes } = await db.query(
                'SELECT 1 FROM CHAT_MENSAGEM WHERE id_sala = $1 LIMIT 1',
                [salaId]
            );
            if (!mensagensExistentes.length) {
                const remId = mensagemBot ? 'bot' : 'sistema';
                const remEmail = mensagemBot ? 'bot@freelink.com' : '';
                const remNome = mensagemBot ? 'Assistente FreeLink' : 'FreeLink';
                try {
                    const resSys = await db.query(
                        'INSERT INTO CHAT_MENSAGEM (id_sala, remetente_id, remetente_email, remetente_nome, conteudo) VALUES ($1, $2, $3, $4, $5) RETURNING *',
                        [salaId, remId, remEmail, remNome, String(textoInicial)]
                    );
                    return res.json({
                        mensagens: [formatarMsgChat(resSys.rows[0])]
                    });
                } catch (erroSys) {
                    return res.json({ mensagens: [] });
                }
            }
        }
        return res.json({ mensagens: msgs.map(formatarMsgChat) });
    } catch (erro) {
        return res.status(500).json({ erro: 'Erro ao abrir sala de chat' });
    }
});

// Busca mensagens de uma sala (para atualização em tempo real / polling)
app.get('/api/chats/:chatId/mensagens', autenticar, async (req, res) => {
    const chatId = String(req.params.chatId || '');
    const aposId = Number(req.query.apos || 0);
    const sql = aposId > 0
        ? `SELECT m.*, r.remetente_nome AS resposta_para_remetente_nome,
                  r.conteudo AS resposta_para_conteudo, r.apagado_em AS resposta_para_apagada_em
           FROM CHAT_MENSAGEM m
           LEFT JOIN CHAT_MENSAGEM r
             ON r.id_mensagem = m.resposta_para_id
            AND NOT EXISTS (SELECT 1 FROM CHAT_MENSAGEM_OCULTA o WHERE o.id_mensagem = r.id_mensagem AND o.id_usuario = $3)
           WHERE m.id_sala = $1 AND m.id_mensagem > $2
             AND NOT EXISTS (SELECT 1 FROM CHAT_MENSAGEM_OCULTA o WHERE o.id_mensagem = m.id_mensagem AND o.id_usuario = $3)
           ORDER BY m.id_mensagem ASC`
        : `SELECT m.*, r.remetente_nome AS resposta_para_remetente_nome,
                  r.conteudo AS resposta_para_conteudo, r.apagado_em AS resposta_para_apagada_em
           FROM CHAT_MENSAGEM m
           LEFT JOIN CHAT_MENSAGEM r
             ON r.id_mensagem = m.resposta_para_id
            AND NOT EXISTS (SELECT 1 FROM CHAT_MENSAGEM_OCULTA o WHERE o.id_mensagem = r.id_mensagem AND o.id_usuario = $2)
           WHERE m.id_sala = $1
             AND NOT EXISTS (SELECT 1 FROM CHAT_MENSAGEM_OCULTA o WHERE o.id_mensagem = m.id_mensagem AND o.id_usuario = $2)
           ORDER BY m.id_mensagem ASC`;
    const params = aposId > 0 ? [chatId, aposId, req.idUsuario] : [chatId, req.idUsuario];

    try {
        await inicializacaoTabelasExtra;
        if (!(await usuarioParticipaNaSala(chatId, req.idUsuario))) {
            return res.status(403).json({ erro: 'Você não participa desta conversa.' });
        }
        const { rows: msgs } = await db.query(sql, params);
        res.json({ mensagens: msgs.map(formatarMsgChat) });
    } catch (erro) {
        return res.status(500).json({ erro: 'Erro ao buscar mensagens' });
    }
});

// Envia uma nova mensagem real na sala
app.post('/api/chats/:chatId/mensagens', autenticar, async (req, res) => {
    const chatId = String(req.params.chatId || '').slice(0, 120);
    const { texto, sistema, bot, titulo, projetoId, propostaId, outroEmail, outroNome, respostaParaId } = req.body || {};
    const conteudo = String(texto || '').trim();
    if (!conteudo) return res.status(400).json({ erro: 'Mensagem vazia' });
    if (contemConteudoProibidoChat(conteudo)) {
        return res.status(400).json({ erro: 'A mensagem contém termos impróprios. Revise o texto antes de enviar.' });
    }
    const idResposta = respostaParaId == null || respostaParaId === '' ? null : Number(respostaParaId);
    if (idResposta !== null && (!Number.isSafeInteger(idResposta) || idResposta < 1)) {
        return res.status(400).json({ erro: 'Mensagem respondida inválida' });
    }
    const isMsgBot = Boolean(bot && chatId.startsWith('bot_'));

    try {
        await inicializacaoTabelasExtra;
        const { rows: rowsU } = await db.query('SELECT id_usuario, nome, email, perfil_json FROM USUARIO WHERE id_usuario = $1', [req.idUsuario]);
        if (!rowsU.length) return res.status(401).json({ erro: 'Usuário inválido' });
        const eu = rowsU[0];
        const meuPerfil = lerPerfil(eu.perfil_json);
        const meuNome = meuPerfil.nome || eu.nome;
        const meuEmail = String(eu.email || '').toLowerCase();
        const remetenteId = isMsgBot ? 'bot' : (sistema ? 'sistema' : ('db_' + eu.id_usuario));
        const remetenteEmail = isMsgBot ? 'bot@freelink.com' : (sistema ? '' : meuEmail);
        const remetenteNome = isMsgBot ? 'Assistente FreeLink' : (sistema ? 'FreeLink' : meuNome);
        let mensagemRespondida = null;
        if (idResposta !== null) {
            const resultadoResposta = await db.query(
                `SELECT id_mensagem, remetente_nome, conteudo, apagado_em
                 FROM CHAT_MENSAGEM m
                 WHERE m.id_sala = $1 AND m.id_mensagem = $2
                   AND NOT EXISTS (
                       SELECT 1 FROM CHAT_MENSAGEM_OCULTA o
                       WHERE o.id_mensagem = m.id_mensagem AND o.id_usuario = $3
                   )`,
                [chatId, idResposta, req.idUsuario]
            );
            if (!resultadoResposta.rows.length) {
                return res.status(400).json({ erro: 'A mensagem respondida não existe nesta conversa.' });
            }
            mensagemRespondida = resultadoResposta.rows[0];
        }

        // Garante que a sala exista mesmo se a mensagem for enviada antes de /api/chats/abrir responder
        await db.query(
            'INSERT INTO CHAT_SALA (id_sala, titulo, projeto_id, proposta_id, participante1_email, participante1_nome, participante2_email, participante2_nome) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id_sala) DO NOTHING',
            [
                chatId,
                String(titulo || 'Conversa FreeLink').slice(0, 200),
                projetoId ? String(projetoId).slice(0, 80) : null,
                propostaId ? String(propostaId).slice(0, 80) : null,
                meuEmail,
                meuNome,
                String(outroEmail || '').trim().toLowerCase(),
                String(outroNome || '').slice(0, 150)
            ]
        );

        if (!(await usuarioParticipaNaSala(chatId, req.idUsuario))) {
            return res.status(403).json({ erro: 'Você não participa desta conversa.' });
        }

        const rIns = await db.query(
            'INSERT INTO CHAT_MENSAGEM (id_sala, remetente_id, remetente_email, remetente_nome, conteudo, resposta_para_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
            [chatId, remetenteId, remetenteEmail, remetenteNome, conteudo, idResposta]
        );

        await db.query('UPDATE CHAT_SALA SET atualizado_em = CURRENT_TIMESTAMP WHERE id_sala = $1', [chatId]);
        await db.query(
            `UPDATE CHAT_PREFERENCIA_USUARIO p
             SET conversa_apagada_em = NULL
             FROM CHAT_SALA s
             JOIN USUARIO u ON LOWER(u.email) = LOWER(s.participante1_email)
                            OR LOWER(u.email) = LOWER(s.participante2_email)
             WHERE s.id_sala = $1 AND p.id_sala = s.id_sala AND p.id_usuario = u.id_usuario`,
            [chatId]
        );

        res.status(201).json({
            mensagem: formatarMsgChat({
                ...rIns.rows[0],
                resposta_para_remetente_nome: mensagemRespondida && mensagemRespondida.remetente_nome,
                resposta_para_conteudo: mensagemRespondida && mensagemRespondida.conteudo,
                resposta_para_apagada_em: mensagemRespondida && mensagemRespondida.apagado_em
            })
        });
    } catch (erro) {
        return res.status(500).json({ erro: 'Erro ao enviar mensagem' });
    }
});

app.patch('/api/chats/:chatId/mensagens/:messageId', autenticar, async (req, res) => {
    const chatId = String(req.params.chatId || '').slice(0, 120);
    const idMensagem = Number(req.params.messageId);
    const conteudo = String(req.body && req.body.texto || '').trim();
    if (!Number.isSafeInteger(idMensagem) || idMensagem < 1) {
        return res.status(400).json({ erro: 'Identificador de mensagem inválido' });
    }
    if (!conteudo) return res.status(400).json({ erro: 'Mensagem vazia' });
    if (contemConteudoProibidoChat(conteudo)) {
        return res.status(400).json({ erro: 'A mensagem contém termos impróprios. Revise o texto antes de salvar.' });
    }

    try {
        await inicializacaoTabelasExtra;
        const { rows } = await db.query(
            `UPDATE CHAT_MENSAGEM
             SET conteudo = $1, editado_em = CURRENT_TIMESTAMP
             WHERE id_sala = $2 AND id_mensagem = $3
               AND remetente_id = $4 AND apagado_em IS NULL
             RETURNING *`,
            [conteudo, chatId, idMensagem, `db_${req.idUsuario}`]
        );
        if (!rows.length) return res.status(404).json({ erro: 'Mensagem não encontrada ou não pode ser editada.' });
        return res.json({ mensagem: formatarMsgChat(rows[0]) });
    } catch (erro) {
        console.error('Erro ao editar mensagem do chat:', erro.message);
        return res.status(500).json({ erro: 'Erro ao editar mensagem' });
    }
});

app.delete('/api/chats/:chatId/mensagens/:messageId', autenticar, async (req, res) => {
    const chatId = String(req.params.chatId || '').slice(0, 120);
    const idMensagem = Number(req.params.messageId);
    if (!Number.isSafeInteger(idMensagem) || idMensagem < 1) {
        return res.status(400).json({ erro: 'Identificador de mensagem inválido' });
    }

    try {
        await inicializacaoTabelasExtra;
        const { rows } = await db.query(
            `UPDATE CHAT_MENSAGEM
             SET conteudo = 'Mensagem apagada', apagado_em = CURRENT_TIMESTAMP
             WHERE id_sala = $1 AND id_mensagem = $2
               AND remetente_id = $3 AND apagado_em IS NULL
             RETURNING *`,
            [chatId, idMensagem, `db_${req.idUsuario}`]
        );
        if (!rows.length) return res.status(404).json({ erro: 'Mensagem não encontrada ou não pode ser apagada.' });
        return res.json({ mensagem: formatarMsgChat(rows[0]) });
    } catch (erro) {
        console.error('Erro ao apagar mensagem do chat:', erro.message);
        return res.status(500).json({ erro: 'Erro ao apagar mensagem' });
    }
});

app.delete('/api/chats/:chatId/mensagens/:messageId/para-mim', autenticar, async (req, res) => {
    const chatId = String(req.params.chatId || '').slice(0, 120);
    const idMensagem = Number(req.params.messageId);
    if (!Number.isSafeInteger(idMensagem) || idMensagem < 1) {
        return res.status(400).json({ erro: 'Identificador de mensagem inválido.' });
    }

    try {
        await inicializacaoTabelasExtra;
        if (!(await usuarioParticipaNaSala(chatId, req.idUsuario))) {
            return res.status(404).json({ erro: 'Mensagem não encontrada.' });
        }
        const { rows } = await db.query(
            `INSERT INTO CHAT_MENSAGEM_OCULTA (id_usuario, id_mensagem)
             SELECT $3, m.id_mensagem
             FROM CHAT_MENSAGEM m
             JOIN USUARIO u ON u.id_usuario = $3
             WHERE m.id_sala = $1 AND m.id_mensagem = $2
               AND NOT (LOWER(COALESCE(m.remetente_email, '')) = LOWER(u.email)
                        OR m.remetente_id = 'db_' || u.id_usuario::text)
             ON CONFLICT (id_usuario, id_mensagem) DO NOTHING
             RETURNING id_mensagem`,
            [chatId, idMensagem, req.idUsuario]
        );
        if (!rows.length) {
            const { rows: existente } = await db.query(
                `SELECT 1 FROM CHAT_MENSAGEM_OCULTA o
                 JOIN CHAT_MENSAGEM m ON m.id_mensagem = o.id_mensagem
                 WHERE o.id_usuario = $1 AND o.id_mensagem = $2 AND m.id_sala = $3`,
                [req.idUsuario, idMensagem, chatId]
            );
            if (!existente.length) return res.status(404).json({ erro: 'Mensagem não encontrada ou não pode ser apagada para você.' });
        }
        return res.json({ ok: true });
    } catch (erro) {
        console.error('Erro ao apagar mensagem apenas para o usuário:', erro.message);
        return res.status(500).json({ erro: 'Não foi possível apagar a mensagem para você.' });
    }
});
