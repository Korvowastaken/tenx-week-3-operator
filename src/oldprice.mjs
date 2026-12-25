// A customer who takes a price we gave them before the owner changed it. The quote was right on the day, so whether it still
// holds is the owner's decision: code spots it, and neither price is treated as agreed until then.
import { amounts } from './policy.mjs';
import { plain } from './reading.mjs';
import { given } from './prices.mjs';

const TAKES = /\b(?:yes|yep|sure|ok|okay|agreed?|deal|accept(?:ed)?|works|perfect|sounds good|go ahead|let'?s (?:go|do|start)|sign(?:ed)?|order|proceed|start|we'?ll take|i'?ll take|happy with|fine)\b/i;
const NOT = /\b(?:not|never|no longer|cannot|can't|don't|doesn't|won't|isn't)\b|\btoo (?:much|high|expensive)\b/i;
// Someone who asks what it costs now is not taking the earlier price.
const ASKS = /\b(?:price|pricing|costs?|how much|quote)\b[^.!?]*\?|\b(?:today's|current|new|updated|latest) price\b/i;
const numbers = t => [...plain(t).matchAll(/(\d[\d.,]*)\s?(k\b)?/gi)].map(m => Number(m[1].replace(/[.,]$/, '').replace(/[.,](?=\d{3}(?:\D|$))/g, '').replace(',', '.')) * (m[2] ? 1000 : 1));

/** ours: what we wrote to them, oldest first, as { text, product: 'id v3' }. Returns { old } or null. */
export function takesOldPrice({ text, ours, product }) {
  if (!product) return null;
  const live = new Set(Object.values(product.prices)), here = `${product.id} v${product.version}`;
  const priced = ours.map(m => ({ sums: amounts(given(m.text)), stale: m.product?.startsWith(`${product.id} v`) && m.product !== here })).filter(m => m.sums.length);
  const old = [...new Set(priced.filter(m => m.stale).flatMap(m => m.sums))].filter(a => !live.has(a)); if (!old.length) return null;
  const said = numbers(text), named = old.filter(a => said.includes(a));
  // They name the old price and not today's, or they say yes and the last price they saw from us is an old one.
  // "We cannot do $4,500, only $4,000" names both and takes the old one.
  if (said.some(a => live.has(a))) { const parts = plain(text).split(/(?<=[.!?;])\s+|,\s+|\s(?:but|only)\s/i), no = parts.some(p => NOT.test(p) && numbers(p).some(a => live.has(a))); return no && named.length && !parts.some(p => NOT.test(p) && numbers(p).some(a => named.includes(a))) ? { old: named } : null; }
  if (named.length) return { old: named };
  const last = priced.at(-1).sums.filter(a => old.includes(a)), t = plain(text);
  return last.length && TAKES.test(t) && !NOT.test(t) && !ASKS.test(t) ? { old: last } : null;
}
