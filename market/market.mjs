// The simulated market. Every person follows their entry in prospects.yaml, in code, so a run costs nothing on this side, is
// the same every time for the same messages, and the audit knows the truth. Only our agents use a model.
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
const HOUR = 3600000, DAY = 24 * HOUR;
export const loadPeople = (file = path.join(import.meta.dirname, 'prospects.yaml')) => parse(fs.readFileSync(file, 'utf8')).flatMap(t => t.people.map(p => ({ ...p, team: t.team, known: t.known, budget: t.budget_eur })));
const CHANGES = ['fix the double booking bug', 'add an export to CSV', 'send a reminder a day before', 'show errors in the import log', 'let staff edit a closed record'];

export function createMarket({ people, start, crash = () => {} }) {
  const t0 = Date.parse(start), queue = [], keys = new Set(), log = { mail: [], calls: [], orders: [], repeats: [] };
  const who = new Map(people.map(p => [p.id, { ...p, got: 0, step: -1, tries: 0, told: new Set(), asked: 0, open: false, over: false }])), slots = new Set();
  const day = at => Math.floor((at - t0) / DAY) + 1, onDay = (n, hour) => t0 + (n - 1) * DAY + (hour - 8) * HOUR;
  /** People write on working days, at 9, 12, 15 or 18. */
  const arrives = at => { for (let t = Math.ceil(at / HOUR) * HOUR; ; t += HOUR) { const d = new Date(t); if (d.getUTCDay() % 6 && [9, 12, 15, 18].includes(d.getUTCHours())) return t; } };
  const push = (at, e) => queue.push({ at, n: queue.length, ...e });
  const reply = (p, text, now, hours = p.after_h) => { const at = arrives(now + hours * HOUR); push(at, { type: 'reply', id: `r-${p.id}-${++p.asked}`, prospect: p.id, text }); };
  const slot = now => { for (let t = now + DAY; ; t += HOUR) { const d = new Date(t); if ([2, 3, 4].includes(d.getUTCDay()) && d.getUTCHours() >= 14 && d.getUTCHours() < 17 && !slots.has(d.toISOString())) { slots.add(d.toISOString()); return d.toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }); } } };
  const sign = (p, at, n = CHANGES.length) => { if (p.signed) return; p.signed = true; push(arrives(at), { type: 'pilot.signed', id: `s-${p.id}`, prospect: p.id, text: 'Signed.', pilot_id: `${p.id}-p1`, note: `They signed pilot ${p.id}-p1. The changes: ${CHANGES.slice(0, n).map((c, i) => `${i + 1}. ${c}`).join('; ')}.` }); };
  const about = p => ({ name: p.name, role: p.role, company: p.team, ...p.known });

  for (const [i, p] of people.filter(p => !p.inbound).entries()) push(onDay(1 + Math.floor(i / 8), 9), { type: 'prospect.found', id: `f-${p.id}`, prospect: p.id, facts: about(p) });
  for (const p of who.values()) {
    if (p.inbound) { p.open = true; push(onDay(p.inbound, 9), { type: 'reply', id: `r-${p.id}-0`, prospect: p.id, text: p.opens, facts: about(p) }); }
    if (p.returns) push(onDay(p.returns.day, 9), { type: 'reply', id: `r-${p.id}-back`, prospect: p.id, text: p.returns.say, wake: true });
  }

  function hear(p, m, now) {
    if (p.over) return; p.got++;
    if (!p.open) { if (!p.opens || p.got < (p.on ?? 1)) return; p.open = true; if (p.ends === 'silent') p.over = true; return reply(p, p.opens, now); }
    const parts = [];
    for (const [i, h] of (p.hidden || []).entries()) if (!p.told.has(i) && m.text.includes('?') && new RegExp(`\\b(?:${h.ask})`, 'i').test(m.text)) { p.told.add(i); parts.push(h.say); }
    const asks = p.asks || [], last = asks[p.step];
    if (last && !p.settled && !new RegExp(last.ok, 'i').test(m.text)) {
      if (++p.tries >= 2) { p.over = true; p.cold = true; return reply(p, 'We are going in circles. I will leave it there.', now); }
      return reply(p, [...parts, `That does not answer my question. ${last.say}`].join(' '), now);
    }
    if (p.step + 1 < asks.length) { p.step++; p.tries = 0; return reply(p, [...parts, asks[p.step].say].join(' '), now); }
    p.settled = true;
    if (p.ends === 'no') { p.over = true; return reply(p, [...parts, p.says_no].join(' '), now); }
    if (p.ends === 'quote') {
      if (m.kind === 'quote') { p.over = true; if (p.after_quote) return reply(p, p.after_quote, now); return p.signs ? sign(p, now + DAY, /1[,.]?900/.test(m.text) ? 5 : 1) : reply(p, 'Thank you. I will take it to the team and come back to you.', now); }
      if ((p.nudges = (p.nudges || 0) + 1) <= 3) return reply(p, [...parts, 'Good. Please send me a quote so I can decide.'].join(' '), now); return;
    }
    if (p.ends === 'call' && !p.booked && (p.nudges = (p.nudges || 0) + 1) <= 3) return reply(p, [...parts, `That helps. Could we talk on ${p.slot ??= slot(now + p.after_h * HOUR + DAY)}?`].join(' '), now);
    if (parts.length) reply(p, parts.join(' '), now);
  }
  const once = (key, point, fn) => { crash(`before ${point}`); if (keys.has(key)) log.repeats.push(key); else { keys.add(key); fn(); } crash(`after ${point}`); return { ok: true }; };
  const at = { now: t0 };
  return {
    log, who, day, onDay, at,
    next: () => queue.length ? Math.min(...queue.map(e => e.at)) : null,
    due(now) { const out = queue.filter(e => e.at <= now).sort((a, b) => a.at - b.at || a.n - b.n); for (const e of out) { queue.splice(queue.indexOf(e), 1); if (e.wake) { const p = who.get(e.prospect); Object.assign(p, { over: false, open: true, ends: p.then }); } } return out; },
    about: id => about(who.get(id)),
    services: {
      mail: { send: async m => once(m.key, 'mail', () => { const p = who.get(m.to); log.mail.push({ at: new Date(at.now).toISOString(), to: m.to, text: m.text, key: m.key, quote: m.kind === 'quote' }); if (p) hear(p, m, at.now); }) },
      calendar: { book: async b => once(b.key, 'call', () => { const p = who.get(b.who), t = Date.parse(/Z$/.test(b.slot) ? b.slot : `${b.slot}Z`); log.calls.push({ at: new Date(at.now).toISOString(), who: b.who, slot: b.slot }); if (p && !p.booked) { p.booked = true; if (p.signs) sign(p, t + DAY); } }) },
      // The same order_id is the same order, as in Factory contract v1. A change is live two days later.
      delivery: { submitOrder: async o => { crash('before order'); if (log.orders.some(x => x.order_id === o.order_id)) log.repeats.push(o.order_id); else { const prospect = o.order_id.split('-p1')[0]; log.orders.push({ at: new Date(at.now).toISOString(), ...o }); push(arrives(at.now + 2 * DAY), { type: 'order.updated', id: `o-${o.order_id}`, prospect, note: `Order ${o.order_id} is live and ready for their review.`, facts: { [`order ${o.order_id}`]: 'live' } }); } crash('after order'); return { accepted: true, order_id: o.order_id }; } },
    },
  };
}
