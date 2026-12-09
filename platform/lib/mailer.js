/**
 * FormPilot AI Platform — transactional email
 * Uses SMTP via nodemailer when configured; logs to console in development.
 * Credentials live only in platform/.env.
 */
import { config } from './config.js';

let transporter = null;
let nodemailerLoaded = false;

async function getTransporter() {
  if (!config.smtp.host || !config.smtp.user) return null;
  if (!nodemailerLoaded) {
    nodemailerLoaded = true;
    try {
      const mod = await import('nodemailer');
      transporter = mod.default.createTransport({
        host: config.smtp.host,
        port: config.smtp.port,
        secure: config.smtp.port === 465,
        auth: { user: config.smtp.user, pass: config.smtp.pass },
      });
    } catch (_) {
      console.warn('[mailer] nodemailer not installed — falling back to console logging');
    }
  }
  return transporter;
}

// ─── Branded templates ────────────────────────────────────────────────────────

function layout(title, bodyHtml, ctaText, ctaUrl) {
  return `<!DOCTYPE html>
<html><body style="margin:0;padding:0;background:#080f1d;font-family:-apple-system,'Segoe UI',system-ui,sans-serif">
  <div style="max-width:520px;margin:0 auto;padding:32px 24px">
    <div style="text-align:center;margin-bottom:28px">
      <div style="display:inline-block;padding:10px 22px;background:rgba(59,130,246,0.12);border:1px solid rgba(59,130,246,0.3);border-radius:12px">
        <span style="color:#f1f5f9;font-weight:700;font-size:16px">FormPilot <span style="color:#3b82f6">AI</span></span>
      </div>
    </div>
    <div style="background:#0f172a;border:1px solid rgba(255,255,255,0.08);border-radius:16px;padding:28px">
      <h1 style="color:#f1f5f9;font-size:20px;margin:0 0 14px">${title}</h1>
      <div style="color:#cbd5e1;font-size:14px;line-height:1.7">${bodyHtml}</div>
      ${ctaText ? `<div style="text-align:center;margin-top:26px">
        <a href="${ctaUrl}" style="display:inline-block;background:linear-gradient(135deg,#2563eb,#3b82f6);color:#fff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 28px;border-radius:10px">${ctaText}</a>
      </div>` : ''}
    </div>
    <p style="color:#475569;font-size:11px;text-align:center;margin-top:22px;line-height:1.6">
      FormPilot AI — an innovative product by NAK Digital.<br/>
      You received this email because you have a FormPilot AI account.
    </p>
  </div>
</body></html>`;
}

// ─── The 7 required emails ────────────────────────────────────────────────────

export const emails = {
  welcome: (name) => ({
    subject: 'Welcome to FormPilot AI',
    html: layout('Welcome aboard, ' + escapeHtml(name) + '! 👋',
      `<p>Your FormPilot AI account has been created.</p>
       <p><strong>Next step:</strong> verify your email address, then unlock Lifetime Access for ₹99.</p>`),
  }),
  verifyEmail: (name, url) => ({
    subject: 'Verify your email — FormPilot AI',
    html: layout('Confirm your email address',
      `<p>Hi ${escapeHtml(name)},</p>
       <p>Click the button below to verify your email address. The link expires in 24 hours.</p>`,
      'Verify Email', url),
  }),
  paymentConfirmation: (name, amount, orderId) => ({
    subject: 'Payment received — FormPilot AI',
    html: layout('Payment confirmed ✅',
      `<p>Hi ${escapeHtml(name)},</p>
       <p>We received your payment of <strong>₹${(amount / 100).toFixed(2)}</strong>.</p>
       <p>Order reference: <code style="color:#60a5fa">${escapeHtml(orderId)}</code></p>`),
  }),
  activated: (name, url) => ({
    subject: 'Lifetime Access activated — FormPilot AI',
    html: layout('Congratulations! Lifetime Access is now active 🎉',
      `<p>Hi ${escapeHtml(name)},</p>
       <p>Your FormPilot AI Lifetime Access has been activated. Head to your dashboard to install the Chrome extension and sign in.</p>`,
      'Open Dashboard', url),
  }),
  passwordReset: (name, url) => ({
    subject: 'Reset your password — FormPilot AI',
    html: layout('Password reset requested',
      `<p>Hi ${escapeHtml(name)},</p>
       <p>Click below to set a new password. The link expires in 1 hour and can be used once.</p>
       <p style="color:#64748b;font-size:12px">If you didn't request this, you can safely ignore this email.</p>`,
      'Reset Password', url),
  }),
  suspended: (name) => ({
    subject: 'Account suspended — FormPilot AI',
    html: layout('Your account has been suspended',
      `<p>Hi ${escapeHtml(name)},</p>
       <p>Your FormPilot AI account has been suspended by an administrator. If you believe this is an error, contact support.</p>`),
  }),
  refundConfirmation: (name, amount, orderId) => ({
    subject: 'Refund processed — FormPilot AI',
    html: layout('Refund confirmation',
      `<p>Hi ${escapeHtml(name)},</p>
       <p>A refund of <strong>₹${(amount / 100).toFixed(2)}</strong> for order <code style="color:#60a5fa">${escapeHtml(orderId)}</code> has been processed. It typically reaches your account within 5–7 business days.</p>`),
  }),
};

function escapeHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ─── Send ────────────────────────────────────────────────────────────────────

export async function sendMail(to, { subject, html }) {
  const t = await getTransporter();
  if (!t) {
    const href = html.match(/href="([^"]+)"/);
    console.log(`\n[mailer:DEV] → ${to}\n  subject: ${subject}\n  link: ${href ? href[1] : '(none)'}\n`);
    return { dev: true };
  }
  return t.sendMail({ from: config.smtp.from, to, subject, html });
}
