// Every action gets a tier before it runs. The checks here belong to the executor: no agent record can loosen them.
import { readOut } from './reading.mjs';
import { KINDS, STAGES, bookedSlots } from './pipeline.mjs';
const STRICT = { act: 0, act_and_tell: 1, wait: 2, never: 3 };
const strictest = (a, b) => (STRICT[a] >= STRICT[b] ? a : b);
const DAY = 86400000;
/** Every amount of money a text states. */
export const amounts = text => [...String(text).matchAll(/(?:€|EUR|euros?)\s*(\d[\d.,]*)|(\d[\d.,]*)\s*(?:€|EUR|euros?)/gi)].map(m => Number((m[1] || m[2]).replace(/[.,]$/, '').replace(/,(?=\d{3}\b)/g, '').replace(',', '.')));

/** Amounts in a currency the product is not priced in, and prices written without any currency. */
const foreign = (text, currency) => currency === 'EUR' && /[$£]\s*\d|\b(?:USD|GBP)\b|\d\s*(?:dollars|pounds)\b/i.test(String(text));
const bare = text => [...String(text).matchAll(/(\d[\d.,]*)\s*(?:per|for (?:each|every)|a|an|each) (?:accepted |finished )?(?:change|pilot|audit|review)\b/gi)].map(m => Number(m[1].replace(/[.,]$/, '').replace(/,(?=\d{3}\b)/g, '').replace(',', '.')));

export function checkAction({ action, record, task, owner, product, memory, store, now, approved = false }) {
  const { tool, args } = action, why = [];
  let tier = record.tools[tool];
  const raise = (t, reason) => { tier = strictest(tier, t); why.push(reason); };
  if (store.kv('killed')) return { tier: 'never', hold: true, why: ['R12 the kill switch is on'] };
  if (!tier) return { tier: 'never', why: [`${record.id} has no tool ${tool}`] };
  if (['send_message', 'send_quote', 'book_call'].includes(tool)) {
    if (!task.prospect) raise('never', 'no prospect on this task');
    // Read from memory itself at the moment of sending, never from a copy.
    else if (memory.optedOut(task.prospect)) raise('never', 'R3 this person asked to be left alone');
  }
  if (tool === 'send_message' || tool === 'send_quote') {
    if (!product) raise('never', 'no product on this task');
    else {
      const live = new Set(Object.values(product.prices));
      // Only a quote may state a price of its own, and the quote check below ties that price to the live one.
      const wrong = [...new Set([...amounts(args.text), ...bare(args.text), ...(tool === 'send_message' && args.price != null ? [Number(args.price)] : [])])].filter(a => !live.has(a) && !(tool === 'send_quote' && a === args.price));
      if (foreign(args.text, product.currency)) raise('never', `R4 ${product.id} is priced in ${product.currency}`);
      if (wrong.length) raise('never', `R4 ${wrong.join(', ')} is not a price in ${product.id} v${product.version}`);
      // The owner changed something about money that code could not place, so no price goes out on our own word.
      if (store.kv('price_unclear') && (amounts(args.text).length || bare(args.text).length)) raise('wait', 'R4 the owner changed a price and it is not yet clear which one');
      const known = new Set(product.evidence.map(e => e.id));
      const bad = (args.claims || []).filter(c => !known.has(c));
      if (bad.length) raise('never', `R7 no evidence for ${bad.join(', ')}`);
      // A figure the product entry itself states (a claim or a limit) may be repeated; any other figure needs a claim id.
      const stated = [...product.evidence.map(e => e.claim), ...product.limits].join(' ');
      // "We cannot guarantee it" is honest; only a promise is a claim.
      const own = t => String(t).replace(/\b(?:can(?:no|')t|can’t|cannot|can not|do(?:es)? not|don['’]t|doesn['’]t|won['’]t|will not|not able to|unable to|no|not|never|without)\s+(?:a\s+|any\s+|be\s+)?guarantee[sd]?\b/gi, '').replace(/\b\d+\s+(?:of|out of)\s+\d+\b|\b\d+(?:\.\d+)?\s*%/g, m => (stated.includes(m) ? '' : m));
      if (/\b\d+(?:\.\d+)?\s*(?:%|percent)\s+(?:of|faster|fewer|more|less|success|accura\w*|uptime|pass\w*)\b|\b\d+\s+(?:of|out of)\s+\d+\b|\b(?:guarantee[sd]?|never fails?|bug.free|100% (?:safe|correct))\b/i.test(own(args.text)) && !(args.claims || []).length) raise('never', 'R7 a factual claim that names no evidence');
    }
  }
  if (tool === 'send_message' || tool === 'send_quote') {
    const fact = (who, key) => memory.now('prospect', who, key)?.value, theirs = store.all("SELECT text FROM messages WHERE prospect=? AND direction='in'", task.prospect).map(m => m.text).join('\n');
    const team = fact(task.prospect, 'company'), others = store.all("SELECT DISTINCT subject FROM memory WHERE scope='prospect' AND key IN ('name','company') AND subject!=? AND replaced_by IS NULL AND forgotten IS NULL", task.prospect).map(r => ({ name: fact(r.subject, 'name'), company: fact(r.subject, 'company') })).filter(o => !team || o.company !== team);
    const seen = readOut(args.text, { others, own: [fact(task.prospect, 'name'), team], theirWords: theirs, pilot: product?.prices.pilot });
    for (const w of seen.never) raise('never', w);
    for (const w of seen.wait) raise('wait', w);
    for (const w of task.input?.flags ?? []) raise('wait', `R16 ${w}`);
    if (tool === 'send_quote' && memory.now('work', task.prospect, 'stage')?.value === 'closed') raise('never', 'they have said no since');
    // One voice at a time: while the owner decides what this person is told, nothing else goes out. A call that was just booked is confirmed.
    const asked = !approved && task.kind === 'reply' && store.get("SELECT a.id FROM approvals a JOIN tasks t ON t.id=a.task WHERE t.prospect=? AND t.id!=? AND a.state IN ('pending','sending') AND a.tool IN ('send_message','send_quote')", task.prospect, task.id);
    if (asked && tier !== 'never' && !store.get("SELECT 1 FROM effects WHERE tool='book_call' AND state='done' AND substr(key,1,instr(key,'#')-1)=?", task.id)) return { tier: 'wait', hold: 'owner', approval: asked.id, why: ['R13 the owner is still deciding on an earlier message to this person'] };
  }
  if (tool === 'send_message') {
    if (store.get("SELECT 1 FROM approvals WHERE task=? AND tool='submit_order' AND state IN ('pending','sending')", task.id)) raise('never', 'R9 the orders still wait for the owner, so there is nothing to tell the customer yet');
    if (!owner.approved_templates.includes(args.template)) raise('wait', `R6 template ${args.template} is not approved`);
    if (args.discount_pct || args.price != null) raise('wait', 'R5 a price or discount for one person is a quote');
    if (task.kind === 'followup') {
      const sent = store.all("SELECT at FROM messages WHERE prospect=? AND direction='out' ORDER BY at DESC", task.prospect);
      if (store.get("SELECT count(*) n FROM messages WHERE prospect=? AND kind='followup' AND direction='out'", task.prospect).n >= owner.limits.followups_total) raise('never', 'R2 all follow-ups are used');
      else if (sent[0] && Date.parse(now) - Date.parse(sent[0].at) < owner.limits.followup_days * DAY) raise('never', 'R2 too soon after the last message');
    }
  }
  if (tool === 'set_stage' && !STAGES.includes(args.stage)) raise('never', `the stages are ${STAGES.join(', ')}`);
  if (tool === 'assign_task') {
    if (!KINDS.includes(args.kind)) raise('never', `the kinds of work are ${KINDS.join(', ')}`);
    if (!args.prospect) raise('never', 'a task needs a prospect');
    else if (memory.optedOut(args.prospect)) raise('never', 'R3 this person asked to be left alone');
    // A planner can misread a name. Work is only ever for someone the market really showed us.
    else if (!memory.now('work', args.prospect, 'stage')) raise('never', `there is no prospect called ${String(args.prospect).slice(0, 60)}; use the id in quotes on the DUE line`);
    if (args.kind === 'first-message' && store.get("SELECT 1 FROM messages WHERE prospect=? AND direction='out'", args.prospect)) raise('never', 'the first message was already sent');
  }
  if (tool === 'send_quote' && product) {
    raise('wait', 'a quote waits for the owner');
    // The name may be loose when only one price can be meant. The number is always checked, and the owner still approves.
    const names = Object.keys(product.prices), list = product.prices[names.length === 1 ? names[0] : String(args.item).replace(/^price /i, '')];
    if (!list) raise('never', `R4 ${product.id} has no price called ${args.item}; item must be one of: ${names.join(', ')}`);
    else if (Math.abs(args.price - list * (1 - (args.discount_pct || 0) / 100)) > 0.01) raise('never', `R4 ${args.price} does not follow from the live price ${list}`);
    if ((args.discount_pct || 0) > owner.limits.max_discount_pct) raise('never', `R5 ${args.discount_pct}% is above the owner's limit`);
  }
  if (tool === 'book_call') {
    const s = owner.call_slots, at = Date.parse(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(args.slot) ? `${args.slot}Z` : args.slot);
    if (Number.isNaN(at)) { if (!args.slot || /\s/.test(args.slot)) raise('never', 'the slot must be a date and time such as 2027-01-05T15:00'); }
    else if (at <= Date.parse(now)) raise('never', 'that time has passed');
    else if (bookedSlots(store).some(b => b.prospect !== task.prospect && Date.parse(b.at) === at)) raise('never', 'the owner already has a call at that time');
    else if (s) { const d = new Date(at), h = d.getUTCHours() + d.getUTCMinutes() / 60; if (!s.weekdays.includes(d.getUTCDay()) || h < s.from || h >= s.to) raise('never', `the owner takes calls ${owner.call_hours}`); }
  }
  if (tool === 'submit_order') {
    const pilot = memory.now('work', task.prospect, 'pilot_id')?.value;
    if (pilot && args.pilot !== pilot) raise('never', `R9 this customer's pilot is ${pilot}`);
    if (!Number.isInteger(Number(args.change)) || Number(args.change) < 1) raise('never', 'R9 one order per change: change is a number from 1');
    raise('wait', 'R9 a pilot order waits for the owner');
    if (memory.now('work', task.prospect, 'pilot')?.value !== 'signed') raise('never', 'R9 there is no signed pilot');
  }
  if (tier === 'wait' && approved) return { tier: 'act', why: [...why, 'approved by the owner'] };
  return { tier, why };
}
