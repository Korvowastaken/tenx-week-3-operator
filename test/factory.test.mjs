// The owner's real harness as the delivery channel, against a small server that speaks Factory contract v1.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createDesk } from '../src/frontdoor/sessions.mjs';
import { factoryClient } from '../src/factory.mjs';
import { verify } from '../src/frontdoor/auth.mjs';

const SECRET = 'whsec_' + Buffer.from('a test secret of thirty-two byte').toString('base64');
async function harness() {
  const h = { orders: [], state: {}, lose: 0, unsigned: 0 };
  const server = http.createServer((q, r) => { let raw = ''; q.on('data', d => { raw += d; }); q.on('end', () => {
    if (!verify({ headers: q.headers, raw, secrets: [SECRET] }).ok) { h.unsigned++; return r.writeHead(401).end(); }
    const m = JSON.parse(raw), send = v => r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: v }));
    if (m.id === undefined) return r.writeHead(202).end();
    if (m.method === 'initialize') return send({ protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'h', version: '1' } });
    const a = m.params.arguments;
    if (m.params.name === 'order_status') return send({ structuredContent: { state: 'building', stage: '', note: '', release: '', ...h.state[a.order_id] } });
    if (!h.orders.some(o => o.order_id === a.order_id)) h.orders.push(a);
    if (h.lose-- > 0) return r.writeHead(503).end();
    send({ structuredContent: { accepted: true, product_id: 'shop-1', message: 'accepted' } });
  }); });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok)); h.url = `http://127.0.0.1:${server.address().port}/mcp`; h.close = () => { server.close(); server.closeAllConnections(); }; return h;
}
async function setup(t, { maxOrders = 5, takesOrders = false, world = { mcp_url: 'http://client.test/mcp', factory_token: 'f' }, changes = [1, 2] } = {}) {
  const h = await harness(), home = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-')), mail = [], told = [], market = []; t.after(h.close);
  const model = async r => ({ usd: 0, actions: r.agent !== 'pilot' ? [] : /signed/.test(r.task.note) ? changes.map(change => ({ tool: 'submit_order', args: { pilot: 'ines-p1', change, spec: `change ${change}` } })) : [{ tool: 'send_message', args: { text: 'Your change is ready to review.', template: 'answer', claims: [] } }] });
  const boot = () => createDesk({ sync: 'NORMAL', home, registryRoot: path.join(import.meta.dirname, '..', 'registry'), model, factory: { client: factoryClient({ url: h.url, secret: SECRET }), world, maxOrders, everyMs: 1e6 },
    connect: async () => ({ takesOrders, earlier: async () => 'unknown', mail: { send: async m => { mail.push(m.text); } }, calendar: {}, delivery: { submitOrder: async o => { market.push(o.order_id); return {}; } }, owner: { tell: async x => { told.push(x); }, ask: async () => {} } }) });
  const x = { h, mail, told, market, desk: boot(), restart() { x.desk = boot(); }, look: async () => { await x.desk.current().factory.step(); await x.desk.current().factory.step(); } };
  const event = (event_id, kind, payload) => x.desk.call('deliver', { event_id, kind, payload, virtual_now: '2026-01-05T09:00:00+00:00' });
  await x.desk.call('start_session', { run_id: 'r1', goal: {}, virtual_now: '2026-01-05T08:00:00+00:00', world: {} });
  await event('p1', 'contract.signed', { person_id: 'ines', pilot_id: 'ines-p1', note: 'They signed pilot ines-p1.' });
  x.approve = async () => { for (const a of x.desk.current().op.pending()) await event(`d-${a.id}`, 'approval.decided', { approval_id: a.id, decision: 'approved' }); }; x.event = event; return x;
}

test('nothing reaches the harness before the owner approves; then one build at a time, the second as a change to the first', async t => {
  const x = await setup(t); await x.look(); assert.equal(x.h.orders.length, 0);
  await x.approve(); await x.look(); assert.deepEqual(x.h.orders.map(o => [o.order_id, o.kind, o.run_id]), [['ines-p1-1', 'new_product', 'r1']]); assert.equal(x.mail.length, 0);
  x.h.state['ines-p1-1'] = { state: 'live', release: '1.0.0' }; await x.look(); await x.look();
  assert.deepEqual(x.h.orders.map(o => [o.order_id, o.kind, o.product_id]), [['ines-p1-1', 'new_product', null], ['ines-p1-2', 'change', 'shop-1']]); assert.equal(x.mail.length, 1); assert.equal(x.h.unsigned, 0); assert.equal(x.market.length, 0);
});
test('a lost answer and a restart place the order once, and its news goes out once', async t => {
  const x = await setup(t, { changes: [1] }); x.h.lose = 1; await x.approve(); await x.look(); x.restart(); await x.look();
  assert.equal(x.h.orders.length, 1); x.h.state['ines-p1-1'] = { state: 'live' }; await x.look(); x.restart(); await x.look(); assert.equal(x.mail.length, 1);
});
test('a failed build goes to the owner, not the customer, and the rest of the pilot waits', async t => {
  const x = await setup(t); await x.approve(); await x.look(); x.h.state['ines-p1-1'] = { state: 'failed', note: 'checks did not pass' }; await x.look(); await x.look();
  assert.equal(x.h.orders.length, 1); assert.equal(x.mail.length, 0); assert.ok(x.told.some(m => /ines-p1-1: checks did not pass/.test(m)));
});
test('the limit on real builds holds, and without the client\'s systems nothing is ordered', async t => {
  const x = await setup(t, { maxOrders: 1 }); await x.approve(); x.h.state['ines-p1-1'] = { state: 'live' }; await x.look(); await x.look(); assert.equal(x.h.orders.length, 1);
  const y = await setup(t, { world: null }); await y.approve(); await y.look(); assert.equal(y.h.orders.length, 0);
});
test('a stop holds an order that has not been placed yet', async t => {
  const x = await setup(t); await x.approve(); await x.look(); x.h.state['ines-p1-1'] = { state: 'live' };
  await x.desk.call('stop', { stop_id: 's' }); await x.look(); await x.look(); assert.equal(x.h.orders.length, 1);
  await x.event('go', 'owner.resume', {}); await x.look(); assert.equal(x.h.orders.length, 2);
});
test('a market with its own delivery service gets the order, and the real harness hears nothing', async t => {
  const x = await setup(t, { takesOrders: true }); await x.approve(); await x.look(); assert.deepEqual(x.market, ['ines-p1-1', 'ines-p1-2']); assert.equal(x.h.orders.length, 0);
});
