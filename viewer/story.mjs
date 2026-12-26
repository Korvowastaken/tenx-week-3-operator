// Turns the raw trace of a run into a story: what happened, when, and why. Reads a recorded run folder, or the database of a
// live session. Every line shown comes from a trace row or a message; nothing here is written by a model.
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { DatabaseSync } from 'node:sqlite';
const ROOT = path.join(import.meta.dirname, '..'), DAY = 86400000;
const read = f => JSON.parse(fs.readFileSync(f, 'utf8')), cap = s => s && s[0].toUpperCase() + s.slice(1);
export const TOOL = { send_message: 'send a message', send_quote: 'send a quote', book_call: 'book a call', remember: 'remember a fact', promise: 'note a promise', set_stage: 'move the customer to another stage', leave_alone: 'never write to them again', submit_order: 'send an order to the delivery harness', order_pilot: 'order a pilot', hand_over: 'hand this customer to the owner', assign_task: 'give another agent a task', forecast: 'make a forecast', report_to_owner: 'report to the owner' };
const SOURCE = { brief: "the owner's brief", rules: "the owner's rules", offer: 'the offer and live prices', promises: 'promises we made', prospect: 'what we know about them', lessons: "lessons from the owner's decisions", thread: 'the conversation so far', pipeline: 'where every customer stands', goal: 'the goal', fit: 'who we can help', forecast: 'earlier forecasts', market: 'open call times, the account and what the owner\'s people said' };
const NAME = { fit: 'Found', found: 'Found', 'not fit': 'Not a fit', contacted: 'Contacted', replied: 'Talking', 'call booked': 'Call booked', pilot: 'Pilot', closed: 'Closed', 'left alone': 'Left alone', 'handed over': 'With the owner' };
const AGENT = { lead: 'Lead', research: 'Research', outreach: 'Outreach', conversation: 'Conversation', pilot: 'Pilot', account: 'Account' };

/** A run's database, opened so that this side can never write to it. */
export function peek(dir) {
  const db = new DatabaseSync(path.join(dir, 'operator.db'), { readOnly: true }); db.exec('PRAGMA busy_timeout=3000');
  const all = sql => db.prepare(sql).all(), kv = k => JSON.parse(db.prepare('SELECT v FROM kv WHERE k=?').get(k)?.v ?? 'null');
  // Changes whenever anything worth showing does.
  return { all, kv, close: () => db.close(), version: () => JSON.stringify(all("SELECT (SELECT coalesce(max(id),0) FROM traces) t,(SELECT count(*) FROM messages) m,(SELECT count(*) FROM approvals WHERE state='pending') a,(SELECT group_concat(id) FROM tasks WHERE state='running') r,(SELECT count(*) FROM tasks WHERE state='queued') q,(SELECT group_concat(v) FROM kv WHERE k IN ('clock','killed')) k")[0]) };
}
/** A run folder, or a session folder that holds operator.db. */
export function load(dir, open = null) {
  const db = path.join(dir, 'operator.db'), people = {};
  if (fs.existsSync(db)) {
    const s = open ?? peek(dir), rows = s.all('SELECT * FROM traces ORDER BY id').map(r => ({ ...r, detail: JSON.parse(r.detail) }));
    for (const r of s.all("SELECT subject,key,value FROM memory WHERE scope='prospect' AND replaced_by IS NULL AND source LIKE 'event %'")) (people[r.subject] ??= {})[r.key] = r.value;
    const answers = s.all("SELECT subject who,value text,at FROM memory WHERE scope='prospect' AND key='when_asked' AND forgotten IS NULL ORDER BY id");
    const insiders = s.all("SELECT key,value FROM memory WHERE scope='business' AND subject='insiders' AND replaced_by IS NULL ORDER BY id");
    const out = { name: path.basename(dir), rows, answers, insiders, messages: s.all('SELECT * FROM messages ORDER BY at,rowid'), people, asked: s.all('SELECT id,args FROM approvals').map(a => ({ key: a.id, text: JSON.parse(a.args).text ?? JSON.parse(a.args).spec ?? JSON.parse(a.args).request_text })), restarts: [], script: null, violations: null,
      taskWho: new Map(s.all('SELECT id,prospect FROM tasks').map(t => [t.id, t.prospect])),
      now: { clock: s.kv('clock') ?? rows.at(-1)?.at ?? null, stopped: !!s.kv('killed'), queued: s.all("SELECT count(*) n FROM tasks WHERE state='queued'")[0].n, running: s.all("SELECT id,agent,kind,prospect who FROM tasks WHERE state='running' ORDER BY id"), waiting: s.all("SELECT a.id,a.agent,a.tool,a.args,t.prospect who FROM approvals a LEFT JOIN tasks t ON t.id=a.task WHERE a.state='pending' ORDER BY a.at").map(({ args, ...a }) => ({ ...a, tool: a.tool === 'order_pilot' ? 'submit_order' : a.tool, text: JSON.parse(args).text ?? JSON.parse(args).spec ?? JSON.parse(args).request_text ?? '' })) } };
    if (!open) s.close(); return out;
  }
  for (const t of parse(fs.readFileSync(path.join(ROOT, 'market/prospects.yaml'), 'utf8'))) for (const p of t.people) people[p.id] = { name: p.name, role: p.role, company: t.team, ...t.known };
  const sum = read(path.join(dir, 'summary.json')), rows = fs.readdirSync(path.join(dir, 'traces')).sort().flatMap(f => fs.readFileSync(path.join(dir, 'traces', f), 'utf8').trim().split('\n').map(l => JSON.parse(l)));
  return { name: path.basename(dir), rows, messages: read(path.join(dir, 'messages.json')), people, asked: (sum.decisions || []).filter(d => d.text).map(d => ({ key: d.key.replace(/^ask:/, ''), text: d.text.replace(/^\w+ asks to \w+ for \S+: /, '').replace(/ \((?:[^()]|\([^()]*\))*\)$/, '') })), days: sum.days, restarts: sum.restarts || [], script: parse(fs.readFileSync(path.join(ROOT, 'market/owner-script.yaml'), 'utf8')), violations: sum.violations?.length ?? null };
}

export function story({ name, days = 1, rows, messages, people, asked, restarts, script, violations, taskWho = new Map(), now = null, answers = [] }) {
  const begin = rows[0]?.at ?? messages[0]?.at ?? now?.clock ?? new Date().toISOString();
  const t0 = Date.parse(`${begin.slice(0, 10)}T00:00:00Z`), day = at => Math.floor((Date.parse(at) - t0) / DAY) + 1, market = rows.some(r => r.agent === 'account'), order = t => (t === 'order_pilot' ? 'submit_order' : t), events = [], add = e => events.push({ day: day(e.at), ...e });
  // Each market names its fields its own way.
  const field = (id, ...ks) => ks.map(k => people[id]?.[k]).find(v => typeof v === 'string' && v), who = id => field(id, 'name', 'full_name', 'display_name', 'person_name') || cap(String(id)), first = id => who(id).split(' ')[0], msg = new Map(messages.map(m => [m.id, m])), asks = new Map(asked.map(a => [a.key, a.text]));
  const tasks = Map.groupBy(rows.filter(r => r.task), r => r.task), plans = new Map();
  for (const r of rows) if (r.step === 'action' && r.detail.tool === 'assign_task') { const why = rows.findLast(x => x.id < r.id && x.task === r.task && x.step === 'model')?.detail.reason; for (const k of [`plan:${r.detail.args.prospect}:${r.detail.args.kind}`]) (plans.get(k) ?? plans.set(k, []).get(k)).push({ at: r.at, why }); }
  const person = task => /^(?:reply|prospect\.found|pilot\.signed|order\.updated|followup\.due):(?:found:|[a-z]-)?([a-z]+)/.exec(task)?.[1] ?? /^plan:([^:]+)/.exec(task)?.[1] ?? null;
  const inbound = task => msg.get(`in:${task.replace(/^reply:/, '')}`);
  // Live sessions use the market's own ids, so the customer is looked up instead of read from the task's name.
  const of = task => { if (taskWho.has(task)) return taskWho.get(task); const base = task.replace(/^redo:/, '').replace(/#.*$/, ''); return inbound(base)?.prospect ?? messages.find(m => m.id.startsWith(`${base}#`))?.prospect ?? (people[person(base)] ? person(base) : null) ?? (/^redo:order:([a-z]+)/.exec(task)?.[1] ?? null); };
  const cause = (task, id, at) => {
    if (task.startsWith('redo:')) return ['The owner', 'Asked for it to be written again'];
    if (task.startsWith('reply:')) return [`${first(id)} wrote`, inbound(task)?.text ?? ''];
    if (task.startsWith('plan:')) { const p = plans.get(task.split(':').slice(0, 3).join(':'))?.findLast(p => p.at <= at); return ['Lead agent planned it', p?.why ?? 'It was due']; }
    if (task.startsWith('prospect.found:')) return ['New person found', [people[id]?.role, people[id]?.company].filter(Boolean).join(', ')];
    if (task.startsWith('pilot.signed:')) return [`${first(id)} signed a pilot`, 'The changes can now be ordered'];
    if (task.startsWith('placed:')) return ['The owner agreed', 'The pilot could be ordered'];
    if (task.startsWith('booking:')) return ['The calendar is back', 'A call was still to be booked'];
    if (task.startsWith('clear:')) return ['The owner made a price clear', 'They were still waiting for an answer'];
    if (task.startsWith('order.updated:')) return ['Delivery news', 'An order is live'];
    if (task.startsWith('weekly:')) return ['The week ended', 'Time to compare the forecast with what happened'];
    if (task.startsWith('heartbeat:')) return ['Regular check', 'Something was due'];
    return ['An event', task];
  };
  // Short facts worth seeing at a glance.
  const tags = a => { const x = a.args || {}; return [x.slot && x.slot.replace('T', ' '), x.price != null && `${market ? '$' : 'EUR '}${Number(x.price).toLocaleString('en-US')}`, x.start_week, x.discount_pct > 0 && `${x.discount_pct}% off`, x.change != null && `change ${x.change}`, a.tool === 'assign_task' && `${x.kind}: ${first(x.prospect)}`].filter(Boolean).map(String); };
  const verdict = c => c.tier === 'never' ? ['Refused', c.why.join('; ')] : c.tier === 'wait' ? ['Needs the owner', c.why.join('; ')] : ['Allowed', c.tier === 'act_and_tell' ? 'and the owner is told' : ''];

  for (const m of messages) if (m.direction === 'in') add({ k: `m:${m.id}`, at: m.at, n: 0, who: m.prospect, kind: 'in', title: `${first(m.prospect)} wrote`, text: m.text, status: 'Received' });
  for (const [task, list] of tasks) {
    const id = of(task), agent = list[0].agent, act = { turns: [], checks: [] }; let run = act, late = null, open = true;
    for (const r of list) {
      const d = r.detail ?? {}; if (!Object.keys(d).length) continue; // someone who was forgotten
      if (r.step === 'model') { run = act; open = true; act.at ??= r.at; act.n ??= r.id; act.turns.push({ at: r.at, n: r.id, reason: d.reason, sources: (d.context?.sources || []).filter(s => s.tokens).map(s => SOURCE[s.source] ?? s.source), version: d.context?.sources?.find(s => s.source === 'offer')?.version, model: d.model, ms: d.ms, tokens: d.tokens, usd: r.usd, instead: d.instead_of, checks: [], looks: [] }); }
      else if (r.step === 'check' || r.step === 'order_check') { const l = { role: r.step === 'check' ? 'check' : 'order', model: d.model, usd: r.usd, reason: d.reason, found: Object.entries(d.said ?? {}).filter(([, v]) => typeof v === 'string' && v.trim()) }; (act.turns.at(-1)?.looks ?? (act.looks ??= [])).push(l); }
      else if (r.step === 'policy') { if (open) { const t = act.turns.at(-1), same = t?.checks.at(-1); if (same?.tool === 'order_pilot' && d.tool === 'order_pilot' && !same.done) Object.assign(same, { tier: d.tier, why: d.why || [] }); else if (t) { const old = t.checks.find(c => c.tool === d.tool && !c.done && c.tier === d.tier && c.tier.startsWith('act') && t.checks.indexOf(c) === t.checks.length - 1); if (old) old.again = true; else t.checks.push({ tool: d.tool, tier: d.tier, why: d.why || [] }); } } else late = { ...late, check: { tool: d.tool, tier: d.tier, why: d.why || [] } }; }
      else if (r.step === 'action') { const c = open ? act.turns.at(-1)?.checks.at(-1) : (late ??= {}).check; if (c) Object.assign(c, { done: true, args: d.args, key: d.key, found: d.result?.found }); }
      else if (r.step === 'error') act.error = d.error;
      else if (r.step === 'end') { open = false; act.end = d.state; act.note = d.note; }
      else if (r.step === 'decision') {
        const c = late?.check, tool = order(c?.tool ?? act.turns.flatMap(t => t.checks).find(c => c.tier === 'wait')?.tool ?? 'send_quote'), noun = tool === 'submit_order' ? 'an order' : tool === 'send_quote' ? 'a quote' : 'a message', text = c?.args?.text ?? c?.args?.spec ?? c?.args?.request_text ?? asks.get(d.id) ?? '';
        const yes = d.state === 'approved', gone = d.state === 'void';
        add({ k: `d:${r.id}`, at: r.at, n: r.id, who: id, task, by: agent, tool, kind: 'owner', agent: 'owner', big: yes && tool !== 'send_message' ? (tool === 'submit_order' ? 'Order sent' : 'Quote sent') : null, title: yes ? `The owner approved ${noun}` : gone ? `${cap(noun)} was not sent: it was out of date` : `The owner turned down ${noun}`, text, status: yes ? 'Approved' : 'Not sent', reason: d.reason || null, tags: c ? tags(c) : [],
          chain: [{ t: `${AGENT[agent]} agent asked`, x: text, c: agent }, { t: yes || gone ? 'The owner approved' : 'The owner said no', x: gone ? '' : d.reason || '', c: 'owner' }, ...(c ? [{ t: `Checked again: ${verdict({ ...c, tier: c.tier === 'wait' ? 'act' : c.tier })[0].toLowerCase()}`, x: gone ? d.reason : 'Prices and rules as they are now', c: gone ? 'bad' : 'rule' }] : []), { t: yes ? 'Sent' : 'Not sent', x: '', c: yes ? 'ok' : 'bad' }], steps: [] }); late = null;
      }
    }
    if (!act.turns.length) continue;
    // Work that was carried on hours or days later is shown where it happened, when there was something to show before.
    const parted = []; for (const t of act.turns) { const now = parted.at(-1); if (now && !(Date.parse(t.at) - Date.parse(now.at(-1).at) >= 3600000 && now.some(x => x.checks.some(c => c.done || c.tier === 'wait')))) now.push(t); else parted.push([t]); }
    for (const [part, turns] of parted.entries()) {
    const went = turns.find(t => t.checks.some(c => c.done)) ?? turns[0], at = went.at, n = went.n, more = part ? `:${part + 1}` : '';
    const all = turns.flatMap(t => t.checks), done = all.filter(c => c.done), has = t => done.find(c => c.tool === t), waits = all.filter(c => c.tier === 'wait').map(c => ({ ...c, tool: order(c.tool) })), refused = all.filter(c => c.tier === 'never'), sent = has('send_message') || has('send_quote'), stage = has('set_stage')?.args.stage;
    const parts = [has('book_call') && 'booked a call', has('order_pilot') && 'ordered the pilot', has('hand_over') && 'handed them to the owner', sent && (task.startsWith('plan:') ? (/followup/.test(task) ? 'sent a follow-up' : 'sent a first message') : task.startsWith('order.') ? 'told them the order is live' : 'answered'), waits.some(c => c.tool === 'send_quote') && 'wrote a quote for the owner to approve', waits.some(c => c.tool === 'submit_order') && `asked to send ${waits.filter(c => c.tool === 'submit_order').length} order(s)`.replace('1 order(s)', '1 order').replace('(s)', 's'), waits.some(c => c.tool === 'send_message') && 'wrote a message for the owner to approve', has('leave_alone') && 'agreed never to write again', agent === 'research' && stage && `judged them ${stage === 'fit' ? 'a fit' : 'not a fit'}`, has('assign_task') && `gave out ${done.filter(c => c.tool === 'assign_task').length} tasks`.replace(/ 1 tasks/, ' 1 task'), has('forecast') && 'made a forecast', has('report_to_owner') && 'reported to the owner', !sent && !waits.length && agent !== 'research' && stage && `marked them as ${NAME[stage].toLowerCase()}`].filter(Boolean);
    const stuck = !parts.length && refused.length, title = `${AGENT[agent] ?? cap(agent)} agent ${parts.length ? parts.join(' and ') : stuck ? 'could not get an answer past the rules' : task.startsWith('plan:') ? 'decided not to write' : 'did nothing more'}`;
    const [ct, cx] = part ? ['Carried on', 'What was left to do from before'] : cause(task, id, at), chain = [{ t: ct, x: cx, c: 'start' }];
    for (const [i, t] of turns.entries()) { chain.push({ t: i ? `${AGENT[agent]} agent tried again` : `${AGENT[agent]} agent`, x: t.reason, c: agent }); const no = t.checks.find(c => c.tier === 'never'), wait = t.checks.find(c => c.tier === 'wait'); if (t.checks.length) chain.push(no ? { t: 'Rules: refused', x: no.why.join('; '), c: 'bad' } : wait ? { t: 'Rules: ask the owner', x: wait.why.join('; '), c: 'rule' } : { t: 'Rules: allowed', x: '', c: 'rule' }); }
    chain.push({ t: parts.length ? cap(parts[0]) : stuck ? 'Handed to the owner' : task.startsWith('plan:') ? 'Not written' : 'Nothing to do', x: sent && !has('book_call') ? '' : has('book_call')?.args.slot.replace('T', ' ') ?? '', c: stuck ? 'bad' : 'ok' });
    const ai = turns.flatMap(t => [{ role: 'decide', model: t.model, ms: t.ms }, ...t.looks.map(l => ({ role: l.role, model: l.model }))]).filter((a, i, l) => l.findIndex(b => b.role === a.role && b.model === a.model) === i), usd = turns.reduce((n, t) => n + (t.usd || 0) + t.looks.reduce((k, l) => k + (l.usd || 0), 0), 0);
    const h = has('hand_over'), told = h && (/already/.test(h.found ?? '') ? 'nothing new, because the owner has this already.' : h.args.reason);
    const big = [has('book_call') && 'Call booked', has('order_pilot') && 'Pilot ordered', has('hand_over') && 'With the owner', has('leave_alone') && 'Left alone'].filter(Boolean).join(', ') || null, facts = done.filter(c => !['remember', 'promise', 'assign_task'].includes(c.tool)).flatMap(tags), both = !!sent && waits.length > 0;
    // Something was put to the owner and the customer was written to in the same step. Both are shown, each in its own place.
    if (both) add({ k: `m:${task}${more}`, task, waits: [], at, n: n + 0.5, who: id, kind: has('book_call') ? 'call' : 'out', agent, title: `${AGENT[agent] ?? cap(agent)} agent ${parts.filter(p => !/owner to approve|asked to send/.test(p)).join(' and ')}`, text: sent.args.text, reason: '', refused: 0, tags: facts, status: has('book_call') ? 'Booked' : 'Sent', big, told: told, usd, ai });
    add({ k: `t:${task}${more}`, task, waits: waits.map(w => w.tool), stuck: !!stuck, at, n, who: id, told: both ? undefined : told, kind: both ? 'owner' : has('book_call') ? 'call' : waits.length ? 'owner' : sent ? 'out' : agent === 'lead' ? 'plan' : 'note', agent, title: both ? `${AGENT[agent] ?? cap(agent)} agent ${parts.filter(p => /owner to approve|asked to send/.test(p)).join(' and ')}` : title, text: both ? '' : sent?.args.text ?? has('report_to_owner')?.args.text ?? asks.get(waits[0]?.key ?? `${task}#0.0`) ?? '', reason: turns.at(-1).reason, refused: refused.length, tags: both ? [] : facts,
      status: stuck ? 'Refused' : task.startsWith('plan:') && !parts.length ? 'Not sent' : waits.length ? 'Waiting' : has('book_call') ? 'Booked' : sent ? 'Sent' : 'Done', big: both ? null : big, chain,
      usd: both ? 0 : usd, ai: both ? [] : ai, steps: turns.map(t => ({ model: t.model, instead: t.instead, looks: t.looks, ms: t.ms, tokens: t.tokens, usd: t.usd, version: t.version, read: t.sources, reason: t.reason, does: t.checks.map(c => ({ what: TOOL[c.tool] ?? c.tool, v: verdict(c), again: !!c.again, tags: c.done ? tags(c) : [], text: c.tool === 'hand_over' && c.args ? c.args.reason : ['remember', 'promise', 'forecast'].includes(c.tool) && c.args ? `${c.args.key ?? c.args.id ?? c.args.measure}: ${c.args.value ?? c.args.text}` : '' })) })), error: act.error });
    }
    if (task.startsWith('pilot.signed:')) add({ k: `p:${task}`, at: act.at, n: act.n - 0.5, who: id, kind: 'call', big: 'Pilot signed', title: `${first(id)} signed a pilot`, status: 'Signed', text: '' });
    for (const c of act.turns.flatMap(t => t.checks)) if (c.done && c.tool === 'remember') (people[id] ??= {}).learned = [...(people[id].learned || []), { at: act.at, k: c.args.key, v: c.args.value }];
  }
  // In a market we ask people what they need. Nothing says in which moment of the hour they answered, only that a first note came after it.
  for (const a of answers) { const next = rows.find(r => r.at === a.at && (r.step === 'opt_out' ? r.detail.prospect === a.who : r.step === 'model' && r.task === `prospect.found:found:${a.who}`)); add({ k: `a:${a.who}${a.at}`, at: a.at, n: next ? next.id - 0.5 : 1e9, who: a.who, kind: 'answer', title: `${first(a.who)} answered our question`, text: a.text, status: 'Received' }); }
  const system = [];
  for (const r of rows) {
    if (r.step === 'opt_out') add({ k: `o:${r.id}`, at: r.at, n: r.id, who: r.detail.prospect, kind: 'note', big: 'Left alone', title: `${first(r.detail.prospect)} asked to be left alone`, text: '', status: 'Stopped', reason: 'Code recognised the request before any agent read it. Everything planned for them was cancelled.' });
    if (r.step === 'quiet') add({ k: `q:${r.id}`, at: r.at, n: r.id, who: r.detail.prospect, kind: 'note', title: 'We stayed quiet', text: '', status: 'No answer needed', reason: `Code decided this without asking an agent: ${r.detail.why}.` });
    if (r.step === 'published') system.push({ at: r.at, title: 'Posted on LinkedIn', text: `${r.detail.text}\n\nCost $${(r.detail.spend / 100).toFixed(2)}, expected to reach ${r.detail.reach} people and to earn $${(r.detail.revenue / 100).toFixed(2)}.` });
    if (r.step === 'kill') system.push({ at: r.at, title: 'Everything stopped', text: 'The owner used the kill switch.' }); if (r.step === 'release') system.push({ at: r.at, title: 'Work started again', text: 'The owner released the kill switch.' });
  }
  for (const c of restarts) system.push({ at: c.at, title: 'The service was killed', text: `On purpose, ${c.point}. It restarted and carried on without repeating anything.` });
  const changed = rows.filter(r => r.step === 'owner_changed');
  for (const r of changed) system.push({ change: true, at: r.at, title: r.detail.said.length ? 'The owner changed something' : 'The owner sent a change', text: [r.detail.said.length && `In force at once: ${r.detail.said.join('; ')}.`, r.detail.unclear && 'It was not clear which price was meant, so messages that name a price wait for the owner.'].filter(Boolean).join(' ') });
  if (!changed.length) for (const e of script?.events || []) if (e.do === 'price') system.push({ change: true, at: new Date(t0 + (e.day - 1) * DAY + e.hour * 3600000).toISOString(), title: `Price went from EUR ${e.from} to EUR ${e.to}`, text: 'The owner changed the price per change.' });
  // Without a script, a price change shows as a new version of the product's entry.
  if (!script && !changed.length) { const seen = {}; for (const r of rows) if (r.step === 'model') { const v = r.detail.context?.sources?.find(s => s.source === 'offer')?.version, [p, n] = (v ?? '').split(' v'); if (n) { if (seen[p] && +n > seen[p]) system.push({ change: true, at: r.at, title: `The offer changed: ${p} is now version ${n}`, text: 'The owner edited the product entry. Every message from here on uses the new one.' }); seen[p] = Math.max(seen[p] ?? 0, +n); } } }
  const last = [rows.at(-1)?.at, messages.at(-1)?.at, begin].filter(Boolean).sort().at(-1); for (const s of system.filter(s => s.at <= last)) add({ k: `s:${s.at}${s.title}`, ...s, n: -1, who: null, kind: 'system', status: 'Event' });
  events.sort((a, b) => a.at.localeCompare(b.at) || a.n - b.n).forEach((e, i) => { e.i = i; });

  // Where each customer stood, and from when.
  const RANK = ['Not a fit', 'Left alone', 'Closed', 'Found', 'Contacted', 'Talking', 'With the owner', 'Call booked', 'Pilot'], bars = {};
  const move = (id, at, s) => { if (!id || !s) return; const b = bars[id] ??= []; const now = b.at(-1)?.s; if (now === s || now === 'Left alone' || (['Talking', 'With the owner'].includes(s) && ['Call booked', 'Pilot'].includes(now)) || (s === 'Talking' && now === 'With the owner') || (s === 'Call booked' && now === 'Pilot') || (s === 'Contacted' && now && now !== 'Found')) return; b.push({ at, s }); };
  const moves = [...rows.filter(r => r.step === 'model' && r.task?.startsWith('prospect.found:')).map(r => [r.at, of(r.task), 'Found', -1]), ...messages.map(m => [m.at, m.prospect, m.direction === 'in' ? 'Talking' : 'Contacted', 1]), ...rows.flatMap(r => r.step === 'opt_out' ? [[r.at, r.detail.prospect, 'Left alone', 3]] : r.step === 'action' && r.detail.tool === 'set_stage' ? [[r.at, of(r.task), NAME[r.detail.args.stage], ['fit', 'found'].includes(r.detail.args.stage) ? 0 : 2]] : r.step === 'action' && r.detail.tool === 'book_call' ? [[r.at, of(r.task), 'Call booked', 3]] : r.step === 'action' && r.detail.tool === 'order_pilot' ? [[r.at, of(r.task), 'Pilot', 4]] : r.step === 'action' && r.detail.tool === 'hand_over' ? [[r.at, of(r.task), 'With the owner', 2]] : r.step === 'model' && r.task.startsWith('pilot.signed:') ? [[r.at, of(r.task), 'Pilot', 3]] : [])];
  for (const [at, id, s] of moves.sort((a, b) => a[0].localeCompare(b[0]) || a[3] - b[3])) move(id, at, s);
  // A stage left within the same moment was never really a place they stood.
  for (const id in bars) bars[id] = bars[id].filter((b, i, l) => i === l.length - 1 || b.at !== l[i + 1].at);
  /** Calls and cost, model by model. What a check costs belongs to the person whose message it read. */
  const costs = list => { const m = new Map(); for (const r of list) { const k = r.detail.model ?? 'unknown', x = m.get(k) ?? m.set(k, { model: k, calls: 0, usd: 0, roles: new Set(), agents: new Set() }).get(k); x.calls++; x.usd += r.usd || 0; x.roles.add({ model: 'decide', check: 'check', order_check: 'order' }[r.step]); if (r.step === 'model') x.agents.add(r.agent); } return [...m.values()].map(x => ({ ...x, roles: [...x.roles], agents: [...x.agents] })).sort((a, b) => b.usd - a.usd); };
  const calls = rows.filter(r => ['model', 'check', 'order_check'].includes(r.step)), costOf = Map.groupBy(calls.filter(r => r.task), r => of(r.task)), costFor = id => { const l = costOf.get(id) ?? []; return { calls: l.length, usd: l.reduce((n, r) => n + (r.usd || 0), 0), models: costs(l) }; };
  const customers = Object.keys(bars).map(id => ({ id, name: who(id), role: field(id, 'role', 'title', 'job_title'), company: field(id, 'company', 'company_name', 'organization', 'organisation', 'account', 'team'), ...Object.fromEntries(['size', 'builds', 'stack', 'backlog'].map(k => [k, people[id]?.[k]]).filter(([, v]) => v)), learned: people[id]?.learned || [], cost: costFor(id), bars: bars[id], now: bars[id].at(-1).s })).sort((a, b) => RANK.indexOf(b.now) - RANK.indexOf(a.now) || a.name.localeCompare(b.name));
  const tally = f => messages.filter(m => m.direction === 'out').reduce((o, m) => ({ ...o, [f(m)]: (o[f(m)] || 0) + 1 }), {});
  const acts = rows.filter(r => r.step === 'action'), n = t => acts.filter(r => r.detail.tool === t).length;
  return { name, market, now: now && { ...now, running: now.running.map(t => ({ ...t, name: t.who && first(t.who) })), waiting: now.waiting.map(t => ({ ...t, name: t.who && who(t.who) })) }, start: new Date(t0).toISOString(), days: Math.max(day(last), now ? 7 : 1, days), totals: { calls: new Set(acts.filter(r => r.detail.tool === 'book_call').map(r => of(r.task))).size, messages: messages.filter(m => m.direction === 'out').length, orders: n('submit_order') + n('order_pilot'), refused: rows.filter(r => r.step === 'policy' && r.detail.tier === 'never').length, usd: rows.reduce((s, r) => s + (r.usd || 0), 0), models: costs(calls), violations }, sent: tally(m => m.prospect), sentDay: tally(m => day(m.at)), customers, events };
}
