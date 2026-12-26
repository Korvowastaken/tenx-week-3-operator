// A plain log of one run for reading afterwards: everything that came in, word for word, and what each thing led to.
// Usage: node viewer/inbox.mjs <run id> [--follow]   It writes var/inbox/<run id>.md, reads only what we already record, and calls nobody.
import fs from 'node:fs';
import path from 'node:path';
import { load } from './story.mjs';
const ROOT = path.join(import.meta.dirname, '..'), HOME = path.resolve(process.env.OPERATOR_HOME || path.join(ROOT, 'var'));

/** calls: what the front door recorded, in order. run: the session as story.mjs loads it. */
export function inbox(run, calls) {
  const name = id => run.people[id]?.name ?? id ?? 'nobody named', when = at => String(at ?? '').slice(0, 16).replace('T', ' '), quote = t => String(t).split('\n').map(l => `> ${l}`).join('\n'), lines = [], odd = [];
  const own = new Map(run.messages.map(m => [m.id, m])), began = calls[0]?.args.virtual_now, day = at => (began && at ? Math.floor((Date.parse(at) - Date.parse(began)) / 86400000) + 1 : '?');
  const seen = new Set();
  const tell = r => {
    const d = r.detail ?? {}; seen.add(r.id); if (!Object.keys(d).length) return null;
    if (r.step === 'model') return `- **${r.agent} agent decided** (${d.model}): ${d.reason}`;
    if (['check', 'order_check'].includes(r.step)) { const found = Object.entries(d.said ?? {}).filter(([, v]) => typeof v === 'string' && v.trim()); return `- ${r.step === 'check' ? 'Message' : 'Order'} checker (${d.model}): ${found.length ? found.map(([k, v]) => `${k}: "${v}"`).join('; ') : 'nothing found'}`; }
    if (r.step === 'policy' && d.tier !== 'act') { if (d.tier === 'never') odd.push(`Day ${day(r.at)}, ${name(run.taskWho?.get(r.task))}: our rules stopped ${d.tool}: ${d.why.join('; ')}`); return `- Rules, ${d.tool}: **${d.tier === 'never' ? 'stopped' : d.tier === 'wait' ? 'ask the owner' : d.tier}**: ${d.why.join('; ')}`; }
    if (r.step === 'action') return `- **Did ${d.tool}**${d.args?.text ? `:\n${quote(d.args.text)}` : `: ${JSON.stringify(d.args)}`}`;
    if (r.step === 'error') { odd.push(`Day ${day(r.at)}, ${r.task}: ${d.error}`); return `- **Error**: ${d.error}`; }
    if (r.step === 'quiet') return `- Stayed quiet: ${d.why}`; if (r.step === 'decision') return `- **The owner decided: ${d.state}**${d.reason ? `: ${d.reason}` : ''}`; if (r.step === 'opt_out') return `- **${name(d.prospect)} is left alone from now on** (${d.source})`; if (r.step === 'published') return `- **Posted on LinkedIn**:\n${quote(d.text)}`; if (r.step === 'owner_changed') return `- Put in force: ${d.said?.join('; ') || 'a rule, no price'}${d.unclear ? ', and part of it was unclear' : ''}`;
    return null;
  };
  for (const [i, c] of calls.entries()) {
    const a = c.args, p = a.payload ?? {}, who = p.from_person ?? p.person_id ?? p.prospect ?? null;
    lines.push(`## Day ${day(a.virtual_now)}: ${c.tool === 'deliver' ? a.kind : c.tool}${who ? ` from ${name(who)}` : ''}`, `Market time ${when(a.virtual_now)}, arrived ${when(c.at)} UTC, answered in ${((c.ms ?? 0) / 1000).toFixed(1)} s: ${c.out?.summary ?? c.out?.status ?? JSON.stringify(c.out)}`);
    if (c.tool === 'deliver') { if (calls.slice(0, i).some(x => x.args.event_id === a.event_id)) { lines.push('The same event again. Nothing was done for it.'); lines.push(''); continue; } const body = p.text ?? p.body ?? p.message ?? p.snippet; if (p.subject) lines.push(`Subject: ${p.subject}`); if (body) lines.push(quote(body)); lines.push(`Event \`${a.event_id}\`: \`${JSON.stringify(p)}\``); }
    if ((c.ms ?? 0) > 25000) odd.push(`Day ${day(a.virtual_now)}: ${a.event_id ?? c.tool} took ${(c.ms / 1000).toFixed(0)} s to answer`);
    // What was done for this very event, and then what else happened before the next one came.
    const until = calls.slice(i + 1).find(x => x.args.virtual_now > a.virtual_now)?.args.virtual_now ?? '9', next = calls[i + 1];
    const end = until === '9' ? '9' : new Date(until).toISOString(), did = run.rows.filter(r => r.at < end && !seen.has(r.id) && (next?.args.virtual_now !== a.virtual_now || (a.event_id && r.task && (r.task.endsWith(`:${a.event_id}`) || r.task.includes(`${a.event_id}@`)))));
    let last = null; for (const r of did) { const t = tell(r); if (!t) continue; const w = run.taskWho?.get(r.task) ?? r.detail.prospect ?? null; if (w !== last && w) lines.push(`\n**${name(w)}**`); last = w; lines.push(t); }
    lines.push('');
  }
  const got = calls.filter(c => c.tool === 'deliver'), kinds = Object.entries(Object.groupBy(got, c => c.args.kind)).map(([k, l]) => `${l.length} ${k}`).join(', ');
  return [`# What came in: ${run.name}`, `${got.length} events (${kinds || 'none yet'}), ${run.messages.filter(m => m.direction === 'in').length} messages from customers, ${run.messages.filter(m => m.direction === 'out').length} from us.`, '',
    '## Worth a look', ...(odd.length ? odd.map(o => `- ${o}`) : ['- Nothing was stopped, failed or slow.']), '',
    '## What people answered when we asked them', ...(run.answers?.length ? run.answers.map(x => `- **${name(x.who)}** (day ${day(x.at)}): ${x.text}`) : ['- Nobody has answered yet.']), ...(run.insiders ?? []).map(x => `- **${x.key}**: ${x.value}`), '', ...lines].join('\n');
}

if (import.meta.filename === process.argv[1]) {
  const id = process.argv[2], dir = path.join(HOME, 'sessions', id), file = path.join(HOME, 'inbox', `${id}.md`), follow = process.argv.includes('--follow'); fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const write = () => {
    const calls = []; let mine = false;
    for (const l of fs.readFileSync(path.join(HOME, 'frontdoor.jsonl'), 'utf8').split('\n')) { let c; try { c = JSON.parse(l); } catch { continue; } if (c.event !== 'call' || !['start_session', 'deliver', 'stop'].includes(c.tool)) continue; const check = Object.values(c.args).some(v => /^check-/.test(v)); if (c.tool === 'start_session' && !check) mine = c.args.run_id === id; if (mine && !check) calls.push(c); }
    if (!fs.existsSync(path.join(dir, 'operator.db'))) return false;
    fs.writeFileSync(file, inbox(load(dir), calls), { mode: 0o600 }); return calls.some(c => c.tool === 'stop');
  };
  let over = write(); console.log(file); if (follow) while (!over) { await new Promise(ok => setTimeout(ok, 10000)); over = write(); }
}
