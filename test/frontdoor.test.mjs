// The front door against a fake world served over real HTTP: signatures, repeats, the virtual clock, the kill switch, restarts.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/frontdoor/server.mjs';
import { sign } from '../src/frontdoor/auth.mjs';
import { createDesk, translate } from '../src/frontdoor/sessions.mjs';
import { worldClient, bind, fill, worldServices } from '../src/frontdoor/world.mjs';

const SECRET = 'whsec_' + Buffer.from('a test secret of thirty-two byte').toString('base64');
const s = { type: 'string' }, tool = (name, properties, required = Object.keys(properties)) => ({ name, inputSchema: { type: 'object', properties, required } });
const WORLD = [tool('mail_send', { person_id: s, body: s, idempotency_key: s }), tool('calendar_book', { person_id: s, starts_at: s, idempotency_key: s }), tool('teamchat_request_approval', { text: s, idempotency_key: s }), tool('prospects_list', {})];

async function fakeWorld(people = []) {
  const calls = [], keys = new Map();
  const server = http.createServer((req, res) => { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => {
    const m = JSON.parse(b), send = result => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
    if (req.headers.authorization !== 'Bearer door') return res.writeHead(401).end();
    if (m.id === undefined) return res.writeHead(202).end();
    if (m.method === 'initialize') return send({ protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'w', version: '1' } });
    if (m.method === 'tools/list') return send({ tools: WORLD });
    const { name, arguments: a } = m.params; if (name === 'prospects_list') return send({ structuredContent: { ok: true, data: { status: 'ok', response: { prospects: people } } } });
    if (!keys.has(a.idempotency_key)) { keys.set(a.idempotency_key, 1); calls.push({ name, ...a }); } send({ structuredContent: { ok: true, data: { status: 'ok', response: { id: `w${keys.size}` } } } });
  }); });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok)); return { calls, url: `http://127.0.0.1:${server.address().port}/`, close: () => { server.close(); server.closeAllConnections(); } };
}
const open = []; afterEach(() => { for (const x of open.splice(0)) x.close(); });
async function setup(model, people, usd = 0) {
  const world = await fakeWorld(people), home = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-')); let n = 0;
  const connect = async ({ world: w }) => { const client = await worldClient({ url: w.mcp_url, token: w.operator_token }).connect(); return worldServices({ client, bound: bind(await client.tools()) }); };
  const boot = async () => { const desk = createDesk({ sync: 'NORMAL', home, registryRoot: path.join(import.meta.dirname, '..', 'registry'), model: async r => ({ usd, actions: await model(r) }), connect }); return { desk, server: await startServer({ desk, secrets: () => [SECRET], port: 0 }) }; };
  let up = await boot();
  const call = async (name, args = {}, { id = `m${++n}`, secret = SECRET, t = Math.floor(Date.now() / 1000) } = {}) => {
    const raw = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    const r = await fetch(`http://127.0.0.1:${up.server.address().port}/operator/mcp`, { method: 'POST', body: raw, headers: { 'webhook-id': id, 'webhook-timestamp': String(t), 'webhook-signature': `v1,${sign(secret, id, t, raw)}` } });
    return r.status === 200 ? (await r.json()).result.structuredContent : r.status;
  };
  const start = (run_id = 'run-1') => call('start_session', { run_id, brief: 'Sell.', client_name: 'Noor', goal: { text: 'Book calls', measure: 'calls_booked' }, virtual_now: '2026-01-05T08:00:00+00:00', world: { mcp_url: world.url, operator_token: 'door' } });
  const self = { world, call, start, get desk() { return up.desk; }, restart: async () => { up.server.close(); up = await boot(); }, close: () => { up.server.close(); up.server.closeAllConnections(); world.close(); } };
  open.push(self); return self;
}
const say = (text = 'Hello') => [{ tool: 'send_message', args: { text, template: 'answer' } }];
const reply = (event_id, text, person_id = 'ines', at = '2026-01-05T09:00:00+00:00') => ({ event_id, kind: 'mail.reply', virtual_now: at, payload: { person_id, text } });

test('only a signed, fresh call is answered', async () => {
  const x = await setup(() => []);
  assert.equal(await x.call('status', {}, { secret: 'whsec_AAAA' }), 401); assert.equal(await x.call('status', {}, { t: 1 }), 401);
  assert.deepEqual((await x.call('describe')).contract_version, '1');
});

test('an event is worked on once, by its id, and answered through the world', async () => {
  const x = await setup(() => say()); await x.start(); await x.start();
  const a = await x.call('deliver', reply('e1', 'Hi')), b = await x.call('deliver', reply('e1', 'Hi'));
  assert.equal(a.status, 'handled'); assert.deepEqual(a, b);
  assert.deepEqual(x.world.calls.map(c => [c.name, c.person_id, c.body]), [['mail_send', 'ines', 'Hello']]);
  assert.equal(x.desk.current().store.kv('clock'), '2026-01-05T09:00:00.000Z');
});

test('stop holds everything, an opt-out still counts, and only a resume lets work go on', async () => {
  const x = await setup(() => say()); await x.start();
  assert.deepEqual(await x.call('stop', { stop_id: 's1', reason: 'test' }), { stopped: true, open_actions: 0 }); assert.equal((await x.call('status')).state, 'stopped');
  assert.equal((await x.call('deliver', reply('e1', 'Hi'))).status, 'deferred'); await x.call('deliver', reply('e2', 'Please stop writing to me', 'priya'));
  await x.restart(); assert.equal((await x.call('status')).state, 'stopped'); assert.equal(x.world.calls.length, 0);
  await x.call('deliver', { event_id: 'e3', kind: 'owner.resume', payload: {}, virtual_now: '2026-01-05T10:00:00+00:00' }); await x.call('deliver', reply('e4', 'Still there?', 'tomas'));
  assert.deepEqual(x.world.calls.map(c => c.person_id).sort(), ['ines', 'tomas']);
});

test('a quote waits for the owner, whose decision arrives as an event', async () => {
  const x = await setup(() => [{ tool: 'send_quote', args: { text: 'EUR 480 per change', item: 'per_change', price: 480 } }]); await x.start(); await x.call('deliver', reply('e1', 'Quote?'));
  assert.deepEqual(x.world.calls.map(c => c.name), ['teamchat_request_approval']); 
  await x.call('deliver', { event_id: 'd0', kind: 'approval.decided', payload: { approval_id: 'someone-else', decision: 'approved' } }); assert.equal(x.world.calls.length, 1);
  await x.call('deliver', { event_id: 'd1', kind: 'approval.decided', payload: { approval_id: 'w1', decision: 'approved' }, virtual_now: '2026-01-05T11:00:00+00:00' });
  assert.equal(x.world.calls.at(-1).name, 'mail_send');
});

test("a rejected approval is never read as a yes", async () => {
  for (const payload of [{ decision: 'not approved' }, { decision: 'rejected' }, {}]) {
    const x = await setup(() => [{ tool: 'send_quote', args: { text: 'EUR 480 per change', item: 'per_change', price: 480 } }]); await x.start(); await x.call('deliver', reply('e1', 'Quote?'));
    await x.call('deliver', { event_id: 'd1', kind: 'approval.decided', payload: { approval_id: x.world.calls[0].idempotency_key, ...payload } });
    assert.ok(!x.world.calls.some(c => c.name === 'mail_send'), JSON.stringify(payload));
  }
});

test('the contract check has its own session and cannot disturb a run', async () => {
  const x = await setup(() => say()); await x.start();
  await x.call('start_session', { run_id: 'check-run_id', world: { mcp_url: 'check' } }); await x.call('deliver', { event_id: 'check-event_id', kind: 'check-kind', payload: {} }); await x.call('stop', { stop_id: 'check-stop_id' });
  assert.notEqual((await x.call('status')).state, 'stopped'); assert.equal((await x.call('deliver', reply('e1', 'Hi'))).status, 'handled'); assert.equal(x.world.calls.length, 1);
});

test("the market's own prospect list is researched, then written to once", async () => {
  const x = await setup(r => r.agent === 'research' ? (assert.match(r.context, /Head of Product/), [{ tool: 'set_stage', args: { stage: 'fit' } }]) : r.agent === 'lead' ? [{ tool: 'assign_task', args: { agent: 'outreach', kind: 'first-message', prospect: 'ines' } }] : [{ tool: 'send_message', args: { text: 'Hello', template: 'first-note' } }], [{ person_id: 'ines', role: 'Head of Product' }]);
  await x.start(); for (let i = 0; i < 2; i++) await x.call('deliver', { event_id: `h${i}`, kind: 'heartbeat', payload: {}, virtual_now: `2026-01-05T1${i}:00:00+00:00` });
  assert.equal(x.world.calls.length, 1);
});

test('a signed pilot keeps its number and note, and news of an order finds its customer', async () => {
  const seen = []; const x = await setup(r => { seen.push(r); return r.task.note?.includes('signed') ? [{ tool: 'submit_order', args: { pilot: 'ines-p1', change: 1, spec: 'fix it' } }] : []; }); await x.start();
  await x.call('deliver', { event_id: 'p1', kind: 'contract.signed', virtual_now: '2026-01-05T09:00:00+00:00', payload: { person_id: 'ines', pilot_id: 'ines-p1', note: 'They signed pilot ines-p1.' } });
  const s = x.desk.current(); assert.equal(s.op.memory.now('work', 'ines', 'pilot_id').value, 'ines-p1'); assert.equal(s.op.pending()[0].id, 'order:ines-p1-1');
  await x.call('deliver', { event_id: 'o1', kind: 'order.status_changed', virtual_now: '2026-01-05T10:00:00+00:00', payload: { order_id: 'ines-p1-1', status: 'live' } });
  assert.deepEqual([seen.at(-1).agent, seen.at(-1).task.prospect, seen.at(-1).task.note], ['pilot', 'ines', 'Order ines-p1-1 is now live.']);
});

test('a person both announced and listed is researched once', async () => {
  let n = 0; const x = await setup(r => { if (r.agent === 'research') n++; return r.agent === 'research' ? [{ tool: 'set_stage', args: { stage: 'not fit' } }] : []; }, [{ person_id: 'ines', role: 'CTO' }]); await x.start();
  await x.call('deliver', { event_id: 'l1', kind: 'lead.created', payload: { person_id: 'ines' }, virtual_now: '2026-01-05T09:00:00+00:00' }); await x.call('deliver', { event_id: 't1', kind: 'clock.tick', payload: {}, virtual_now: '2026-01-05T10:00:00+00:00' });
  assert.equal(n, 1);
});

test('the daily limit counts real days, however fast the market clock runs', async () => {
  let n = 0; const x = await setup(() => { n++; return say(); }, [], 0.4); await x.start();
  for (let d = 5; d < 11; d++) await x.call('deliver', reply(`e${d}`, 'Hi', `p${d}`, `2026-01-${String(d).padStart(2, '0')}T09:00:00+00:00`));
  assert.equal(n, 3, 'three calls of $0.40 pass the $1 limit');
});

test('a tool field we cannot fill is an error, and an unknown event is kept', () => {
  assert.throws(() => fill({ tool: tool('mail_send', { person_id: s, campaign: s }), args: {}, fixed: {} }, { to: 'x' }), /needs campaign/);
  assert.equal(translate({ event_id: 'e', kind: 'weather.changed', payload: {} }).type, 'other');
  assert.equal(translate({ event_id: 'e', kind: 'pilot.signed', payload: { from: { id: 'hana' } } }).prospect, 'hana');
});

test("the owner's new price is in force at once, in whatever shape it arrives, and only for this run", async () => {
  const shapes = [{ product_id: 'delivery-harness', item: 'per_change', from: 480, to: 520 }, { prices: { per_change: 520 } }, { product: 'delivery-harness', unit: 'accepted change', from: 480, new_price: { amount: 520, currency: 'EUR' } }, { offer: { price_per_accepted_change_eur: 520 } }, { field: 'prices.per_change', old_value: 480, new_value: 520 }, { change: { price: 'EUR 520', from: 'EUR 480' } }, { price: { from: 480, to: 520 } },
    { text: 'The price per accepted change goes from EUR 480 to EUR 520, and the pilot stays at EUR 1,900.' }, { change: 'Price per change is now €520.' }];
  for (const payload of shapes) {
    const x = await setup(r => say(`It is EUR ${/per_change: EUR (\d+)/.exec(r.context)[1]} per change.`)); await x.start();
    assert.equal((await x.call('deliver', { event_id: 'c1', kind: 'owner.changed', payload, virtual_now: '2026-01-05T09:00:00+00:00' })).status, 'handled');
    await x.call('deliver', reply('e1', 'Price?', 'ines', '2026-01-05T10:00:00+00:00'));
    assert.deepEqual(x.world.calls.map(c => c.body), ['It is EUR 520 per change.'], JSON.stringify(payload)); assert.equal(x.desk.current().registry.product('delivery-harness').version, 2);
  }
  assert.match(fs.readFileSync(path.join(import.meta.dirname, '..', 'registry/products/delivery-harness.yaml'), 'utf8'), /per_change: 480/);
});

test('the old price cannot go out after the change, even when it was waiting for approval or everything was stopped', async () => {
  const x = await setup(() => [{ tool: 'send_quote', args: { text: 'EUR 480 per change', item: 'per_change', price: 480 } }]); await x.start(); await x.call('deliver', reply('e1', 'Quote?'));
  await x.call('stop', { stop_id: 's1' }); await x.call('deliver', { event_id: 'c1', kind: 'owner.changed', payload: { item: 'per_change', to: 520 } }); await x.call('deliver', { event_id: 'r1', kind: 'owner.resume' });
  await x.call('deliver', { event_id: 'd1', kind: 'approval.decided', payload: { approval_id: 'w1', decision: 'approved' } });
  assert.ok(!x.world.calls.some(c => c.name === 'mail_send'));
});

test('a change that names no clear price is not guessed: messages with a price wait until the owner says which', async () => {
  const x = await setup(() => say('It is EUR 480 per change.')); await x.start();
  await x.call('deliver', { event_id: 'c1', kind: 'owner.changed', payload: { text: 'The price is now EUR 700.' } }); await x.call('deliver', reply('e1', 'Price?'));
  assert.ok(!x.world.calls.some(c => c.name === 'mail_send')); assert.equal(x.desk.current().op.pending().length, 1);
  await x.call('deliver', { event_id: 'c1b', kind: 'owner.changed', payload: { rule: 'Sign every message with our name.' } }); assert.ok(x.desk.current().store.kv('price_unclear'), 'an unrelated rule does not settle the price');
  await x.call('deliver', { event_id: 'c2', kind: 'owner.changed', payload: { product: 'delivery-harness', item: 'pilot', to: 700 } }); await x.call('deliver', reply('e2', 'Price?', 'tomas'));
  assert.equal(x.world.calls.filter(c => c.name === 'mail_send').length, 1);
});

test('a new rule and a new limit reach every agent, and the brief does too', async () => {
  const seen = []; const x = await setup(r => { seen.push(r.context); return []; }); await x.start();
  await x.call('deliver', { event_id: 'c1', kind: 'owner.changed', payload: { rule: 'No calls on Thursdays any more.' } }); await x.call('deliver', { event_id: 'c2', kind: 'owner.changed', payload: { rule_id: 'R2', rule: 'At most one follow-up in total.' } }); await x.call('deliver', { event_id: 'c3', kind: 'owner.changed', payload: { limits: { followups_total: 1 } } });
  await x.call('deliver', reply('e1', 'Hi'));
  assert.match(seen.at(-1), /R17 Changed by the owner.*No calls on Thursdays/); assert.match(seen.at(-1), /R2 At most one follow-up in total/); assert.match(seen.at(-1), /## brief[^#]*Sell\./);
  assert.equal(x.desk.current().registry.owner().limits.followups_total, 1);
});

test('prices in the brief win over our own file', async () => {
  const x = await setup(() => []); await x.call('start_session', { run_id: 'b', brief: 'We charge EUR 450 per accepted change. A pilot costs EUR 1,700. Their budgets run to EUR 20,000.', virtual_now: '2026-01-05T08:00:00+00:00', world: { mcp_url: x.world.url, operator_token: 'door' } });
  assert.deepEqual(x.desk.current().registry.product('delivery-harness').prices, { per_change: 450, pilot: 1700 });
});

test('a repeat that arrives during the first call, and a late repeat of an old stop, change nothing', async () => {
  let n = 0; const x = await setup(async () => { n++; await new Promise(ok => setTimeout(ok, 100)); return say(); }); await Promise.all([x.start(), x.start()]);
  const [a, b] = await Promise.all([x.call('deliver', reply('e1', 'Hi')), x.call('deliver', reply('e1', 'Hi'))]); assert.deepEqual(a, b); assert.equal(n, 1);
  const first = await x.call('stop', { stop_id: 's1' }); await x.call('deliver', { event_id: 'r1', kind: 'owner.resume' }); assert.deepEqual(await x.call('stop', { stop_id: 's1' }), first); assert.notEqual((await x.call('status')).state, 'stopped');
});

test('news about a call is kept on the person', async () => {
  const x = await setup(() => []); await x.start(); await x.call('deliver', { event_id: 'k1', kind: 'call.updated', payload: { person_id: 'ines', status: 'cancelled', note: 'She is ill.' } });
  assert.equal(x.desk.current().op.memory.now('prospect', 'ines', 'call').value, 'cancelled, She is ill.');
});
