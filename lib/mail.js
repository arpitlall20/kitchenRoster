// Email sending over SMTP (Gmail, Outlook, SendGrid, Mailgun, Brevo... any SMTP service).
'use strict';
const nodemailer = require('nodemailer');

const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM, SMTP_SECURE } = process.env;
let transport = null;

function configured() { return !!(SMTP_HOST && SMTP_USER && SMTP_PASS); }

function get() {
  if (!transport) {
    const port = Number(SMTP_PORT) || 587;
    transport = nodemailer.createTransport({
      host: SMTP_HOST, port,
      secure: SMTP_SECURE ? SMTP_SECURE === 'true' : port === 465,
      auth: { user: SMTP_USER, pass: SMTP_PASS },
    });
  }
  return transport;
}

async function send({ to, subject, text, html }) {
  return get().sendMail({ from: MAIL_FROM || SMTP_USER, to, subject, text, html });
}

module.exports = { configured, send };
