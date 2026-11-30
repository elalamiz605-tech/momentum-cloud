// Transactional e-mail through Resend (HTTPS API). Set RESEND_API_KEY and MAIL_FROM to enable.
// Without them: in production the send fails loudly; in development the message is printed.
import { config } from './config.js';

const COPY = {
  en: { subject: 'Confirm your Momentum e-mail', body: (link) => `Welcome to Momentum.\n\nConfirm your e-mail address to unlock groups and referral rewards:\n${link}\n\nThe link expires in 48 hours. If you did not create this account, ignore this message.` },
  fr: { subject: 'Confirme ton adresse e-mail Momentum', body: (link) => `Bienvenue sur Momentum.\n\nConfirme ton adresse e-mail pour débloquer les groupes et les récompenses de parrainage :\n${link}\n\nLe lien expire dans 48 heures. Si tu n’as pas créé ce compte, ignore ce message.` },
  es: { subject: 'Confirma tu correo de Momentum', body: (link) => `Bienvenido a Momentum.\n\nConfirma tu correo para desbloquear los grupos y las recompensas por invitar:\n${link}\n\nEl enlace caduca en 48 horas. Si no creaste esta cuenta, ignora este mensaje.` },
  ar: { subject: 'أكّد بريدك الإلكتروني في Momentum', body: (link) => `مرحبًا بك في Momentum.\n\nأكّد بريدك الإلكتروني لفتح المجموعات ومكافآت الدعوة:\n${link}\n\nينتهي الرابط خلال 48 ساعة. إن لم تُنشئ هذا الحساب فتجاهل هذه الرسالة.` },
};

export const appUrl = () => process.env.APP_URL || 'https://elalamiz605-tech.github.io/suivi-habitudes';

export function createMailer({ apiKey = process.env.RESEND_API_KEY, from = process.env.MAIL_FROM, log = console } = {}) {
  return async ({ to, lang = 'en', link }) => {
    const c = COPY[lang] || COPY.en;
    const text = c.body(link);
    if (!apiKey || !from) {
      if (config.isProduction) throw new Error('mail_not_configured');
      log.log(`[mail disabled] to=${to}\n${text}`);
      return { sent: false };
    }
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject: c.subject, text }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`mail_http_${res.status}`);
    return { sent: true };
  };
}

export const mailer = createMailer();
