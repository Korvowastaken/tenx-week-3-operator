// Context assembly: what one agent sees for one task, built from its recipe. Facts are read from their one source at this
// moment. The parts an agent must not lose (rules, offer, promises) are never cut; history is cut from the oldest end.
import { pipeline, pipelineLines, bookedSlots } from './pipeline.mjs';
const tokens = s => Math.ceil(s.length / 4);
const quote = s => `<quoted>\n${String(s).replace(/<\/?quoted>/gi, '')}\n</quoted>`;
const BRIEF = 8000;
export const KEEP = new Set(['rules', 'offer', 'promises', 'goal']);

export function assemble({ record, task, registry, memory, store, now = new Date().toISOString() }) {
  const owner = registry.owner();
  const product = task.input.product ? registry.product(task.input.product) : null;
  const who = task.prospect;
  const build = {
    rules: () => ({ v: `owner v${owner.version}`, lines: [`Today: ${new Date(now).toISOString().slice(0, 10)} (${new Date(now).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' })})`, `Owner's call hours: ${owner.call_hours}`, ...(record.tools.book_call ? [`Call times already taken: ${bookedSlots(store).filter(b => b.at > now).map(b => b.slot).join(', ') || 'none'}`] : []), `Voice: ${owner.voice}`, `Approved templates: ${owner.approved_templates.join(', ')}`, `A discount above ${owner.limits.max_discount_pct}% is never allowed.`, ...owner.rules.map(r => `${r.id} ${r.text}`)] }),
    goal: () => ({ v: `owner v${owner.version}`, lines: [`${owner.goal.text}. Target: ${owner.goal.target} ${owner.goal.measure} in ${owner.goal.days} days. Now: ${store.get("SELECT count(*) n FROM effects WHERE tool='book_call' AND state='done'").n}.`] }),
    offer: () => product && { v: `${product.id} v${product.version}`, lines: [`${product.delivers}.`, ...Object.entries(product.prices).map(([k, v]) => `Price ${k}: ${product.currency} ${v}`), `Time: work starts within ${product.capacity.lead_time_days} days of a signed order. The number of customers we can run a pilot for at once: ${product.capacity.pilots}. How long one change takes is not stated.`, ...(product.pilot_terms ? [`Pilot: ${product.pilot_terms}`] : []),
      ...product.evidence.map(e => `Claim ${e.id}: ${e.claim}`), ...product.limits.map(l => `Limit: ${l}`), ...product.objections.map(o => `If asked "${o.asks}": ${o.answer}`)] },
    fit: () => product && { v: `${product.id} v${product.version}`, lines: [`A team fits when: ${product.fits.join('; ')}`, ...product.limits.map(l => `Limit: ${l}`)] },
    pipeline: () => ({ v: 'memory', lines: pipelineLines(pipeline({ store, memory, owner, now })) }),
    // What the owner changed or turned down before, newest first, so later work reflects it.
    lessons: () => ({ v: 'memory', lines: memory.list('business', 'owner').filter(e => e.key.startsWith('edit:')).slice(-8).map(e => `${e.at.slice(0, 10)}: ${e.value}`) }),
    forecast: () => ({ v: 'memory', lines: memory.list('work', 'forecast').slice(-8).map(e => `${e.key}: ${e.value}`) }),
    promises: () => who && { v: 'memory', lines: memory.list('work', who).filter(e => e.key.startsWith('promise:')).map(e => `Promised ${e.at.slice(0, 10)}: ${e.value}`) },
    prospect: () => who && { v: 'memory', lines: memory.list('prospect', who).map(e => `${e.key}: ${e.value} (${e.source}, ${e.at.slice(0, 10)})`) },
    thread: () => who && { v: 'messages', lines: store.all('SELECT direction,text,at FROM messages WHERE prospect=? ORDER BY at,rowid', who).map(m => m.direction === 'in' ? `They wrote ${m.at.slice(0, 10)}: ${quote(m.text)}` : `We wrote ${m.at.slice(0, 10)}: ${m.text}`) },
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
