const nodemailer = require('nodemailer');

function configuracaoEmail() {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT || 587);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const from = process.env.EMAIL_FROM;
  const baseUrl = process.env.APP_BASE_URL;

  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !user || !pass || !from || !baseUrl) {
    return null;
  }

  let urlBase;
  try {
    urlBase = new URL(baseUrl);
  } catch (erro) {
    return null;
  }
  if (!['http:', 'https:'].includes(urlBase.protocol)) return null;
  if (process.env.NODE_ENV === 'production' && urlBase.protocol !== 'https:') return null;

  return {
    host,
    port,
    user,
    pass,
    from,
    baseUrl: urlBase.origin,
    secure: process.env.SMTP_SECURE === 'true' || port === 465
  };
}

function emailRedefinicaoConfigurado() {
  return Boolean(configuracaoEmail());
}

async function enviarEmailRedefinicao({ para, nome, token }) {
  const config = configuracaoEmail();
  if (!config) {
    throw new Error('Configuração SMTP ou APP_BASE_URL ausente ou inválida.');
  }

  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: { user: config.user, pass: config.pass }
  });
  const link = new URL('/esqueci-senha.html', config.baseUrl);
  link.searchParams.set('token', token);

  await transporter.sendMail({
    from: config.from,
    to: para,
    subject: 'Redefinição de senha | FreeLink',
    text: [
      `Olá${nome ? `, ${nome}` : ''}.`,
      '',
      'Recebemos uma solicitação para redefinir a senha da sua conta FreeLink.',
      `Acesse este link para escolher uma nova senha (válido por 1 hora): ${link.href}`,
      '',
      'Se você não solicitou esta alteração, ignore este e-mail.'
    ].join('\n')
  });
}

module.exports = { emailRedefinicaoConfigurado, enviarEmailRedefinicao };
