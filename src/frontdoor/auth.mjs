// Standard Webhooks: every call from Sim Hours is signed over "<id>.<timestamp>.<raw body>". An unsigned call gets nothing.
import crypto from 'node:crypto';
const key = s => (s.startsWith('whsec_') ? Buffer.from(s.slice(6), 'base64') : Buffer.from(s, 'utf8'));
export const sign = (secret, id, t, raw) => crypto.createHmac('sha256', key(secret)).update(`${id}.${t}.`).update(raw).digest('base64');

export function verify({ headers, raw, secrets, now = Date.now(), toleranceSec = 300 }) {
  const id = headers['webhook-id'], t = headers['webhook-timestamp'], given = headers['webhook-signature'];
  if (!secrets.length) return { ok: false, why: 'no signing secret on this server' };
  if (!id || !t || !given) return { ok: false, why: 'unsigned request' };
  if (!Number.isFinite(Number(t)) || Math.abs(now / 1000 - Number(t)) > toleranceSec) return { ok: false, why: 'timestamp outside tolerance' };
  const offered = String(given).split(' ').filter(s => s.startsWith('v1,')).map(s => Buffer.from(s.slice(3)));
  const ok = secrets.some(s => { const want = Buffer.from(sign(s, id, t, raw)); return offered.some(o => o.length === want.length && crypto.timingSafeEqual(o, want)); });
  return ok ? { ok, id } : { ok, why: 'signature mismatch' };
}
