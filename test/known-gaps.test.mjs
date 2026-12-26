// Faults that a code review found on 26 December and that are not fixed in this version. Each test says what should happen and fails today,
// so it is marked as open (todo) and does not fail the suite. CLAIMS.md lists them. When one is fixed, its mark goes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMemory } from '../src/memory.mjs';
import { openStore } from '../src/store.mjs';
import { withDay } from '../src/pipeline.mjs';
import { wantsStop } from '../src/reading.mjs';
import { marketServices, readMarketChange } from '../src/frontdoor/market.mjs';
import { ORDER, BUY, SMALL, say, setup } from './edge-cases.world.mjs';
const open = what => ({ todo: what });

test('1. "stop contacting our team" is a wish to be left alone', open('not seen by code; the checker may still see it'), () => {
  for (const t of ['Stop contacting our team.', 'Stop calling our office.', 'Please stop spamming our inbox.']) assert.equal(wantsStop(t), true, t);
});

test('2. "stop calling me" counts when the same mail mentions e-mail', open('read as choosing another channel'), () => {
  assert.equal(wantsStop('Stop calling me. I already told you by email.'), true);
});

test('3. a price that begins tomorrow is not in force today', open('only dates and "from" are read'), () => {
  for (const t of ['The Product A pilot goes to $4,500 tomorrow.', 'On Monday the pilot price rises to $4,500.']) { const c = readMarketChange({ new_rule: t, product_id: 'product-a' }, { 'product-a pilot': 4000 }); assert.ok(c.from || c.unclear || !Object.keys(c.prices).length, t); }
});

test('4. a sentence that names another day for a call is left as it is', open('the booked day is put into it'), () => {
  const t = 'You asked for Friday 15 January at 10:00 instead. I passed that to the owner.'; assert.equal(withDay(t, 'p-d3-1000', '2027-01-04T09:00:00Z'), t);
});

test('5. a decision the owner sends to us counts also when an order was put to them twice', open('only the market\'s own record is looked up then'), async () => {
  const x = await setup({ model: r => (r.task.kind === 'redo' ? [say('The owner has said no.')] : r.history.some(h => h.status === 'waiting') ? [say('Your request is with our owner.')] : [ORDER(), say('Your request is with our owner.')]) });
  await x.deliver('owner.changed', SMALL, 1); await x.idle(); await x.mail(BUY, 'ana', 2); Object.assign(x.w.approvals.ap1, { status: 'rejected', note: 'Not approved. I only decide exceptions in this channel. An order at the price in force does not need my approval unless one of my rules asks for it.' }); await x.tick(4);
  await x.deliver('approval.decided', { approval_id: x.s.op.pending()[0].id, decision: 'rejected', note: 'No, not them.' }, 5); await x.idle(); assert.equal(x.s.op.pending().length, 0);
});

test('6. a person belongs to their own company when another company\'s name is part of its name', open('the first name that fits is taken'), async () => {
  const client = { call: async name => ({ view: { personas: [{ id: 'l2_cto', display_name: 'Al Bo · CTO, Arcadia Health' }] }, crm_list_leads: { leads: [{ lead_id: 'l1', company: 'Arcadia', size: 5 }, { lead_id: 'l2', company: 'Arcadia Health', size: 50 }] }, world_channel_list: { channels: [] } })[name] };
  assert.equal((await marketServices({ client, pauseMs: 1 }).market.people()).all.l2_cto.lead, 'l2');
});

test('7. nothing a forgotten person wrote is left in the working records', open('the input of tasks and the notes of the order check stay'), () => {
  const store = openStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gap-')), 'x.db')), at = '2026-12-01T09:00:00.000Z';
  store.run("INSERT INTO tasks(id,agent,kind,prospect,input,state,due,created) VALUES('reply:e1','account','reply','ana',?,'done',?,?)", JSON.stringify({ payload: { body: 'ZEBRA is our secret project.' } }), at, at); openMemory(store).forget('ana', at);
  assert.doesNotMatch(JSON.stringify(store.all('SELECT * FROM tasks')), /ZEBRA/); store.close();
});

test('8. an owner who changes many rules does not stop the account agent', open('what the owner\'s people said is never cut'), async () => {
  const long = 'A rule about how we work with customers here. '.repeat(20), x = await setup({ owner: long, model: () => [say('Thanks for your note.')] });
  for (let i = 0; i < 20; i++) { await x.deliver('owner.changed', { new_rule: `Rule ${i}: ${long}` }, 2 + i / 100); await x.idle(); } const n = x.to('ana').length; await x.mail('How do you test changes?', 'ana', 3); assert.equal(x.to('ana').length, n + 1);
});

test('9. the log of a run can be written after a person was forgotten', open('an emptied step has no reason to show'), async () => {
  const { inbox } = await import('../viewer/inbox.mjs'), at = '2027-01-05T09:00:00.000Z';
  assert.doesNotThrow(() => inbox({ name: 'r', people: { ana: { name: 'Ana' } }, taskWho: new Map([['reply:e1', 'ana']]), answers: [], messages: [], rows: [{ id: 1, at, task: 'reply:e1', agent: 'account', step: 'policy', detail: {} }] }, [{ tool: 'start_session', at: '', args: { virtual_now: at }, out: {} }]));
});
