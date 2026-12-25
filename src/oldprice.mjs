// A customer who takes a price we gave them before the owner changed it. The quote was right on the day, so whether it still
// holds is the owner's decision: code spots it, and neither price is treated as agreed until then.
import { amounts } from './policy.mjs';
import { plain } from './reading.mjs';
import { canonical, given } from './prices.mjs';

const TAKES = /\b(?:yes|yep|sure|ok|okay|agreed?|deal|accept(?:ed)?|works|perfect|sounds good|go ahead|let'?s (?:go|do|start)|sign(?:ed)?|order|proceed|start|(?:we|i)(?:'?ll| will)? take|happy with|fine)\b/i;
// Weaker words, which count only beside a price.
const LEANS = /\b(?:only|work|pay|want|prefer|keep|stick)\b|(?:do|start) it\b|go (?:with|for)\b|\d it is\b/i;
const NOT = /\b(?:not|never|no longer|cannot|can't|don't|doesn't|won't|isn't|than|instead of)\b|\btoo (?:much|high|expensive)\b|\b(?:over|above|beyond|outside|exceeds?) (?:\w+ )?budget\b/i;
// Someone who asks what it costs now is not taking the earlier price.
const ASKS = /\b(?:price|pricing|costs?|how much|quote)\b[^.!?]*\?|\b(?:today's|current|new|updated|latest) price\b/i;
// The two prices without a number.
const TODAY = /\b(?:today's|current|new|updated|latest|higher|revised|increased) (?:pilot )?(?:price|pricing|rate|figure|amount|quote)\b|\bprice (?:today|now|change|increase|rise)\b/i;
const EARLIER = /\b(?:original|earlier|old|previous|first|initial|former|quoted|agreed) (?:pilot )?(?:price|pricing|rate|figure|amount|quote|offer|one)\b|\bas (?:\w+ )?(?:quoted|agreed|offered|promised)\b|\b(?:price|rate|figure|amount|what|that|it|\d) (?:that )?(?:you|we) (?:\w+ ){0,2}(?:quoted|gave|offered|promised|sent|said|agreed)\b|\byou (?:\w+ )?quoted\b|\byou (?:said|promised|told us|gave us|offered)(?: \w+)? [$€£]?\d/i;
// "Send over the quote" asks for one. "The quote is fine" speaks of one, if we ever gave them one.
const QUOTE = /\b(?:your|the) quote\b/i, SEND = /\b(?:send|share|get|give|prepare|issue|provide|e-?mail|mail|forward|draft|write|need|want|waiting for|look forward to)\b(?: \w+){0,3}? (?:the|your|an?) (?:\w+ ){0,2}?quote\b/gi;
// "That price", said to someone who has only the earlier one, is the earlier one. And "is it still the current price?" shows that they do not know today's.
const THAT = /\b(?:that|your|this) (?:pilot )?(?:price|pricing|rate|amount|figure|number)\b/i, UNSURE = /\b(?:still|same|unchanged)\b/i;
const YES = /^\W*(?:yes|yep|ok|okay|sure|go ahead|please do|agreed|deal|fine|perfect|great)\b/i;
const numbers = t => [...plain(t).matchAll(/(\d[\d.,]*)\s?(k\b)?/gi)].map(m => Number(m[1].replace(/[.,]$/, '').replace(/[.,](?=\d{3}(?:\D|$))/g, '').replace(',', '.')) * (m[2] ? 1000 : 1));
// One thought at a time. "Not more than $4,000" asks for $4,000, and "from $4,000 to $4,500" speaks of the second.
const thoughts = t => t.replace(/\b(?:can't|cannot|not|won't|no|never)\b(?: \w+){0,4}? (?:more|above|over|beyond|higher|exceed)(?: than)?(?= [$€£]?\d| USD| EUR)/gi, 'only').replace(/\bfrom (?=[$€£]?\d)\S+ (?=to\b)/gi, '').replace(/\b(?:can't|cannot) wait\b|\b(?:don't|do not|not to) worry\b|\b(?:no|not a|don't have a|do not have a) problem\b/gi, ' ')
  .split(/(?<=[.!?;])\s+|\n+/).flatMap(s => s.split(/,\s+|\s[-–—]+\s|—|\s(?=(?:but|though|although|even|rather than|instead of|than|and|so|then)\s)|\s(?=not (?:at |for |the |to )*[$€£]?\d)/i).map(p => [p, /\?\s*$/.test(s)]));

/** What they say about the price. ours: what we wrote to them, oldest first, as { text, product: 'id v3' }. was: earlier prices
 *  by item, where they are known; without it they are read from what we wrote. ordering: an order is being placed on this message.
 *  Returns { old, told } for an earlier, lower price (told: we did give it to them), { live } for today's, { yes } for a yes
 *  that names neither when today's is the last they saw, or null. */
export function takesOldPrice({ text, ours, product, was = null, ordering = false }) {
  if (!product) return null;
  const all = new Set(Object.values(product.prices)), here = `${product.id} v${product.version}`;
  // Someone who goes by more than today's price simply gets today's.
  const less = was && Object.entries(was).map(([k, l]) => [k, l.filter(a => a < product.prices[k] && !all.has(a))]).filter(([, l]) => l.length), lower = less?.flatMap(([, l]) => l);
  const live = less ? new Set(less.map(([k]) => product.prices[k])) : all;
  const priced = ours.map(m => ({ text: m.text, /* an earlier amount that is only told as gone is not on offer */ sums: amounts(canonical(m.text)).filter(a => live.has(a) || amounts(given(m.text)).includes(a)).filter(a => !was || live.has(a) || lower.includes(a)), stale: m.product?.startsWith(`${product.id} v`) && m.product !== here })).filter(m => m.sums.length);
  const told = [...new Set(priced.filter(m => m.stale).flatMap(m => m.sums))].filter(a => (was ? lower.includes(a) : !live.has(a))), known = was ? lower : told; if (!known.length) return null;
  const last = priced.at(-1)?.sums.filter(a => told.includes(a)) ?? [], t = plain(text), found = old => ({ old, told: old.some(a => told.includes(a)) });
  const parts = thoughts(t).map(([p, asks]) => { const n = numbers(p), no = NOT.test(p), now = n.some(a => live.has(a)) || (TODAY.test(p.replace(SEND, ' ')) && !(last.length && UNSURE.test(p))), old = known.filter(a => n.includes(a)), word = EARLIER.test(p) || (told.length > 0 && QUOTE.test(p.replace(SEND, ' '))) || (last.length > 0 && THAT.test(p) && !n.some(a => live.has(a))); return { live: now, old, word, no, yes: !no && (TAKES.test(p) || ((now || old.length > 0 || word) && LEANS.test(p))), asks }; });
  const named = parts.filter(p => p.old.length), today = parts.filter(p => p.live), takes = parts.some(p => p.yes), word = parts.some(p => p.word) && (takes || ordering), meant = [last, told, known.slice(-1)].find(l => l.length);
  const wanted = [...new Set(named.filter(p => !p.no).flatMap(p => p.old))];
  if (today.length && (wanted.length || word)) {
    // Both are named: the last one they say yes to counts, then the one they do not refuse, then what they say we quoted.
    const yes = parts.filter(p => p.yes && p.live !== !!(p.old.length || p.word)).at(-1);
    if (yes) return yes.live ? { live: true } : found(yes.old.length ? yes.old : meant);
    if (today.some(p => p.no)) return found(wanted.length ? wanted : meant);
    if (word) return found(wanted.length ? wanted : meant);
  } else if (named.length && !today.length && (wanted.length || !takes || last.length)) return found(wanted.length ? wanted : [...new Set(named.flatMap(p => p.old))]);
  else if (word && !today.length) return found(meant);
  else if (today.some(p => !p.no && (p.yes || (takes && !p.asks)))) return { live: true };
  else if (today.length && today.every(p => p.no)) return takes && told.length ? found(meant) : null;
  // No price is named, so it is the last one they saw from us.
  // Whoever had the earlier price from us last does not know today's, whatever else they ask. So only the others are taken at today's.
  if (!last.length && (ASKS.test(t) || (!named.length && !parts.some(p => p.word) && t.replace(SEND, '') !== t))) return takes && !today.length ? { yes: true } : null;
  if (!priced.length || !(takes || (ordering && !today.length))) return null;
  if (last.length) return today.length ? null : found(last);
  return YES.test(t) && priced.at(-1).text.split(/(?<=[.!?])\s+/).some(s => s.endsWith('?') && !EARLIER.test(s) && (TODAY.test(s) || /\bat (?:that|this|it)\b/i.test(s) || amounts(s).some(a => live.has(a)))) ? { live: true } : { yes: true };
}
