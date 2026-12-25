// Where an account stands in a market's CRM. What each person reached is kept apart, and the account's stage is read from
// all of them, so one colleague never erases what another reached and the order in which they wrote does not matter.
const OPEN = { new: 0, contacted: 1, qualified: 2, proposal_sent: 3 };
const NOTED = new Set(['proposal_sent', 'call_booked', 'pilot_ordered', 'handed_to_owner', 'declined']);
const cut = t => String(t).slice(0, 400);

const NEEDS = /\bfed ?ramp|\bhipaa\b|\bbaa\b|\bsoc ?2\b|\biso ?\d{4,}|\bpci\b|\bair.?gap|\bon.?prem|\bself.?host|\bresidency\b|\bsla\b|\buptime\b|\bcertif/i;
const TERMS = /\b(?:discounts?|pric(?:e|es|ing)|cheaper|budget|contracts?|terms|payments?|invoic\w*|refunds?|approv\w*|turned down|legal|nda|msa|procurement|free|week)\b|% off/i;
const LACKS = /\b(?:do(?:es)? not|don't|doesn't|cannot|can't|no) (?:have|support|offer|hold|meet|provide|cover|back|evidence)\b|\bexclud|\bnot (?:covered|supported|offered|available|part of)\b|\bunsupported\b|\boutside (?:our|the) offer\b|\black(?:s|ing)?\b/i;
/** Whether a hand-over names something the offer cannot meet, and not a question of price or terms the owner can settle in a call. */
export function cannotMeet(reason, limits = []) {
  const named = (limits.join(' ').match(/\b[A-Z][a-z]*[A-Z][A-Za-z]+\b/g) ?? []).filter(w => !/^(?:NOT|NOTE|USD|ONLY|NEVER)$/.test(w));
  return NEEDS.test(reason) || named.some(w => new RegExp(`\\b${w}\\b`, 'i').test(reason)) || (!TERMS.test(reason) && LACKS.test(reason));
}

/** Whether a new sign from the same person moves them. */
function moves(was, to) {
  // An order that was placed stays placed, and an opt-out is final, also when a call we were booking comes through after it.
  if (['pilot_ordered', 'opted_out'].includes(was.stage)) return to.stage === 'pilot_ordered';
  // They said no, came back and asked for the price.
  if (to.stage === 'proposal_sent' && ['declined', 'closed_lost'].includes(was.stage)) return true;
  // Talk alone replaces no ending.
  if (to.stage in OPEN) return was.stage in OPEN && (OPEN[to.stage] > OPEN[was.stage] || (to.stage === was.stage && NOTED.has(to.stage)));
  // Price and terms are settled with the owner in the call. Something we do not have ends it.
  if (to.stage === 'handed_to_owner') return was.stage !== 'call_booked' || to.hard;
  // A need we cannot meet goes to the owner by rule R3. The no that follows from it belongs in the reason.
  if (to.stage === 'declined') return !(was.stage === 'handed_to_owner' && was.hard);
  return true;
}

/** One person after a new sign { stage, reason, hard, n }. `more` is what happened around the reason. The same object comes back when nothing is new. */
export function person(was, to) {
  if (!was) return { ...to, more: [] };
  const known = [was.reason, ...was.more].some(t => t.includes(cut(to.reason))), more = t => [...was.more, t].slice(-3);
  if (!moves(was, to)) return known || to.stage in OPEN || to.stage === 'call_booked' ? was : { ...was, more: more(`Then: ${cut(to.reason)}`) };
  if (was.stage === to.stage && known) return was;
  return { ...to, hard: !!to.hard || (was.stage === to.stage && !!was.hard), more: !(was.stage in OPEN) && was.reason ? more(`Before: ${cut(was.reason)}`) : was.more };
}

/** The account's stage and reason, from everyone at it. `decides` is who decides there: a colleague's no does not end the talk we have with them. */
export function account(each, decides, names = {}) {
  const all = Object.entries(each).map(([id, p]) => ({ id, ...p })).sort((a, b) => b.n - a.n), one = (stage, who = () => true) => all.find(p => p.stage === stage && who(p)), lead = p => p.id === decides;
  const over = one('proposal_sent', lead) ? null : one('opted_out') ?? (one('qualified', lead) ? null : one('declined') ?? one('closed_lost'));
  const top = one('pilot_ordered') ?? one('call_booked') ?? one('handed_to_owner', p => p.hard) ?? one('handed_to_owner') ?? over ?? one('proposal_sent') ?? one('qualified') ?? one('contacted') ?? all[0];
  const also = ['pilot_ordered', 'call_booked', 'handed_to_owner'].includes(top.stage) ? all.filter(p => p.id !== top.id && p.stage === 'handed_to_owner').map(p => `${names[p.id] ?? p.id}, handed to the owner: ${cut(p.reason)}`) : [];
  return { stage: top.stage, by: top.id, reason: [top.reason, ...top.more, ...also].filter(Boolean).join(' ') };
}

const needs = t => new Set((String(t).match(new RegExp(`${NEEDS.source}|\\bhsm\\b`, 'gi')) ?? []).map(w => w.toLowerCase().replace(/[^a-z0-9]/g, '')));
/** Whether the CRM has to hear of it. The market counts the same stage written twice as done twice, so only another stage is news,
 *  or a hand-over that names a requirement the owner has not heard of. It has to be in the customer's own words (said), because an agent may also write what we do have. The rest of what happened is told to the owner in words. */
export const news = (was, now, said = null) => was?.stage !== now.stage || (now.stage === 'handed_to_owner' && !!was.reason && [...needs(now.reason)].some(w => !needs(was.reason).has(w) && (said == null || needs(said).has(w))));
