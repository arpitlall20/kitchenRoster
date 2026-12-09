// Email sending. Two ways, both free:
//  - BREVO_API_KEY: Brevo's HTTPS email API (free plan: 300 emails a day). Works on hosts that
//    block mail ports, such as Render's free plan.
//  - SMTP_HOST/SMTP_USER/SMTP_PASS: any mail server, e.g. a Gmail app password. Fine on your own
//    computer or a host that allows outgoing mail ports.
'use strict';

const env = process.env;
let transport = null;

const mode = () => (env.BREVO_API_KEY ? 'brevo' : env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS ? 'smtp' : null);
const configured = () => !!mode();

// "Raymont Kitchen <kitchen@example.com>" -> { name, email }
function parseFrom(s) {
  const m = String(s || '').match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  return m ? { name: m[1].trim() || undefined, email: m[2].trim() } : { email: String(s || '').trim() };
}

async function send({ to, subject, text, html }) {
  if (mode() === 'brevo') {
    const sender = parseFrom(env.MAIL_FROM);
    if (!sender.email) throw new Error('Set MAIL_FROM to the sender address you verified in Brevo');
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ sender, to: [{ email: to }], subject, textContent: text, htmlContent: html || undefined }),
    });
    if (!r.ok) throw new Error('Brevo ' + r.status + ': ' + (await r.text()).slice(0, 200));
    return;
  }
  if (mode() === 'smtp') {
    if (!transport) {
      const nodemailer = require('nodemailer');
      const port = Number(env.SMTP_PORT) || 587;
      transport = nodemailer.createTransport({
        host: env.SMTP_HOST, port, secure: env.SMTP_SECURE ? env.SMTP_SECURE === 'true' : port === 465,
        auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
      });
    }
    await transport.sendMail({ from: env.MAIL_FROM || env.SMTP_USER, to, subject, text, html });
    return;
  }
  throw new Error('Email is not set up');
}

module.exports = { configured, send, mode };
