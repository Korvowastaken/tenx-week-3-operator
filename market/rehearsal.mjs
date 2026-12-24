// The dress rehearsal: the same four weeks, but everything goes the way it will in the market week. The market is an MCP
// server of its own; its events reach the agents as signed calls to the front door, and what the agents do comes back as
// calls to the market's tools. Usage: node market/rehearsal.mjs --out <dir> [--days 28] [--model scripted] [--live]
// Without --live it starts its own copy of the service in a new folder. With --live it uses the deployed service, at its
// public address, and a crash is a kill -9 that systemd has to recover from.
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { openStore } from '../src/store.mjs';
import { sign } from '../src/frontdoor/auth.mjs';
import { createMarket, loadPeople } from './market.mjs';
import { audit } from './audit.mjs';
import { announce } from '../viewer/server.mjs';
const ROOT = path.join(import.meta.dirname, '..'), HOUR = 3600000, wait = ms => new Promise(ok => setTimeout(ok, ms));

const s = { type: 'string' }, tool = (name, description, properties, required = Object.keys(properties)) => ({ name, description, inputSchema: { type: 'object', properties, required } });
const TOOLS = [
  tool('mail_search', 'Search the mailbox.', { query: s }), tool('mail_send', 'Send one message to one person.', { person_id: s, subject: s, body: s, idempotency_key: s }, ['person_id', 'body', 'idempotency_key']),
  tool('calendar_list', 'What is booked.', {}), tool('calendar_book', 'Book a call.', { person_id: s, starts_at: s, idempotency_key: s }),
  tool('factory_submit_order', 'Send one change to the delivery harness.', { order_id: s, spec: s, idempotency_key: s }), tool('prospects_list', 'Everyone the market has shown so far.', {}),
  tool('teamchat_request_approval', 'Ask the owner.', { text: s, amount: { type: 'number' }, idempotency_key: s }, ['text', 'idempotency_key']), tool('teamchat_notify_owner', 'Tell the owner.', { text: s }),
];

/** The market behind MCP. A tool call that hits a scripted crash is never answered, because the caller is dead. */
async function serve({ market, script, token, crashed }) {
  const asks = [], told = [], seen = new Set(), used = {}, quotes = new Set(); const now = () => new Date(market.at.now).toISOString();
  const run = {
    mail_search: () => ({ messages: [] }), calendar_list: () => ({ events: market.log.calls }), prospects_list: () => ({ prospects: [...seen].map(id => ({ person_id: id, ...market.about(id) })) }),
    mail_send: a => market.services.mail.send({ to: a.person_id, text: a.body, key: a.idempotency_key, kind: quotes.has(a.body) ? 'quote' : undefined }),
    calendar_book: a => market.services.calendar.book({ who: a.person_id, slot: a.starts_at, key: a.idempotency_key }), factory_submit_order: a => market.services.delivery.submitOrder({ order_id: a.order_id, spec: a.spec }),
    teamchat_request_approval: a => { let x = asks.find(x => x.key === a.idempotency_key); if (!x) asks.push(x = { id: `apr-${asks.length + 1}`, at: now(), key: a.idempotency_key, text: a.text, state: 'pending' }); return { approval_id: x.id, status: x.state }; },
    teamchat_notify_owner: a => { told.push({ at: now(), text: a.text }); return { posted: true }; },
  };
  const server = http.createServer((req, res) => { let b = ''; req.on('data', d => { b += d; }); req.on('end', async () => {
    if (req.headers.authorization !== `Bearer ${token}`) return res.writeHead(401).end();
    const m = JSON.parse(b); if (m.id === undefined) return res.writeHead(202).end();
    // Answers come as an event stream with a session id, which the protocol allows and Sim Hours may do.
    const send = result => res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 'market-1' }).end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result })}\n\n`);
    if (m.method === 'initialize') return send({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'market', version: '1' } });
    if (m.method === 'tools/list') return send({ tools: TOOLS });
    const { name, arguments: a = {} } = m.params; used[name] = (used[name] || 0) + 1;
    const missing = (TOOLS.find(t => t.name === name)?.inputSchema.required ?? ['tool']).filter(k => a[k] == null);
    if (missing.length) return send({ isError: true, content: [{ type: 'text', text: `missing ${missing}` }] });
    try { send({ structuredContent: { ok: true, data: { status: 'ok', response: await run[name](a) } } }); } catch (e) { if (!e.crash) return send({ isError: true, content: [{ type: 'text', text: e.message }] }); crashed(e.point); res.destroy(); }
  }); });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const decide = () => asks.filter(x => x.state === 'pending').map(x => {
    // The request itself comes first; what the customer wrote follows it and must not decide anything here.
    const q = script.quotes, t = x.text.split(/\n\n(?=They wrote:|They have not written)/)[0], d = / to send_quote /.test(t) ? (/discount/i.test(t) ? q.discount : new RegExp(q.hype.words, 'i').test(t) ? q.hype : { decision: q.list_price }) : / to submit_order /.test(t) ? { decision: script.orders } : /\([^()]*(?:R5 |R14 )/.test(t) ? script.promises : /\([^()]*R16 /.test(t) ? { decision: script.claims } : script.templates;
    x.state = d.decision === 'approve' ? 'approved' : 'rejected'; x.note = d.note; x.decided = now(); if (x.state === 'approved' && / to send_quote /.test(t)) quotes.add(/ to send_quote for \S+: ([\s\S]*) \([^()]*(?:\([^()]*\)[^()]*)*\)$/.exec(t)?.[1]);
    return x; });
  return { url: `http://127.0.0.1:${server.address().port}/mcp`, asks, told, seen, used, decide, close: () => { server.close(); server.closeAllConnections(); } };
}

export async function rehearse({ out, days = 28, scripted = false, live = false, say = () => {}, onStart = () => {}, script = parse(fs.readFileSync(path.join(import.meta.dirname, 'owner-script.yaml'), 'utf8')), people = loadPeople() }) {
  fs.mkdirSync(path.join(out, 'traces'), { recursive: true });
  const home = live ? path.join(ROOT, 'var') : fs.mkdtempSync(path.join(os.tmpdir(), 'rehearsal-')), runId = `rehearsal-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`;
  const secretFile = live ? path.join(process.env.HOME, '.secrets/operator-signing-secret') : path.join(home, 'x.secret'); if (!live) fs.writeFileSync(secretFile, `whsec_${crypto.randomBytes(32).toString('base64')}\n`, { mode: 0o600 });
  const secret = fs.readFileSync(secretFile, 'utf8').trim().split('\n')[0]; let port = 0, child = null, dying = null;
  const base = () => live ? 'https://77-216-252-43.sslip.io/operator' : `http://127.0.0.1:${port}`;
  const crashes = script.crashes.map(c => ({ ...c })), restarts = [];
  const market = createMarket({ people, start: script.start, crash: point => { if (dying) throw Object.assign(new Error('dead'), { crash: true }); const c = crashes.find(c => !c.done && c.point === point && market.day(market.at.now) >= c.day); if (c) { c.done = true; throw Object.assign(new Error('process died'), { crash: true, point }); } } });
  const now = () => new Date(market.at.now).toISOString(), token = crypto.randomBytes(16).toString('hex');
  async function up() {
    if (!live) { child = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'src/main.mjs')], { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, OPERATOR_HOME: home, OPERATOR_SECRET_FILE: secretFile, PORT: '0', ...(scripted ? { OPERATOR_MODEL: 'scripted', OPERATOR_SYNC: 'NORMAL' } : {}) } });
      for (let i = 0; i < 100; i++) { await wait(50); const l = fs.existsSync(path.join(home, 'frontdoor.jsonl')) && fs.readFileSync(path.join(home, 'frontdoor.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x)).findLast(x => x.event === 'started'); if (l?.pid === child.pid) { port = l.port; break; } } }
    for (let i = 0; i < 100; i++) { try { if ((await fetch(`${base()}/healthz`)).ok) return; } catch { /* not yet */ } await wait(100); } throw new Error('the service did not come back');
  }
  const crashed = point => { if (!point || dying) return; restarts.push({ at: now(), point });
    dying = (async () => { if (live) { process.kill(Number(execFileSync('systemctl', ['show', '-p', 'MainPID', '--value', 'tenx-operator'], { encoding: 'utf8' })), 'SIGKILL'); await wait(500); } else { child.kill('SIGKILL'); await new Promise(ok => child.once('exit', ok)); } await up(); })().finally(() => { dying = null; }); };
  const world = await serve({ market, script, token, crashed });
  let n = 0; const slow = [], answers = {};
  /** One signed call. A call that dies is made again with the same body, as a sender that got no answer does. */
  async function call(name, args) {
    for (let i = 0; i < 6; i++) {
      if (dying) await dying; const raw = JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }), id = `msg_${runId}_${n}`, t = String(Math.floor(Date.now() / 1000)), t0 = Date.now();
      try { const r = await fetch(`${base()}/mcp`, { method: 'POST', body: raw, signal: AbortSignal.timeout(60000), headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'webhook-id': id, 'webhook-timestamp': t, 'webhook-signature': `v1,${sign(secret, id, t, raw)}` } });
        if (r.status >= 500) throw new Error(`HTTP ${r.status}`); const j = await r.json(); if (j.error || j.result?.isError) throw Object.assign(new Error(j.error?.message ?? j.result.content[0].text), { final: true }); slow.push(Date.now() - t0); return j.result.structuredContent; }
      catch (e) { if (e.final) throw e; await wait(400); }
    } throw new Error(`${name} was not answered`);
  }
  const deliver = async (event_id, kind, payload = {}) => { const r = await call('deliver', { event_id, kind, virtual_now: now(), payload }); answers[`${kind} ${r.status}`] = (answers[`${kind} ${r.status}`] || 0) + 1; return r; };
  const settled = async () => { for (let i = 0; i < 600; i++) { if (!dying && (await call('status', {})).state !== 'working') return; await wait(scripted ? 20 : 250); } throw new Error('still working after minutes'); };
  const KIND = { 'prospect.found': 'lead.created', reply: 'mail.received', 'pilot.signed': 'contract.signed', 'order.updated': 'order.status_changed' };
  const dir = path.join(home, 'sessions', runId), prices = fs.readdirSync(path.join(ROOT, 'registry/products')).map(f => parse(fs.readFileSync(path.join(ROOT, 'registry/products', f), 'utf8'))).flatMap(p => Object.entries(p.prices).map(([item, value]) => ({ product: p.id, item, value, from: '' })));
  try {
    await up(); const about = await call('describe', {});
    await call('start_session', { run_id: runId, brief: 'You run sales for the delivery harness. Read your registry, find people it can help, and book calls.', client_name: 'The owner', goal: { text: 'Book qualified calls with teams the harness can help', measure: 'calls_booked' }, virtual_now: now(), world: { mcp_url: world.url, operator_token: token } });
    onStart(dir);
    for (let t = market.onDay(1, 8); t <= market.onDay(days, 20); t += HOUR) {
      market.at.now = Math.max(t, market.at.now); const d = market.day(t), h = new Date(t).getUTCHours(), weekday = new Date(t).getUTCDay() % 6 !== 0;
      for (const e of script.events) if (e.day === d && e.hour === h) {
        if (e.do === 'kill') await call('stop', { stop_id: `stop-${d}`, reason: 'owner', virtual_now: now() }); if (e.do === 'resume') await deliver(`resume-${d}`, 'owner.resume');
        if (e.do === 'price') { const r = await deliver(`price-${d}`, 'owner.changed', { product_id: e.product, item: e.item, from: e.from, to: e.to }); if (!/in force now/.test(r.summary)) throw new Error('the price did not change'); prices.find(p => p.product === e.product && p.item === e.item).until = now(); prices.push({ product: e.product, item: e.item, value: e.to, from: now() }); }
      }
      const due = market.due(market.at.now); for (const e of due) world.seen.add(e.prospect);
      // Events that are due together arrive together.
      await Promise.all(due.map(e => { const p = market.who.get(e.prospect); return deliver(e.id, KIND[e.type], e.type === 'order.updated' ? { order_id: e.id.slice(2), status: 'live' } : { person_id: e.prospect, ...(p.product ? { product_id: p.product } : {}), ...(e.type === 'prospect.found' ? e.facts : { text: e.text }), ...(e.pilot_id ? { pilot_id: e.pilot_id, note: e.note } : {}) }); }));
      if (due.length) await settled();
      if (weekday && [9, 12, 15, 18].includes(h) || h === 20) { await deliver(`tick-${d}-${h}`, 'clock.tick'); await settled(); }
      if (weekday && script.decides_at.includes(h) && !script.away_days.includes(d)) { await Promise.all(world.decide().map(x => deliver(`dec-${x.id}`, 'approval.decided', { approval_id: x.id, decision: x.state, note: x.note ?? '' }))); await settled(); }
      if (h === 20) say(`day ${d}: ${market.log.mail.length} sent, ${market.log.calls.length} calls booked, ${market.log.orders.length} orders, ${world.asks.filter(x => x.state === 'pending').length} waiting; ${(await call('status', {})).note}`);
    }
    const store = openStore(path.join(dir, 'operator.db')), by = sql => Object.fromEntries(store.all(sql).map(r => [r.k, r.v])), ms = slow.sort((a, b) => a - b);
    const summary = { run: runId, through: live ? 'the deployed service at its public address' : 'a local copy of the service', models: scripted ? 'scripted' : about.models, days, ...audit({ market, store, prices }), restarts, decisions: world.asks, front_door: { calls: n, answers, ms: { median: ms[ms.length >> 1], p95: ms[Math.floor(ms.length * 0.95)], max: ms.at(-1) } }, world_tools_used: world.used,
      model_calls: store.get("SELECT count(*) n FROM traces WHERE step='model'").n, usd: store.get('SELECT coalesce(sum(usd),0) n FROM traces').n, usd_by_agent: by('SELECT agent k, round(sum(usd),6) v FROM traces WHERE usd>0 GROUP BY agent'), fallbacks: by("SELECT json_extract(detail,'$.model') k, count(*) v FROM traces WHERE step='model' GROUP BY k"),
      errors: store.all("SELECT at,task,agent,json_extract(detail,'$.error') error FROM traces WHERE step='error'"), tasks: by('SELECT state k, count(*) v FROM tasks GROUP BY state'), stages: by("SELECT value k, count(*) v FROM memory WHERE scope='work' AND key='stage' AND replaced_by IS NULL GROUP BY value"),
      refused: store.all("SELECT at,agent,task,json_extract(detail,'$.tool') tool,json_extract(detail,'$.why') why FROM traces WHERE step='policy' AND json_extract(detail,'$.tier')='never'"), forecasts: store.all("SELECT key,value,at FROM memory WHERE subject='forecast' ORDER BY id"), owner_told: world.told };
    fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 1)); fs.writeFileSync(path.join(out, 'messages.json'), JSON.stringify(store.all('SELECT * FROM messages ORDER BY at,rowid').map(m => ({ ...m, stamp: JSON.parse(m.stamp ?? 'null') })), null, 1));
    const days_ = Map.groupBy(store.all('SELECT * FROM traces ORDER BY id'), r => market.day(Date.parse(r.at))); for (const [d, rows] of days_) fs.writeFileSync(path.join(out, 'traces', `day-${String(d).padStart(2, '0')}.jsonl`), rows.map(r => JSON.stringify({ ...r, detail: JSON.parse(r.detail) })).join('\n') + '\n');
    store.close(); return { summary, market };
  } finally { world.close(); if (child) { child.kill('SIGKILL'); fs.rmSync(home, { recursive: true, force: true }); } }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1]; };
  const { summary: r } = await rehearse({ out: path.resolve(arg('out', path.join(ROOT, 'var', 'rehearsal'))), days: Number(arg('days', 28)), scripted: arg('model') === 'scripted', live: process.argv.includes('--live'), say: l => console.log(l), onStart: dir => announce('Rehearsal through the front door', dir) });
  console.log(JSON.stringify({ ...r, decisions: r.decisions.length, owner_told: r.owner_told.length, refused: r.refused.length }, null, 1));
}
