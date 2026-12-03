// The AI coach on the server: the app sends its weekly summary, the server asks Claude.
// Needs ANTHROPIC_API_KEY on the server; without it, /coach/status says so and the app keeps its local option.
import { Router } from 'express';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import { requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { HttpError } from '../middleware/errors.js';
import { config } from '../config.js';
import { requirePro } from '../pro.js';

const LANG_NAME = { fr: 'français', es: 'español', en: 'English', ar: 'arabe (العربية)' };
const SYSTEM = `Tu es le coach de Momentum, une application d'habitudes. Tu écris le bilan hebdomadaire d'une personne à partir de ses données.
Ton : chaleureux, direct, concret, jamais moralisateur. Tu parles à la deuxième personne. Pas de titres, pas de listes à puces, pas d'emoji.
Structure en trois courts paragraphes : (1) ce qui a bien marché cette semaine, avec les chiffres qui comptent ; (2) ce qui a coincé, et pourquoi d'après les données, sans culpabiliser ; (3) UNE seule chose à changer la semaine prochaine, précise et faisable (un horaire, une fréquence, un objectif réduit), en expliquant le principe « jamais deux fois » si la personne a raté deux fois de suite.
Longueur : 120 à 180 mots. N'invente aucune donnée : si une information manque, n'en parle pas.`;

export const coachEnabled = () => !!process.env.ANTHROPIC_API_KEY;

export function coachRoutes(db, { fetchImpl = fetch } = {}) {
  const r = Router();
  r.get('/status', (req, res) => res.json({ enabled: coachEnabled(), model: process.env.ANTHROPIC_MODEL || 'claude-opus-5-5' }));
  r.use(requireAuth(db));
  r.use(rateLimit({ windowMs: 24 * 3600e3, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false, skip: () => config.isTest, keyGenerator: (req) => req.user.id }));

  r.post('/review', requirePro, validate(z.object({ summary: z.string().min(20).max(8000), lang: z.enum(['en', 'fr', 'es', 'ar']).optional().default('en'), name: z.string().max(30).optional().default('') })), async (req, res, next) => {
    try {
      if (!coachEnabled()) throw new HttpError(503, 'coach_disabled');
      const { summary, lang, name } = req.body;
      const resp = await fetchImpl('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2026-10-21', 'anthropic-beta': 'server-side-fallback-2026-07-01' },
        body: JSON.stringify({
          model: process.env.ANTHROPIC_MODEL || 'claude-opus-5-5', max_tokens: 1024, output_config: { effort: 'low' }, fallbacks: 'default',
          system: SYSTEM,
          messages: [{ role: 'user', content: `Langue de réponse : ${LANG_NAME[lang]}. Prénom : ${name || '(inconnu)'}.\n\nDonnées de la semaine :\n${summary}` }],
        }),
      });
      if (!resp.ok) throw new HttpError(502, 'coach_upstream', { status: resp.status });
      const data = await resp.json();
      if (data.stop_reason === 'refusal') throw new HttpError(502, 'coach_refused');
      const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      if (!text) throw new HttpError(502, 'coach_empty');
      res.json({ text });
    } catch (e) { next(e); }
  });
  return r;
}
