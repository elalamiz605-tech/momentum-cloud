// Transactional e-mail through Resend (HTTPS API). Set RESEND_API_KEY and MAIL_FROM to enable.
// Without them: in production the send fails loudly; in development the message is printed.
import { config } from './config.js';

const COPY = {
  en: { subject: 'Confirm your Momentum e-mail', body: (link) => `Welcome to Momentum.\n\nConfirm your e-mail address to unlock groups and referral rewards:\n${link}\n\nThe link expires in 48 hours. If you did not create this account, ignore this message.` },
  fr: { subject: 'Confirme ton adresse e-mail Momentum', body: (link) => `Bienvenue sur Momentum.\n\nConfirme ton adresse e-mail pour débloquer les groupes et les récompenses de parrainage :\n${link}\n\nLe lien expire dans 48 heures. Si tu n’as pas créé ce compte, ignore ce message.` },
  es: { subject: 'Confirma tu correo de Momentum', body: (link) => `Bienvenido a Momentum.\n\nConfirma tu correo para desbloquear los grupos y las recompensas por invitar:\n${link}\n\nEl enlace caduca en 48 horas. Si no creaste esta cuenta, ignora este mensaje.` },
  ar: { subject: 'أكّد بريدك الإلكتروني في Momentum', body: (link) => `مرحبًا بك في Momentum.\n\nأكّد بريدك الإلكتروني لفتح المجموعات ومكافآت الدعوة:\n${link}\n\nينتهي الرابط خلال 48 ساعة. إن لم تُنشئ هذا الحساب فتجاهل هذه الرسالة.` },
};

export const appUrl = () => process.env.APP_URL || 'https://momentum-habits.com';

// Providers, first one configured wins:
//  - BIRD_API_KEY + MAIL_FROM (verified sending domain in Bird; the key prefix bk_eu1_/bk_us1_ picks the host)
//  - BREVO_API_KEY + MAIL_FROM (a sender address confirmed in Brevo; no domain needed, free tier)
//  - RESEND_API_KEY + MAIL_FROM (needs a verified domain)
export function createMailer({
  birdKey = process.env.BIRD_API_KEY,
  brevoKey = process.env.BREVO_API_KEY,
  resendKey = process.env.RESEND_API_KEY,
  from = process.env.MAIL_FROM,
  fromName = process.env.MAIL_NAME || 'Momentum',
  fetchImpl = fetch,
  log = console,
} = {}) {
  return async ({ to, lang = 'en', link }) => {
    const c = COPY[lang] || COPY.en;
    const text = c.body(link);
    const signal = AbortSignal.timeout(8000);
    if (birdKey && from) {
      const region = (/^bk_([a-z0-9]+)_/.exec(birdKey) || [])[1] || 'eu1';
      const res = await fetchImpl(`https://${region}.platform.bird.com/v1/email/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${birdKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: { email: from, name: fromName }, to: [to], subject: c.subject, text, category: 'transactional', track_opens: false, track_clicks: false }),
        signal,
      });
      if (!res.ok) throw new Error(`mail_bird_${res.status}`);
      return { sent: true, provider: 'bird' };
    }
    if (brevoKey && from) {
      const res = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': brevoKey, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ sender: { email: from, name: fromName }, to: [{ email: to }], subject: c.subject, textContent: text }),
        signal,
      });
      if (!res.ok) throw new Error(`mail_brevo_${res.status}`);
      return { sent: true, provider: 'brevo' };
    }
    if (resendKey && from) {
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: `${fromName} <${from}>`, to: [to], subject: c.subject, text }),
        signal,
      });
      if (!res.ok) throw new Error(`mail_resend_${res.status}`);
      return { sent: true, provider: 'resend' };
    }
    if (config.isProduction) throw new Error('mail_not_configured');
    log.log(`[mail disabled] to=${to}\n${text}`);
    return { sent: false };
  };
}

export const mailer = createMailer();
