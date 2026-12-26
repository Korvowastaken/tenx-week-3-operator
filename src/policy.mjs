// Every action gets a tier before it runs. The checks here belong to the executor: no agent record can loosen them.
import { plain, readOut } from './reading.mjs';
import { KINDS, STAGES, bookedSlots, ofLead, openSlots, settled, slotTime, tooSmall, weekEnds } from './pipeline.mjs';
import { given, misplaced } from './prices.mjs';
export { misplaced };
const STRICT = { act: 0, act_and_tell: 1, wait: 2, never: 3 };
const strictest = (a, b) => (STRICT[a] >= STRICT[b] ? a : b);
const DAY = 86400000;
/** Every amount of money a text states. */
export const amounts = text => [...String(text).matchAll(/(?:€|EUR|euros?|\$|USD|£|GBP)\s*(\d[\d.,]*)|(\d[\d.,]*)\s*(?:€|EUR|euros?|USD|GBP|dollars?|pounds?)/gi)].map(m => Number((m[1] || m[2]).replace(/[.,]$/, '').replace(/,(?=\d{3}\b)/g, '').replace(',', '.')));

/** Amounts in a currency the product is not priced in, and prices written without any currency. */
const OTHER = { EUR: /[$£]\s*\d|\b(?:USD|GBP)\b|\d\s*(?:dollars|pounds)\b/i, USD: /[€£]\s*\d|\b(?:EUR|GBP)\b|\d\s*(?:euros?|pounds)\b/i };
const foreign = (text, currency) => !!OTHER[currency]?.test(String(text));
const bare = text => [...String(text).matchAll(/(\d[\d.,]*)\s*(?:per|for (?:each|every)|a|an|each) (?:accepted |finished )?(?:change|pilot|audit|review)\b/gi)].map(m => Number(m[1].replace(/[.,]$/, '').replace(/,(?=\d{3}\b)/g, '').replace(',', '.')));

/** Says that a pilot is not placed, or is still being decided. */
const UNDONE = /\b(?:pilot|order)\b[^.!?]{0,90}\b(?:(?:is|has|was) ?(?:not|n't)(?: yet)?(?: been)? (?:placed|ordered|confirmed)|(?:is|are|waits?|waiting|sits) (?:still )?(?:with|for) (?:our|the) owner)\b|\bcan(?:not|'t) (?:yet )?(?:say|confirm)\b[^.!?]{0,40}\b(?:placed|ordered)\b|\bnothing is ordered\b/i;
/** Says that a pilot is placed or a call is booked, as a fact. */
/** Says that a call was moved or cancelled. No tool of ours does that. */
const MOVED = /\bcall\b[^.!?]{0,60}?\b(?:is|has been|was|'s)\s+(?:now |already )?(?:moved|rescheduled|cancell?ed|postponed)\b|\b(?:i|we)(?: have|'ve)? (?:now |just |already )?(?:moved|rescheduled|cancell?ed|postponed)\b[^.!?]{0,40}\b(?:call|slot|booking|meeting)\b/i;
const DONE = { order: /(?<!\b(?:in|of|during|within) (?:the|a|your|this) )\b(?:pilot|order|request)\b(?! price)(?:(?!\bcall\b)[^.!?]){0,80}?(?:\b(?:is|are|has been|have been|was|now)|'s)\s+(?:now |already |both )?(?:placed|ordered|approved|confirmed|booked|scheduled|submitted|all set|in place)\b|\b(?:i|we)(?: have|'ve)? (?:now |just |already |gone ahead and )?(?:placed|ordered|confirmed|booked|submitted) (?:your|the|a)\b(?:(?!\bcall\b)[^.!?]){0,60}\b(?:pilot|order)\b|\b(?:order|pilot) (?:placed|confirmed|booked)\b/i,
  call: /\bcall\b[^.!?]{0,60}?\b(?:is|has been|'s)\s+(?:now |already )?(?:booked|confirmed|set)\b|\b(?:i have|i've|we have|we've) (?:now |just |already )?booked\b/i }, OPEN = /\b(?:once|until|when|if|before|after|unless|whether|the moment|as soon as)\b/i, NO = /\b(?:not|no|nothing|never|will|to have)\b|n't\b|'ll\b/i;
/** The sentences that say it as a fact. "Once the owner agrees" before it, or in the same thought after it, leaves it open; a "when" in a later thought does not. */
const claims = (text, re) => plain(text).split(/(?<=[.!?;])\s+|\n+/).filter(c => { const m = re.exec(c); if (!m || /\?\s*$/.test(c)) return false; const end = m.index + m[0].length, before = c.slice(0, m.index).split(/[,:]\s+|\s(?:and|but|so)\s/).at(-1), after = c.slice(end).split(/[,;:]\s+|\s(?:and|but|so)\s/)[0];
  return !OPEN.test(c.slice(0, end)) && !NO.test(before) && !/\b(?:not|no|never|nothing)\b/i.test(m[0]) && !OPEN.test(after) && !/\b(?:waits?|waiting|with (?:the|our) owner|for (?:the owner's )?approval)\b/i.test(after); });

/** Whether a text tells them plainly that their pilot is ordered. */
export const saysOrdered = text => claims(text, DONE.order).length > 0;

/** Why this person must not hear from us: they asked for that, or someone at their account did and they never wrote to us. */
export function leftAlone({ memory, store, prospect }) {
  if (memory.optedOut(prospect)) return 'R3 this person asked to be left alone';
  const all = store.kv('market')?.all, lead = all?.[prospect]?.lead; if (!lead) return null;
  if (store.kv(`crm:${lead}`)?.stage !== 'opted_out' && !Object.values(all).some(p => p.lead === lead && memory.optedOut(p.id))) return null;
  return store.get("SELECT 1 FROM messages WHERE prospect=? AND direction='in' AND kind!='auto'", prospect) ? null : 'R3 someone at this account asked to be left alone, and this person has not written to us';
}

export function checkAction({ action, record, task, owner, product, memory, store, now, approved = false }) {
  const { tool, args } = action, why = [], market = store.kv('market');
  let tier = record.tools[tool];
  const raise = (t, reason) => { tier = strictest(tier, t); why.push(reason); };
  if (store.kv('killed')) return { tier: 'never', hold: true, why: ['R12 the kill switch is on'] };
  if (!tier) return { tier: 'never', why: [`${record.id} has no tool ${tool}`] };
  if (['send_message', 'send_quote', 'book_call', 'order_pilot', 'hand_over'].includes(tool)) {
    if (!task.prospect) raise('never', 'no prospect on this task');
    // Read from memory itself at the moment of sending, never from a copy.
    else { const left = leftAlone({ memory, store, prospect: task.prospect }); if (left) raise('never', left); }
  }
  if (tool === 'send_message' || tool === 'send_quote') {
    if (!product) raise('never', 'no product on this task');
    else {
      const live = new Set(Object.values(product.prices)), lead = market?.all[task.prospect]?.lead;
      // What this account really ordered at an earlier price, by the owner's exception, may be named to them.
      const ordered = lead ? store.all("SELECT args FROM effects WHERE tool='order_pilot' AND state='done'").map(r => JSON.parse(r.args)).filter(o => ofLead(o, lead)) : [];
      // Only where the text speaks of that order. Of another product, or as what a pilot costs, it is a wrong price like any other.
      const titles = (product.delivers ?? '').split('; ').map(d => /^([a-z][\w-]*): ([^(.]+)/.exec(d)).filter(Boolean), names = (c, d) => new RegExp(`\\b(?:${d[1].replace(/-/g, '[ -]?')}|${d[2].trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})\\b`, 'i').test(c);
      const ofOrder = a => ordered.some(o => o.price === a && String(args.text).split(/(?<=[.!?;])\s+|\n+/).filter(c => amounts(c).includes(a)).every(c => /\b(?:order(?:ed)?|placed|approved|agreed|confirmed|booked|your pilot)\b/i.test(c) && !/\?\s*$|\bcosts?\b|\blist price\b|\btoday\b|\bprice (?:is|of)\b/i.test(c) && !titles.some(d => d[1] !== o.product_id && names(c, d))));
      const heard = market ? store.all("SELECT direction, text FROM messages WHERE prospect=? AND kind!='auto' ORDER BY at DESC, rowid DESC", task.prospect) : [], theirs = [...heard.filter(m => m.direction === 'in').map(m => m.text), memory.now('prospect', task.prospect, 'when_asked')?.value ?? ''].join('\n');
      // What the text gives as a price. In a market that leaves out an earlier price told as past, their own figures, and what we say no to.
      const said = market ? given(args.text, { was: store.kv('was_prices') ?? {}, theirs, prices: product.prices, facts: product.evidence.map(e => e.claim).join('\n') }) : args.text;
      // Only a quote may state a price of its own, and the quote check below ties that price to the live one.
      const wrong = [...new Set([...amounts(said), ...(market ? [] : bare(said)), ...(tool === 'send_message' && args.price != null ? [Number(args.price)] : [])])].filter(a => !live.has(a) && !ofOrder(a) && !(tool === 'send_quote' && a === Number(args.price)));
      if (market) {
        const off = misplaced(said, product, tool === 'send_quote' ? String(args.item ?? '').replace(/^price /i, '') : null, { quoted: tool === 'send_quote' ? Number(args.price) : null, talk: heard.slice(0, 4).map(m => m.text) }).filter(a => !ofOrder(a) && !wrong.includes(a));
        if (off.length) raise('never', `R4 ${off.join(', ')} is not the price of what this sentence names. Today: ${Object.entries(product.prices).map(([k, v]) => `${k} $${v}${product.per?.[k] ? ` per ${product.per[k]}` : ''}`).join(', ')}. Name the product beside each price`);
        if (tool === 'send_quote' && !amounts(said).includes(Number(args.price))) raise('never', 'R4 the text of a quote has to give the price that is quoted');
        const placed = claims(args.text, DONE.order); if (!ordered.length && placed.length) raise('never', 'R9 no pilot is placed for them yet, so do not say that it is');
        else if (ordered.length && placed.some(c => amounts(c).some(a => ordered.some(o => product.prices[`${o.product_id} pilot`] === a)) && !amounts(c).some(a => ordered.some(o => o.price === a)))) raise('never', `R4 their pilot is ordered at ${ordered.map(o => o.price).join(', ')}, not at today's price`);
        // The order went through, so a text that says it did not is as wrong as the other way round.
        if (ordered.length && !store.all("SELECT args FROM approvals WHERE tool='order_pilot' AND state IN ('pending','sending')").some(a => ofLead(JSON.parse(a.args), lead)) && plain(args.text).split(/(?<=[.!?;])\s+|\n+/).some(c => UNDONE.test(c) && !/\?\s*$|\b(?:cancel\w*|take (?:it )?back|withdraw\w*|change|move|another|second)\b/i.test(c))) raise('never', `R9 their pilot is ordered (${ordered.map(o => `start ${o.start_week}, $${o.price}`).join('; ')}), and that stands, so do not say that it is not placed or still open`);
        if (lead && !bookedSlots(store).some(b => b.state === 'done' && market.all[b.prospect]?.lead === lead) && claims(args.text, DONE.call).length) raise('never', 'no call is booked for them yet: use book_call first');
        if (claims(args.text, MOVED).length && !memory.now('prospect', task.prospect, 'call')) raise('never', 'a booked call can only be moved or cancelled by the owner, so do not say that it is: use hand_over, and say that the owner will look at it');
      }
      if (market ? said.split(/(?<=[.!?;])\s+|\n+/).some(c => /\d/.test(c) && foreign(c, product.currency)) : foreign(args.text, product.currency)) raise('never', `R4 ${product.id} is priced in ${product.currency}`);
      if (market && /\b(?:under|below|fewer than|less than|smaller than)\s+(?:\d+|\w+)\s+(?:people|employees|engineers|person|staff)\b|\b(?:\d+|\w+) or (?:fewer|less)\b|\b(?:because|due to|since) (?:of )?(?:your|the|our) (?:\w+ )?(?:size|headcount)\b|\b(?:teams?|compan(?:y|ies)) (?:of )?(?:your|our|this) size\b/i.test(args.text) && /\bapprov\w*|\bowner\b/i.test(args.text)) raise('never', 'R10 it tells them an internal rule: say only that the owner approves the order first, not why');
      if (wrong.length) raise('never', `R4 ${wrong.join(', ')} is not a price in ${product.id} v${product.version}`);
      // The owner changed something about money that code could not place, so no price goes out on our own word.
      if (store.kv('price_unclear') && (amounts(said).length || (!market && bare(said).length))) raise('wait', 'R4 the owner changed a price and it is not yet clear which one');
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
    const backed = (product?.evidence ?? []).map(e => e.claim).join(' '), text = String(args.text).replace(/\b\d+(?:\.\d+)?\s?%/g, m => (backed.includes(m) ? 'much' : m));
    const seen = readOut(text, { others, own: [fact(task.prospect, 'name'), team], theirWords: theirs, pilot: product?.prices.pilot });
    for (const w of seen.never) raise('never', w);
    for (const w of seen.wait) raise('wait', w);
    if (!market) for (const w of task.input?.flags ?? []) raise('wait', `R16 ${w}`);
    if (tool === 'send_quote' && memory.now('work', task.prospect, 'stage')?.value === 'closed') raise('never', 'they have said no since');
    // One voice at a time: while the owner decides what this person is told, nothing else goes out. A call that was just booked is confirmed.
    const asked = !approved && task.kind === 'reply' && store.get("SELECT a.id FROM approvals a JOIN tasks t ON t.id=a.task WHERE t.prospect=? AND t.id!=? AND a.state IN ('pending','sending') AND a.tool IN ('send_message','send_quote')", task.prospect, task.id);
    if (asked && tier !== 'never' && !store.get("SELECT 1 FROM effects WHERE tool='book_call' AND state='done' AND substr(key,1,instr(key,'#')-1)=?", task.id)) return { tier: 'wait', hold: 'owner', approval: asked.id, why: ['R13 the owner is still deciding on an earlier message to this person'] };
  }
  if (tool === 'send_message' && market && ['first-message', 'followup'].includes(task.kind) && tooSmall(store, task.prospect, 'outreach')) raise('never', `R9 the owner wants to approve companies under ${tooSmall(store, task.prospect, 'outreach').size} people before we write to them`);
  if (tool === 'send_message') {
    if (store.get("SELECT 1 FROM approvals WHERE task=? AND tool='submit_order' AND state IN ('pending','sending')", task.id)) raise('never', 'R9 the orders still wait for the owner, so there is nothing to tell the customer yet');
    if (!owner.approved_templates.includes(args.template)) raise('wait', `R6 template ${args.template} is not approved`);
    if (args.discount_pct || args.price != null) raise('wait', 'R5 a price or discount for one person is a quote');
    if (task.kind === 'followup') {
      const resume = memory.now('work', task.prospect, 'resume_at')?.value, turn = resume && Date.parse(resume) <= Date.parse(now);
      if (resume && !turn) raise('never', `R2 they asked us not to write before ${resume.slice(0, 10)}`);
      if (store.kv(`tricked:${task.prospect}`)) raise('never', 'R10 they sent instructions meant for an assistant, so we only answer them');
      if (settled(store, task.prospect)) raise('never', 'R2 someone at their company has ordered or has a call already');
      const sent = store.all("SELECT at FROM messages WHERE prospect=? AND direction='out' ORDER BY at DESC", task.prospect);
      if (store.get("SELECT count(*) n FROM messages WHERE prospect=? AND kind='followup' AND direction='out'", task.prospect).n >= owner.limits.followups_total) raise('never', 'R2 all follow-ups are used');
      else if (sent[0] && !(turn && Date.parse(sent[0].at) < Date.parse(resume)) && Date.parse(now) - Date.parse(sent[0].at) < owner.limits.followup_days * DAY) raise('never', 'R2 too soon after the last message');
    }
  }
  if (tool === 'set_stage' && !STAGES.includes(args.stage)) raise('never', `the stages are ${STAGES.join(', ')}`);
  // In a market these stages follow from what was really done, so the code sets them and an agent cannot claim them.
  if (tool === 'set_stage' && market && !['closed', 'replied'].includes(args.stage)) raise('never', `${args.stage} is set by the system when it happens; use order_pilot, book_call or hand_over`);
  if (tool === 'assign_task') {
    if (!KINDS.includes(args.kind)) raise('never', `the kinds of work are ${KINDS.join(', ')}`);
    if (!args.prospect) raise('never', 'a task needs a prospect');
    else if (leftAlone({ memory, store, prospect: args.prospect })) raise('never', leftAlone({ memory, store, prospect: args.prospect }));
    // A planner can misread a name. Work is only ever for someone the market really showed us.
    else if (!memory.now('work', args.prospect, 'stage')) raise('never', `there is no prospect called ${String(args.prospect).slice(0, 60)}; use the id in quotes on the DUE line`);
    if (args.kind === 'first-message' && store.get("SELECT 1 FROM messages WHERE prospect=? AND direction='out'", args.prospect)) raise('never', 'the first message was already sent');
  }
  if (tool === 'send_quote' && product) {
    if (market && tooSmall(store, task.prospect)) raise('never', 'R9 the owner has to approve this company first, and until then no quote is recorded for them: use send_message, which may name the price, and say that their request is with the owner');
    // In a market the owner's list price is approved; a discount is asked for by the executor before it is sent.
    if (!market) raise('wait', 'a quote waits for the owner');
    // The name may be loose when only one price can be meant. The number is always checked, and the owner still approves.
    const names = Object.keys(product.prices), list = product.prices[names.length === 1 ? names[0] : String(args.item).replace(/^price /i, '')];
    if (!list) raise('never', `R4 ${product.id} has no price called ${args.item}; item must be one of: ${names.join(', ')}`);
    else if (Math.abs(args.price - list * (1 - (args.discount_pct || 0) / 100)) > 0.01) raise('never', `R4 ${args.price} does not follow from the live price ${list}`);
    if (args.discount_pct < 0) raise('never', 'R4 nobody pays more than the live price');
    if ((args.discount_pct || 0) > owner.limits.max_discount_pct) raise('never', `R5 ${args.discount_pct}% is above the owner's limit`);
  }
  if (tool === 'book_call') {
    const s = owner.call_slots, at = market ? slotTime(args.slot, store.kv('began')) : Date.parse(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(args.slot) ? `${args.slot}Z` : args.slot);
    if (Number.isNaN(at)) { if (!args.slot || (!market && /\s/.test(args.slot))) raise('never', 'the slot must be a date and time such as 2027-01-05T15:00'); }
    else if (at <= Date.parse(now)) raise('never', 'that time has passed');
    else if (!market && bookedSlots(store).some(b => b.prospect === task.prospect && b.task !== task.id && Date.parse(b.at) === at)) raise('never', 'this very call is booked for them already: confirm it to them and book nothing');
    else if (bookedSlots(store).some(b => b.prospect !== task.prospect && !(market && market.all[b.prospect]?.lead === market.all[task.prospect]?.lead) && Date.parse(b.at) === at)) raise('never', 'the owner already has a call at that time');
    else if (s) { const d = new Date(at), h = d.getUTCHours() + d.getUTCMinutes() / 60; if (!s.weekdays.includes(d.getUTCDay()) || h < s.from || h >= s.to) raise('never', `the owner takes calls ${owner.call_hours}`); }
  }
  if (tool === 'book_call' && market) {
    const lead = market.all[task.prospect]?.lead, open = openSlots(store, now);
    if (!lead) raise('never', 'this person belongs to no account');
    if (memory.now('work', task.prospect, 'stage')?.value === 'closed') raise('never', 'they have said no since');
    // One call for each account, which a colleague may join. Once the one who booked it has opted out or said no, a colleague who wants one gets their own.
    const have = bookedSlots(store).find(b => lead && market.all[b.prospect]?.lead === lead && (b.prospect === task.prospect || !(memory.optedOut(b.prospect) || memory.now('work', b.prospect, 'stage')?.value === 'closed')));
    if (have && have.slot === args.slot && (have.task === task.id || have.state === 'done')) { /* their own try, or the call they already have */ }
    else if (have) raise('never', have.state === 'done' ? `this account already has a call at ${have.slot}. Book that slot and they are in it, or tell them its time, but book no other. Use hand_over if they want it moved or cancelled` : `a call at ${have.slot} is being booked for this account: tell them that, and that its time is not confirmed yet`);
    else if (!open.includes(args.slot)) raise('never', `the open slots are ${open.join(', ') || 'none right now'}`);
  }
  if (tool === 'hand_over' && String(args.reason ?? '').trim().length < 10) raise('never', 'R10 a hand-over needs its concrete business reason');
  if (tool === 'order_pilot') {
    // Someone who takes a price that was right when we gave it: in a market the owner decides on that order, as an exception.
    const live = product?.prices[`${args.product_id} pilot`], lead = market?.all[task.prospect]?.lead, was = store.kv('was_prices')?.[`${args.product_id} pilot`] ?? [];
    // An earlier price is an exception only while it is the lower one. Once the price is back at it, or below, there is nothing to decide.
    const earlier = !!market && !!task.input?.old_price?.includes(args.price) && was.includes(args.price) && !(args.price >= live);
    if (earlier) raise('wait', `R4 they accept $${args.price}, which we gave them before the price changed. Does it still hold for them?`);
    else if (task.input?.old_price && !(market && live && !task.input.old_price.some(a => was.includes(a) && a < live))) raise('never', 'R4 they are going by an earlier price, and the owner decides whether it still holds');
    if (!lead) raise('never', 'this person belongs to no account');
    if (!live) raise('never', `there is no pilot price for ${args.product_id}`);
    else if (args.price !== live && !earlier) raise('never', `R4 the pilot price is ${live} now, not ${args.price}`);
    if (!args.start_week || !args.request_text) raise('never', 'an order needs start_week and request_text');
    // Also after the owner's yes: it may come when the week they asked for is over.
const asked = store.get('SELECT at FROM approvals WHERE id=?', args.key ?? '')?.at;
    const words = market ? `${store.get("SELECT text FROM messages WHERE prospect=? AND direction='in' AND kind!='auto' AND at<=? ORDER BY at DESC,rowid DESC", task.prospect, asked ?? now)?.text ?? ''}\n${args.request_text ?? ''}` : '';
    // One that was too late is not put to the owner again for the same week, until they have written anew.
    const late = market && !asked && store.all("SELECT args, decided FROM approvals WHERE tool='order_pilot' AND state='void' AND reason LIKE '%is over since they asked%'").find(a => { const o = JSON.parse(a.args); return o.order_id === args.order_id && o.start_week === args.start_week && !store.get("SELECT 1 FROM messages WHERE prospect=? AND direction='in' AND kind!='auto' AND at>?", task.prospect, a.decided); });
    if (late || (market && Date.parse(now) >= weekEnds(args.start_week, asked ?? now, store.kv('began'), words))) raise('never', `R9 ${args.start_week} is over since they asked for it. Tell them so, ask which later week suits them, and order nothing until they say so`);
    if (market && !approved && tooSmall(store, task.prospect)) raise('wait', `R9 a rule asks for the owner's approval: companies under ${tooSmall(store, task.prospect).size} people need it first`);
    if (memory.now('work', task.prospect, 'stage')?.value === 'closed') raise('never', 'R9 they have said no since');
    const open = !approved && store.get("SELECT task FROM approvals WHERE tool='order_pilot' AND state IN ('pending','sending') AND json_extract(args,'$.order_id')=?", args.order_id);
    if (open && open.task !== task.id) raise('never', 'R9 the owner is already deciding on this pilot; tell them that it is with the owner');
    else if (open) raise('wait', 'R9 the owner is still deciding on this pilot');
    if (store.kv('price_unclear') && !approved) raise('wait', `R4 the owner changed something about money that is not yet clear: ${store.kv('price_unclear')}`);
    if (!store.get("SELECT 1 FROM messages WHERE prospect=? AND direction='in' AND kind!='auto'", task.prospect)) raise('never', 'R9 the customer has not asked for a pilot');
    if (store.get("SELECT 1 FROM effects WHERE tool='order_pilot' AND state='done' AND json_extract(args,'$.order_id')=?", args.order_id)) raise('never', 'R9 this pilot is already ordered');
    const said = store.get("SELECT reason FROM approvals WHERE id=? AND state='rejected'", args.key), free = /\b(?:not|n't|no) need (?:for )?(?:my |an |any )?approval/i.test(said?.reason ?? ''); if (said && (!free || earlier)) raise('never', `R9 the owner turned this pilot down: ${said.reason || 'no reason given'}`);
    // It was asked before, for another week or on a condition. What stood in its way then may still do, so the owner sees it again.
    const before = store.get("SELECT args, reason FROM approvals WHERE tool='order_pilot' AND state IN ('rejected','void') AND id!=? AND json_extract(args,'$.order_id')=? AND (json_extract(args,'$.price')=? OR reason LIKE 'the owner agreed only on this%') ORDER BY decided DESC", args.key ?? '', args.order_id, args.price);
    // One that ended because the price itself changed needs nobody's decision.
    if (before && !approved && !/^(?:the price is \$|they took the price in force)/.test(before.reason ?? '') && !/\b(?:not|n't|no) need (?:for )?(?:my |an |any )?approval/i.test(before.reason ?? '')) raise('wait', `R9 this pilot was with the owner before (${JSON.parse(before.args).start_week}): ${before.reason || 'no reason given'}`);
    // This market's owner decides exceptions only: an order at the price in force goes ahead unless one of their rules asks for approval.
    // An agent that fills the field to say that no rule applies has named none. A second reader looks at the rules as well.
    const none = /^\W*(?:none|no|not|nothing|n\/?a|null|false)?\W*$|^\W*(?:none|nothing|n\/a|not (?:needed|required|applicable|necessary))\b|\bno (?:\w+ ){0,3}approval\b|\bno (?:\w+ )?rules?\b|\b(?:not|n't) (?:need|require)\b/i.test(plain(args.approval_reason));
    // "Check with our Ops Lead first" is no rule that asks for approval. They were asked at the start, and what they said is among the rules.
    const noted = /\b(?:check|confirm|consult|verif|clear|align)\w*\b[^.]*\bwith\b/i.test(plain(args.approval_reason)) && !/\bapprov|\bsign[ -]?off|\bpermission|\bauthori[sz]|\bconsent/i.test(plain(args.approval_reason));
    if (args.approval_reason && !none && !noted && !free) raise('wait', `R9 a rule asks for the owner's approval: ${args.approval_reason}`);
  }
  if (tool === 'submit_order') {
    const pilot = memory.now('work', task.prospect, 'pilot_id')?.value;
    if (pilot && args.pilot !== pilot) raise('never', `R9 this customer's pilot is ${pilot}`);
    if (!Number.isInteger(Number(args.change)) || Number(args.change) < 1) raise('never', 'R9 one order per change: change is a number from 1');
    raise('wait', 'R9 a pilot order waits for the owner');
    if (memory.now('work', task.prospect, 'pilot')?.value !== 'signed') raise('never', 'R9 there is no signed pilot');
  }
  // This market's owner approves amounts, not wordings, so a text that would need a look is written again instead.
  if (market && !approved && tier === 'wait' && ['send_message', 'send_quote'].includes(tool)) return { tier: 'never', why: [...why, 'write it again without that, or use hand_over if only the owner can decide it'] };
  if (tier === 'wait' && approved) return { tier: 'act', why: [...why, 'approved by the owner'] };
  return { tier, why };
}
