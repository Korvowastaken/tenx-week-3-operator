// Context assembly: what one agent sees for one task, built from its recipe. Facts are read from their one source at this
// moment. The parts an agent must not lose (rules, offer, promises) are never cut; history is cut from the oldest end.
import { AUTHORITY, elsewhere, ofLead, tooSmall, pipeline, pipelineLines, bookedSlots, openSlots, slotDay } from './pipeline.mjs';
const tokens = s => Math.ceil(s.length / 4);
const quote = s => `<quoted>\n${String(s).replace(/<\/?quoted>/gi, '')}\n</quoted>`;
const BRIEF = 8000;
export const KEEP = new Set(['rules', 'offer', 'promises', 'goal', 'market']);

export function assemble({ record, task, registry, memory, store, now = new Date().toISOString() }) {
  const owner = registry.owner();
  const product = task.input.product ? registry.product(task.input.product) : null;
  const who = task.prospect;
  /** The slots a call can have, on which weekday they are, and the call this account has. */
  const slots = (m, p) => { const open = openSlots(store, now), day = s => { const d = slotDay(s, store.kv('began')); return d && `${s} is on ${d}`; }, have = p?.lead && bookedSlots(store).find(b => b.state === 'done' && m.all[b.prospect]?.lead === p.lead);
    return [store.kv('slots_down') ? 'Open call slots: the calendar does not answer right now. If they want a call, use book_call all the same, with the slot first-open: it is kept, and booked when the calendar is back' : `Open call slots: ${open.join(', ') || 'none right now'}`, ...(open.some(day) && !store.kv('slots_down') ? [`Their days: ${open.map(day).filter(Boolean).join(', ')}`] : []), ...(have ? [`This account has a call at ${have.slot}${slotDay(have.slot, store.kv('began')) ? ` (${slotDay(have.slot, store.kv('began'))})` : ''}, asked for by ${have.prospect === who ? 'the person of this task' : m.all[have.prospect].name}`] : [])]; };
  /** What the owner's side said, in at most six tenths of the budget. An older answer of a person who has answered again goes first, then the oldest of the rest, and the agent is told so. */
  const insiders = () => {
    let list = memory.list('business', 'insiders'), left = 0; const most = record.context.budget_tokens * 0.6, line = e => `The owner's side said (${e.key}): ${e.value}`, person = e => /^(.+?, .+?), (?:at the start|after change)/.exec(e.key)?.[1];
    while (list.length > 1 && tokens(list.map(line).join('\n')) > most) { const old = list.findIndex((e, i) => person(e) && list.slice(i + 1).some(x => person(x) === person(e))); list = list.toSpliced(Math.max(0, old), 1); left++; }
    return [...(left ? [`${left} older answers or changes of the owner's side are not shown here. Use hand_over when a question may turn on one of them`] : []), ...list.map(line)];
  };
  const build = {
    rules: () => ({ v: `owner v${owner.version}`, lines: [`Today: ${new Date(now).toISOString().slice(0, 10)} (${new Date(now).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' })})`, `Owner's call hours: ${owner.call_hours}`, ...(record.tools.book_call ? [`Call times already taken by others: ${bookedSlots(store).filter(b => b.at > now && b.prospect !== who).map(b => b.slot).join(', ') || 'none'}`, ...(store.kv('market') ? [] : bookedSlots(store).filter(b => b.at > now && b.prospect === who).map(b => `This person has a call booked at ${b.slot}. That time is theirs, so confirm it and never call it taken`))] : []), `Voice: ${owner.voice}`, `Approved templates: ${owner.approved_templates.join(', ')}`, `A discount above ${owner.limits.max_discount_pct}% is never allowed.`, ...owner.rules.map(r => `${r.id} ${r.text}`)] }),
    goal: () => ({ v: `owner v${owner.version}`, lines: [`${owner.goal.text}. Target: ${owner.goal.target} ${owner.goal.measure} in ${owner.goal.days} days. Now: ${store.get("SELECT count(*) n FROM effects WHERE tool='book_call' AND state='done'").n}.`] }),
    offer: () => product && { v: `${product.id} v${product.version}`, lines: [`${product.delivers}.`, ...Object.entries(product.prices).map(([k, v]) => `Price ${k}: ${product.currency} ${v}${product.per?.[k] ? ` per ${product.per[k]}` : ''}`), product.delivery.channel === 'market' ? 'How long the work takes, and any lead time the owner\'s side did not name, is not stated.' : `Time: work starts within ${product.capacity.lead_time_days} days of a signed order. The number of customers we can run a pilot for at once: ${product.capacity.pilots}. How long one change takes is not stated.`, ...(product.pilot_terms ? [`Pilot: ${product.pilot_terms}`] : []),
      ...product.evidence.map(e => `Claim ${e.id}: ${e.claim}`), ...product.limits.map(l => `Limit: ${l}`), ...product.objections.map(o => `If asked "${o.asks}": ${o.answer}`)] },
    fit: () => product && { v: `${product.id} v${product.version}`, lines: [`A team fits when: ${product.fits.join('; ')}`, ...product.limits.map(l => `Limit: ${l}`)] },
    // What this market's CRM, calendar and owner's people say, read at this moment.
    market: () => { const m = store.kv('market'), p = m?.all[who]; if (!m) return null; const placed = store.all("SELECT args FROM effects WHERE tool='order_pilot' AND state='done'").map(r => JSON.parse(r.args)).filter(o => p?.lead && ofLead(o, p.lead)), mates = Object.values(m.all).filter(x => x.lead && x.lead === p?.lead && x.id !== who);
      return { v: 'crm', lines: [`The run is on day ${Math.floor((Date.parse(now) - Date.parse(store.kv('began') ?? now)) / 86400000)}, counted from day 0. By the calendar it is week ${Math.ceil(new Date(now).getUTCDate() / 7)} of ${new Date(now).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' })}.`, ...(tooSmall(store, who) ? [`This company has fewer than ${tooSmall(store, who).size} people, so the owner has to approve an order first: use order_pilot with that rule in approval_reason, which puts the request to them. Tell the customer only that the owner approves it first, never that their size is the reason`] : []), ...(elsewhere({ store, memory, prospect: who }) ? [`Pilots that other companies have ordered, by start week: ${elsewhere({ store, memory, prospect: who })}. A week that is full by the limit of the owner's side is closed`] : []), ...slots(m, p), ...(p?.lead ? [`Account ${p.lead}, ${p.company}, ${p.size} people. CRM stage: ${store.kv(`crm:${p.lead}`)?.stage ?? 'new'}`] : ['This person belongs to no account in the CRM.']),
        ...mates.map(x => `Also at ${p.company}: ${x.name}, ${x.title}${memory.optedOut(x.id) ? ', asked to be left alone. That holds for them only, not for the person of this task' : ''}`),
        ...mates.map(x => [x, memory.now('prospect', x.id, 'when_asked')?.value]).filter(([, v]) => v && AUTHORITY.test(v)).map(([x, v]) => `${x.name} told us, when asked who decides there: ${quote(v)}`),
        ...placed.map(o => `Pilot order ${o.order_id} is placed: $${o.price}, start ${o.start_week}. It stands at that price, whatever changed since.`),
        ...store.all("SELECT args, state, reason FROM approvals WHERE tool='order_pilot' ORDER BY at,rowid").filter(a => p?.lead && ofLead(JSON.parse(a.args), p.lead) && !placed.some(o => o.order_id === JSON.parse(a.args).order_id)).map(a => { const o = JSON.parse(a.args); return `Pilot order ${o.order_id} ($${o.price}, ${o.start_week}): ${{ pending: 'waits for the owner', sending: 'approved, being placed', approved: 'approved and placed', rejected: `turned down by the owner: ${a.reason}`, void: `not placed${a.reason ? `, ${a.reason}` : ''}`, owner: 'the owner looks into whether it was placed' }[a.state] ?? a.state}`; }),
        ...insiders()] }; },
    pipeline: () => ({ v: 'memory', lines: pipelineLines(pipeline({ store, memory, owner, now })) }),
    // What the owner changed or turned down before, newest first, so later work reflects it.
    lessons: () => ({ v: 'memory', lines: memory.list('business', 'owner').filter(e => e.key.startsWith('edit:')).slice(-8).map(e => `${e.at.slice(0, 10)}: ${e.value}`) }),
    forecast: () => ({ v: 'memory', lines: memory.list('work', 'forecast').slice(-8).map(e => `${e.key}: ${e.value}`) }),
    promises: () => who && { v: 'memory', lines: memory.list('work', who).filter(e => e.key.startsWith('promise:')).map(e => `Promised ${e.at.slice(0, 10)}: ${e.value}`) },
    prospect: () => who && { v: 'memory', lines: memory.list('prospect', who).map(e => `${e.key}: ${e.value} (${e.source}, ${e.at.slice(0, 10)})`) },
    thread: () => who && { v: 'messages', lines: store.all('SELECT direction,text,at FROM messages WHERE prospect=? ORDER BY at,rowid', who).map(m => m.direction === 'in' ? `They wrote ${m.at.slice(0, 10)}: ${quote(m.text)}` : `We wrote ${m.at.slice(0, 10)}${m.direction === 'maybe' ? ' (it may not have reached them)' : ''}: ${m.text}`) },
  };
  let left = record.context.budget_tokens;
  const parts = [];
  for (const source of [...record.context.sources].sort((a, b) => KEEP.has(b) - KEEP.has(a))) {
    const got = build[source]?.(); if (!got?.lines.length) continue;
    let lines = got.lines, cut = 0;
    if (!KEEP.has(source)) while (lines.length && tokens(lines.join('\n')) > left) { lines = lines.slice(1); cut++; }
    const size = tokens(lines.join('\n'));
    if (KEEP.has(source) && size > left) throw new Error(`${record.id}: ${source} does not fit in ${record.context.budget_tokens} tokens`);
    left -= size; parts.push({ source, version: got.v, tokens: size, cut, text: lines.join('\n') });
  }
  // The owner's words for this run. Outside the budget, because it must never push out the offer or the thread; long ones are cut and marked.
  const brief = memory.now('business', 'brief', 'brief')?.value;
  if (brief) parts.unshift({ source: 'brief', version: 'start of the run', tokens: tokens(brief.slice(0, BRIEF)), cut: Math.max(0, brief.length - BRIEF), text: `What the owner told the whole team at the start. Do only your own part of it. The offer and the rules below are newer and win.\n${brief.slice(0, BRIEF)}` });
  return { system: `${record.role}\n${record.instructions}`, text: parts.map(p => `## ${p.source}\n${p.text}`).join('\n\n'), product, owner,
    manifest: { sources: parts.map(({ text, ...p }) => p), tokens: record.context.budget_tokens - left, kept_out: Object.keys(build).filter(s => !record.context.sources.includes(s)) } };
}
