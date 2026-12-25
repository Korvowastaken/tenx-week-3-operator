// Services that fail while the agent works, over real HTTP. A "lost" call is done by the world and its answer is not: the
// market's own fault (tool.error_window, committed) that makes a plain retry send twice.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createDesk } from '../src/frontdoor/sessions.mjs';
import { worldClient, bind, worldServices } from '../src/frontdoor/world.mjs';

const s = { type: 'string' }, tool = (name, ...fields) => ({ name, inputSchema: { type: 'object', properties: Object.fromEntries(fields.map(f => [f, s])), required: fields } });
const KEY = 'idempotency_key', open = []; afterEach(() => { for (const x of open.splice(0)) x.close(); });
const until = async (ok, ms = 5000) => { for (const end = Date.now() + ms; !ok();) { assert.ok(Date.now() < end, 'did not happen in time'); await new Promise(r => setTimeout(r, 10)); } };

/** fault(name) returns 'down' (not done), 'lost' (done, no answer), 'busy' (429, not done) or nothing. */
async function setup({ model, keyed = true, search = false, retryMs = 1e6 }) {
  const w = { done: [], tries: [], fault: () => null }, seen = new Map(), k = keyed ? [KEY] : [];
  const tools = [tool('mail_send', 'person_id', 'body', ...k), tool('calendar_book', 'person_id', 'starts_at', ...k), tool('teamchat_request_approval', 'text', KEY), tool('teamchat_notify_owner', 'text'), ...(search ? [tool('mail_search', 'query')] : [])];
  const server = http.createServer((req, res) => { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => {
    const m = JSON.parse(b), send = result => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
    if (m.id === undefined) return res.writeHead(202).end();
    if (m.method === 'initialize') return send({ protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'w', version: '1' } });
    if (m.method === 'tools/list') return send({ tools });
    const { name, arguments: a } = m.params; w.tries.push(name); const fault = w.fault(name), down = () => send({ isError: true, structuredContent: { error: 'service_unavailable', status: 503 } });
    if (fault === 'busy') return res.writeHead(429).end(); if (fault === 'down') return down();
    if (name === 'mail_search') return send({ structuredContent: { messages: w.done.filter(x => x.name === 'mail_send').map(x => ({ to: x.person_id, body: x.body })) } });
    if (!a[KEY] || !seen.has(a[KEY])) { w.done.push({ name, ...a }); if (a[KEY]) seen.set(a[KEY], `w${w.done.length}`); }
    return fault === 'lost' ? down() : send({ structuredContent: { approval_id: seen.get(a[KEY]) ?? 'x' } });
  }); });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'outage-')), url = `http://127.0.0.1:${server.address().port}/`; let n = 0, asked = 0;
  const boot = () => createDesk({ home, retryMs, sync: 'OFF', registryRoot: path.join(import.meta.dirname, '..', 'registry'), model: async r => { asked++; return { actions: await model(r) }; },
    connect: async ({ world }) => { const client = await worldClient({ url: world.mcp_url }).connect(); return worldServices({ client, bound: bind(await client.tools()) }); } });
  let desk = boot();
  const x = { w, sent: () => w.done.filter(c => c.name === 'mail_send').map(c => c.body), told: () => w.done.filter(c => c.name === 'teamchat_notify_owner').map(c => c.text), asks: () => w.done.filter(c => c.name === 'teamchat_request_approval'),
    get op() { return desk.current().op; }, get store() { return desk.current().store; }, model: () => asked, restart: () => { desk = boot(); }, dir: () => desk.current().dir, stop: () => desk.call('stop', {}),
    deliver: (kind, at, payload) => desk.call('deliver', { event_id: `e${++n}`, kind, virtual_now: `2026-01-${at}:00+00:00`, payload }), close: () => { server.close(); server.closeAllConnections(); } };
  open.push(x); await desk.call('start_session', { run_id: 'r', virtual_now: '2026-01-05T08:00:00+00:00', world: { mcp_url: url } }); return x;
}
const say = () => [{ tool: 'send_message', args: { text: 'Hello Ines', template: 'answer' } }];
const quote = r => (r.context.includes('480') ? [{ tool: 'send_quote', args: { text: 'EUR 480 per change', item: 'per_change', price: 480 } }] : [{ tool: 'send_quote', args: { text: 'EUR 520 per change', item: 'per_change', price: 520 } }]);
const hi = { person_id: 'ines', text: 'Hi' }, state = (x, id) => x.store.get('SELECT state FROM tasks WHERE id=?', id)?.state;
const once = fault => { let on = true; return name => (name === 'mail_send' && on ? (on = false, fault) : null); };

test('1. a send whose answer was lost is not repeated, with a key or without one', async () => {
  for (const [o, end, told] of [[{ keyed: true }, 'done', 0], [{ keyed: false, search: true }, 'done', 0], [{ keyed: false }, 'owner', 1]]) {
    const x = await setup({ model: say, ...o }); x.w.fault = once('lost');
    assert.equal((await x.deliver('mail.reply', '05T09:00', hi)).status, 'deferred');
    for (const h of ['10', '12', '14']) await x.deliver('clock.tick', `05T${h}:00`, {});
    assert.deepEqual(x.sent(), ['Hello Ines'], JSON.stringify(o)); assert.equal(state(x, 'reply:e1'), end);
    const notes = () => x.told().filter(t => /may already have gone out/.test(t)).length; await until(() => notes() >= told); assert.equal(notes(), told);
    assert.equal(x.store.get("SELECT count(*) n FROM messages WHERE direction='out'").n, end === 'done' ? 1 : 0);
  }
});

test('1. a send the service turned away was never made, so it is made again even without a key', async () => {
  const x = await setup({ model: say, keyed: false }); x.w.fault = once('busy');
  await x.deliver('mail.reply', '05T09:00', hi); await x.deliver('clock.tick', '05T10:00', {});
  assert.deepEqual(x.sent(), ['Hello Ines']); assert.equal(state(x, 'reply:e1'), 'done');
});

test('1. a search that shows the same words to someone else proves nothing', async () => {
  const x = await setup({ model: say, keyed: false, search: true });
  await x.deliver('mail.reply', '05T09:00', { person_id: 'tomas', text: 'Hi' }); x.w.fault = once('down');
  await x.deliver('mail.reply', '05T10:00', hi); await x.deliver('clock.tick', '05T12:00', {});
  assert.equal(x.sent().length, 1); assert.equal(state(x, 'reply:e2'), 'owner');
});

test('2. mail that is down for a day delays a reply and never loses it', async () => {
  const x = await setup({ model: say }); x.w.fault = n => (n === 'mail_send' ? 'down' : null);
  await x.deliver('mail.reply', '05T09:00', hi); for (let h = 10; h < 20; h++) await x.deliver('clock.tick', `05T${h}:00`, {});
  assert.equal(state(x, 'reply:e1'), 'queued'); await until(() => x.told().length >= 1); assert.equal(x.told().length, 1, 'the owner hears once that it is late');
  x.w.fault = () => null; await x.deliver('clock.tick', '06T09:00', {});
  assert.deepEqual(x.sent(), ['Hello Ines']); assert.equal(state(x, 'reply:e1'), 'done'); assert.equal(x.model(), 1, 'the saved plan is used');
});

test('2. when no event comes, work held up by an outage wakes itself', async () => {
  const x = await setup({ model: say, retryMs: 20 }); x.w.fault = n => (n === 'mail_send' ? 'down' : null);
  await x.deliver('mail.reply', '05T09:00', hi); await until(() => x.w.tries.filter(t => t === 'mail_send').length >= 3); x.w.fault = () => null;
  await until(() => state(x, 'reply:e1') === 'done'); assert.deepEqual(x.sent(), ['Hello Ines']);
});

test('3. a request that did not reach the owner is sent again until it does, through a restart, and then once is enough', async () => {
  const x = await setup({ model: quote }); x.w.fault = n => (n === 'teamchat_request_approval' ? 'down' : null);
  await x.deliver('mail.reply', '05T09:00', hi); for (const h of ['10', '12']) await x.deliver('clock.tick', `05T${h}:00`, {});
  assert.equal(x.asks().length, 0); x.w.fault = () => null; x.restart();
  await x.deliver('clock.tick', '05T15:00', {}); assert.equal(x.asks().length, 1);
  const tries = x.w.tries.length; await x.deliver('clock.tick', '05T18:00', {}); assert.equal(x.w.tries.length, tries, 'it is not asked again once it has arrived');
  await x.deliver('approval.decided', '05T19:00', { approval_id: 'w1', decision: 'approved' }); assert.deepEqual(x.sent(), ['EUR 480 per change']);
});

test('4. a decision made while mail is down is kept through a restart and carried out once', async () => {
  const x = await setup({ model: quote }); await x.deliver('mail.reply', '05T09:00', hi); x.w.fault = n => (n === 'mail_send' ? 'down' : null);
  assert.equal((await x.deliver('approval.decided', '05T10:00', { approval_id: 'w1', decision: 'approved' })).status, 'deferred');
  x.restart(); x.w.fault = () => null; for (const h of ['12', '14']) await x.deliver('clock.tick', `05T${h}:00`, {});
  assert.deepEqual(x.sent(), ['EUR 480 per change']); assert.equal(x.store.get('SELECT state FROM approvals').state, 'approved'); assert.equal(state(x, 'reply:e1'), 'done');
});

test('4. a decision made while everything is stopped is carried out when the owner resumes, and not before', async () => {
  const x = await setup({ model: quote }); await x.deliver('mail.reply', '05T09:00', hi); await x.stop();
  assert.equal((await x.deliver('approval.decided', '05T10:00', { approval_id: 'w1', decision: 'approved' })).status, 'deferred'); assert.equal(x.sent().length, 0);
  await x.deliver('owner.resume', '05T11:00', {}); await until(() => x.sent().length === 1); await until(() => state(x, 'reply:e1') === 'done');
});

test('4. an approved quote held up by an outage does not go out after an opt-out or at an old price', async () => {
  for (const [fault, change, sent] of [
    ['down', x => x.deliver('mail.reply', '05T11:00', { person_id: 'ines', text: 'Please stop writing to me' }), 0],
    ['busy', x => { const f = path.join(x.dir(), 'registry/products/delivery-harness.yaml'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replaceAll('per_change: 480', 'per_change: 520')); }, 0]]) {
    const x = await setup({ model: quote }); await x.deliver('mail.reply', '05T09:00', hi); x.w.fault = n => (n === 'mail_send' ? fault : null);
    await x.deliver('approval.decided', '05T10:00', { approval_id: 'w1', decision: 'approved' }); await change(x); x.w.fault = () => null;
    for (const h of ['12', '14']) await x.deliver('clock.tick', `05T${h}:00`, {});
    assert.equal(x.sent().length, sent); assert.equal(x.store.get("SELECT state FROM approvals WHERE id='reply:e1#0.0'").state, 'void');
    if (fault === 'busy') assert.match(x.asks().at(-1).text, /EUR 520/, 'it is written again at the new price and asked again');
  }
});

const down = Object.assign(new Error('model a: 503; model b: 503'), { outage: true, model: true });
test('5. models that are down delay every reply and lose none; the owner hears it once', async () => {
  let off = true; const x = await setup({ model: () => { if (off) throw down; return say(); } });
  await Promise.all(['ines', 'tomas', 'priya'].map(p => x.deliver('mail.reply', '05T09:00', { person_id: p, text: 'Hi' }))); for (const h of ['10', '11', '12', '13']) await x.deliver('clock.tick', `05T${h}:00`, {});
  assert.equal(x.sent().length, 0); assert.deepEqual(x.store.all("SELECT state FROM tasks WHERE kind='reply'").map(r => r.state), ['queued', 'queued', 'queued']);
  await until(() => x.told().length >= 1); assert.ok(x.told().filter(t => /model service is down/.test(t)).length === 1, 'once for the outage');
  off = false; await x.deliver('clock.tick', '06T09:00', {}); assert.equal(x.sent().length, 3);
});

test('5. a model error is an outage only when waiting can help', async () => {
  const { openRouterModel } = await import('../src/llm.mjs'), good = { choices: [{ message: { content: '{"reason":"ok","actions":[]}' } }] }, req = { tier: 'mid', task: { kind: 'reply' }, tools: {}, context: '', system: '' };
  const run = async (...answers) => { const left = [...answers]; const model = openRouterModel({ models: { mid: 'a' }, fallback: 'b', key: 'k', fetchImpl: async () => { const a = left.shift(); if (a instanceof Error) throw a; const [status, body] = Array.isArray(a) ? a : [a, { error: { message: 'x' } }]; return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }); } }); try { return (await model(req)).reason; } catch (e) { return !!e.outage; } };
  const net = new TypeError('fetch failed'), time = new DOMException('timed out', 'TimeoutError');
  for (const [a, b, want] of [[net, [200, good], 'ok'], [401, [200, good], 'ok'], [net, time, true], [429, 503, true], [408, 500, true], [503, 404, true], [404, 503, true], [[200, { error: { code: 502, message: 'provider' } }], 529, true], [[200, '{"cut":'], 503, true], [401, 401, false], [402, 402, false], [503, 402, false], [403, 503, false], [400, 404, false]]) assert.equal(await run(a, b), want, JSON.stringify([String(a), String(b), want]));
});

test('6. a notice to the owner is sent again until it arrives, through a restart, and not while everything is stopped', async () => {
  const x = await setup({ model: say, keyed: false }); x.w.fault = n => (n === 'teamchat_notify_owner' ? 'down' : once2(n)); let first = true; function once2(n) { if (n === 'mail_send' && first) { first = false; return 'lost'; } return null; }
  await x.deliver('mail.reply', '05T09:00', hi); for (const h of ['10', '11', '12']) await x.deliver('clock.tick', `05T${h}:00`, {}); assert.equal(x.told().length, 0);
  // A request that had already left before the stop is let finish, so that only what starts after it is counted.
  x.restart(); await x.stop(); await new Promise(ok => setTimeout(ok, 200)); const before = x.w.tries.length; x.w.fault = () => null; await x.deliver('clock.tick', '05T14:00', {}); await new Promise(ok => setTimeout(ok, 100)); assert.equal(x.w.tries.length, before); assert.equal(x.told().length, 0, 'nothing is written while stopped');
  await x.deliver('owner.resume', '05T15:00', {}); await until(() => x.told().length > 0); await x.deliver('clock.tick', '05T18:00', {}); await x.deliver('clock.tick', '05T20:00', {});
  assert.equal(x.told().filter(t => /Please check before anyone writes again/.test(t)).length, 1);
});

test('6. when no event comes, an undelivered notice wakes itself', async () => {
  const x = await setup({ model: () => [{ tool: 'report_to_owner', args: { text: 'x' } }], retryMs: 20 }); x.w.fault = n => (n === 'teamchat_notify_owner' ? 'down' : null);
  x.op.tell('Please look at this.'); await until(() => x.w.tries.includes('teamchat_notify_owner')); await x.deliver('clock.tick', '05T09:00', {}); x.w.fault = () => null; await until(() => x.told().includes('Please look at this.'));
});

test('7. a request shows what the person said, what stands behind it and what a no does', async () => {
  const x = await setup({ model: () => [{ tool: 'send_quote', args: { text: 'EUR 480 per change', item: 'per_change', price: 480, claims: ['separate-checks'] } }] }); await x.deliver('mail.reply', '05T09:00', { person_id: 'ines', text: 'Who checks it, and can I have a quote?' });
  const t = x.asks()[0].text; for (const re of [/EUR 480 per change/, /They wrote: "Who checks it, and can I have a quote\?"/, /live price per_change is EUR 480/, /Checks are kept where .*\[tenx-factory\/CLAIMS\.md#5\]/, /If you say no: this is not sent/]) assert.match(t, re);
});

test('8. a message on its way when the stop comes does not go out, and goes out once after the resume', async () => {
  let release; const gate = new Promise(ok => { release = ok; }); const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-')), sent = [];
  const desk = createDesk({ home, sync: 'OFF', retryMs: 20, waitMs: 50, registryRoot: path.join(import.meta.dirname, '..', 'registry'), model: async () => ({ actions: say() }),
    connect: async () => { await gate; return { earlier: async () => 'unknown', mail: { send: async m => { sent.push(m.text); } }, calendar: {}, delivery: {}, owner: { tell: async () => {}, ask: async () => {} } }; } });
  await desk.call('start_session', { run_id: 'r', virtual_now: '2026-01-05T08:00:00+00:00', world: { mcp_url: 'x' } });
  assert.equal((await desk.call('deliver', { event_id: 'e1', kind: 'mail.received', virtual_now: '2026-01-05T09:00:00+00:00', payload: hi })).status, 'accepted');
  await desk.call('stop', { stop_id: 's' }); release(); await new Promise(ok => setTimeout(ok, 100)); assert.equal(sent.length, 0);
  await desk.call('deliver', { event_id: 'e2', kind: 'owner.resume', virtual_now: '2026-01-05T10:00:00+00:00', payload: {} }); await until(() => sent.length === 1); await new Promise(ok => setTimeout(ok, 100)); assert.equal(sent.length, 1);
});

test('a market that was restarted and forgot our session is joined again, once, and nothing is lost or sent twice', async () => {
  const { worldClient } = await import('../src/frontdoor/world.mjs'); let live = 's1', next = 1; const done = [], hellos = [];
  const fetchImpl = async (_, o) => { const m = JSON.parse(o.body), sid = o.headers['mcp-session-id'], reply = (status, result, h = {}) => new Response(result === null ? '' : JSON.stringify({ jsonrpc: '2.0', id: m.id, result }), { status, headers: { 'content-type': 'application/json', ...h } });
    if (m.method === 'initialize') { live = `s${next++}`; hellos.push(live); return reply(200, { protocolVersion: '2025-06-18' }, { 'mcp-session-id': live }); }
    if (sid !== live) return reply(404, null); if (m.method === 'tools/call') { done.push(m.params.arguments.n); return reply(200, { structuredContent: { n: m.params.arguments.n } }); } return reply(202, null); };
  const c = await worldClient({ url: 'http://x', fetchImpl }).connect(); await c.call('t', { n: 1 }); live = 'gone';
  assert.deepEqual((await Promise.all([2, 3, 4].map(n => c.call('t', { n })))).map(r => r.n), [2, 3, 4]); assert.deepEqual(done.sort(), [1, 2, 3, 4]); assert.equal(hellos.length, 2);
});

test('when joining a restarted market again fails, the next call joins first', async () => {
  const { worldClient } = await import('../src/frontdoor/world.mjs'); let live = null, n = 0; const fetchImpl = async (_, o) => { const m = JSON.parse(o.body), sid = o.headers['mcp-session-id'], reply = (status, result, h = {}) => new Response(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }), { status, headers: { 'content-type': 'application/json', ...h } });
    if (m.method === 'initialize') { if (++n === 2) return reply(503, null); live = `s${n}`; return reply(200, { protocolVersion: '2025-06-18' }, { 'mcp-session-id': live }); } return sid === live ? reply(200, { structuredContent: { ok: true } }) : reply(sid ? 404 : 400, null); };
  const c = await worldClient({ url: 'http://x', fetchImpl }).connect(); live = 'gone'; await assert.rejects(c.call('t', {}), e => e.outage === true); assert.deepEqual(await c.call('t', {}), { ok: true }); assert.deepEqual(await Promise.all([c.call('t', {}), c.call('t', {})]), [{ ok: true }, { ok: true }]); assert.equal(n, 3);
});
