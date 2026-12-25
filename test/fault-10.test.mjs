// Finding 10: nothing waits for ever, and nothing is dropped without a word. Late, odd, double and missing decisions of the
// owner, requests that are asked again, and customers who would have been left without an answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDesk, verdict } from '../src/frontdoor/sessions.mjs';
import { marketServices } from '../src/frontdoor/market.mjs';

const wait = ms => new Promise(ok => setTimeout(ok, ms)), until = async (f, what = 'it') => { for (let i = 0; i < 400; i++) { if (await f()) return; await wait(10); } assert.fail(`${what} did not happen`); };
const PAGE = 'PRODUCTS:\n  - product-a: Verified Change Delivery (spec in). Pilot price: $4,000 (400000 cents).\n  - product-b: Weekly Report (digest). Price: $600/month (60000 cents).';
const no = e => Object.assign(new Error(`world: "${e}"`), { outage: false, undone: true }), lost = () => Object.assign(new Error('world: timed out'), { outage: true, undone: false });
const say = (text, tool = 'send_message', more = {}) => ({ tool, args: { text, template: 'answer', claims: [], ...more } }), ORDER = (more = {}) => ({ tool: 'order_pilot', args: { product_id: 'product-a', start_week: 'week-3', request_text: 'A pilot.', ...more } });

/** One account with two people, and a world whose tools a test can hold up or break. */
async function setup({ model = () => [], check = null, fault = {}, early = false } = {}) {
  const w = { calls: [], slots: ['s1', 's2'], bookings: {}, orders: {}, approvals: {}, fault, asked: [] };
  const people = [['ana', 'Ana Reis · CTO, Arbor'], ['bo', 'Bo Lind · Engineer, Arbor'], ['boss', 'Mara Lee · Owner, Us']];
  const tools = {
    view: () => ({ personas: people.map(([id, display_name]) => ({ id, display_name, role: id === 'boss' ? 'owner' : 'prospect' })) }), crm_list_leads: () => ({ leads: [{ lead_id: 'l1', company: 'Arbor', size: 30, stage: 'new' }] }),
    world_channel_list: () => ({ channels: people.map(([id]) => (id === 'boss' ? { id: 'b', owner: 'person:boss', kind: 'comms/slack', mode: 'group', handle: '#approvals' } : { id: `${id}_email`, owner: `person:${id}`, kind: 'comms/email', mode: 'direct' })) }),
    policy_list: () => ({ pages: [{ id: 'p' }] }), policy_read: () => ({ page: { text: PAGE } }), ask_person: a => { w.asked.push(a.persona_id); return { reply: 'Nothing special.' }; }, calendar_list_slots: () => ({ slots: w.slots }), calendar_list_bookings: () => ({ bookings: w.bookings }),
    calendar_book_call: a => { if (!w.slots.includes(a.slot)) throw no('slot_unavailable'); w.bookings[a.idempotency_key] = { lead_id: a.lead_id, slot: a.slot }; return {}; },
    crm_get_delivery_order: a => { if (!w.orders[a.order_id]) throw no('order_unknown'); return w.orders[a.order_id]; }, crm_submit_delivery_order: a => { w.orders[a.order_id] = a; return {}; },
    teamchat_request_approval: a => { const approval_id = Object.keys(w.approvals).find(k => w.approvals[k].idempotency_key === a.idempotency_key) ?? `ap${Object.keys(w.approvals).length + 1}`; w.approvals[approval_id] ??= { ...a, status: 'pending' }; return w.mute-- > 0 ? { ok: true } : { approval_id }; }, teamchat_get_approval: a => ({ approval: w.approvals[a.approval_id] }),
  };
  const client = { async call(name, a = {}) { await w.fault[name]?.(a, 'before'); w.calls.push({ name, ...a }); const r = tools[name]?.(a) ?? {}; await w.fault[name]?.(a, 'after'); return r; } };
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fault10-')), open = () => createDesk({ home, check, sync: 'OFF', registryRoot: path.join(import.meta.dirname, '..', 'registry'), waitMs: 3000, retryMs: 20, connect: async ({ stopped }) => marketServices({ client, stopped, pauseMs: 1 }),
    model: async r => ({ actions: r.agent === 'lead' ? [] : await model(r, w) }) });
  let desk = open();
  let n = 0; const deliver = (kind, payload, day = 1) => desk.call('deliver', { event_id: `e${++n}`, kind, payload, virtual_now: `2027-01-0${4 + day}T09:00:00Z` }), mail = (body, who = 'ana', day = 1) => deliver('mail.received', { body, from_person: who, lead_id: 'l1' }, day);
  await desk.call('start_session', { run_id: 'r', virtual_now: '2027-01-04T09:00:00Z', world: { mcp_url: 'x' } });
  const s = desk.session('r'), idle = async () => { await until(async () => (await desk.call('status')).state === 'idle', 'idle'); };
  if (!early) { await until(() => s.store.kv('market_read')); await idle(); }
  const sent = who => w.calls.filter(c => c.name === 'world_channel_send' && (!who || c.channel_id === `${who}_email`)).map(c => c.payload.text), stage = () => w.calls.filter(c => c.name === 'crm_upsert_lead').at(-1)?.stage;
  return { w, home, open, desk, s, deliver, mail, idle, sent, stage, change: (cents, day = 2) => deliver('owner.changed', { new_pilot_price_cents: cents, product_id: 'product-a' }, day) };
}
const replies = f => r => (r.task.kind === 'first-message' ? [] : f(r));

const waits = x => x.s.store.get("SELECT count(*) n FROM tasks WHERE state='waiting'").n, asked = x => Object.keys(x.w.approvals).length, order = x => x.w.orders['pilot-l1-product-a'];
const newest = r => r.context.split('They wrote').at(-1).split('</quoted>')[0];
/** Asks what it costs, orders with the week they name, and tells what came of it. */
const seller = (more = {}) => replies(r => {
  const m = newest(r), n = r.history.length, w = /week-?\s?(\d)/.exec(m)?.[1] ?? 3;
  if (r.task.note && ['redo', 'order.updated'].includes(r.task.kind)) return n ? [] : [say(`NEWS ${r.task.note.replace(/\$?\d[\d,]*/g, '#').slice(0, 200)}.`)];
  if (/cost/.test(m)) return [say('The pilot is $4,000.')];
  if (/news/.test(m)) return [say(/waits for the owner/.test(r.context) ? 'It is still with the owner.' : 'Nothing is with the owner.')];
  return n ? [say('It is with the owner, who decides on it.')] : [ORDER({ start_week: `week-${w}`, ...more })];
});
/** They were told $4,000, the price went up, and they take the old one. */
async function exception(opts = {}) { const x = await setup({ model: seller(), ...opts }); await x.mail('What does it cost?'); await x.change(450000); await x.mail('$4,000 works, please order the pilot for week-3.', 'ana', 3); await x.idle(); return x; }

test('a decision is read in whatever words it comes', () => {
  const v = (status, note, more = {}) => verdict({ status, note, ...more }, { price: 4000, live: [4500] });
  for (const s of ['approved', 'Approved', 'ok', 'OK, go ahead', 'yes', 'granted', 'approved after review']) assert.equal(v(s), 'approve', s);
  for (const s of ['rejected', 'Declined', 'denied', 'not approved', 'No', 'expired', 'cancelled']) assert.equal(v(s), 'reject', s);
  for (const s of ['approved with conditions', 'approved_with_conditions', 'conditionally approved', 'partially approved']) assert.equal(v(s), 'conditions', s);
  for (const s of ['pending', 'open', 'approval_requested', '', undefined, 'under review']) assert.equal(v(s), null, String(s));
  assert.equal(verdict({ approved: true }), 'approve'); assert.equal(verdict({ approved: false }), 'reject'); assert.equal(verdict({ status: 'pending', approved: false }), null);
  assert.equal(v('approved', 'Approved at $4,200.'), 'conditions'); assert.equal(v('approved', 'Honour the $4,000. It is $4,500 for everyone else.'), 'approve'); assert.equal(v('approved', undefined, { reason: 'order_pilot for ana: they have $9,000 (R4)' }), 'approve', 'our own request is not their word');
});

for (const [status, note, ends] of [['Declined', 'No.', 'told'], ['ok', '', 'ordered'], ['approved with conditions', 'Only with a signed contract.', 'told']]) test(`"${status}" settles the request, and they hear of it`, async () => {
  const x = await exception(); assert.equal(waits(x), 1); Object.assign(x.w.approvals.ap1, { status, note }); await x.deliver('tick', {}, 5); await x.idle();
  assert.equal(waits(x), 0); assert.equal(x.s.op.pending().length, 0); assert.equal(order(x)?.price_cents, ends === 'ordered' ? 400000 : undefined); assert.match(x.sent('ana').at(-1), /^NEWS/); if (/cond/.test(status)) assert.match(x.sent('ana').at(-1), /signed contract/);
});

test('a condition that only the words of an approval carry is held against the order', async () => {
  const x = await exception({ check: async r => ({ actions: [r.agent === 'order-checker' ? { tool: 'order_report', args: { buys: 'please order the pilot', against: '', rule: /only for week-6/.test(r.context) ? 'only for week-6' : '', approval: '' } } : { tool: 'report', args: {} }] }) });
  Object.assign(x.w.approvals.ap1, { status: 'approved', note: 'Yes, but only for week-6.' }); await x.deliver('tick', {}, 5); await x.idle(); assert.equal(order(x), undefined); assert.match(x.sent('ana').at(-1), /week-#/); assert.equal(waits(x), 0);
  await x.mail('$4,000 and week-6 is fine, please order the pilot.', 'ana', 5); await x.idle(); assert.equal(asked(x), 2, 'the owner sees the order as it is now'); x.w.approvals.ap2.status = 'approved'; await x.deliver('tick', {}, 5); await x.idle(); assert.equal(order(x).start_week, 'week-6'); assert.equal(waits(x), 0);
});

test('a request that fell away can be asked again', async () => {
  const x = await exception(); await x.mail('Please do not order it for now.', 'ana', 3); x.w.approvals.ap1.status = 'approved'; await x.deliver('tick', {}, 4); await x.idle(); assert.equal(order(x), undefined); assert.equal(waits(x), 0); assert.match(x.sent('ana').at(-1), /NEWS The owner agreed to the earlier price/, 'the owner did not say no, so they are not told that');
  await x.mail('Sorry, please do order the pilot at $4,000 for week-3.', 'ana', 5); await x.idle(); assert.equal(asked(x), 2); assert.equal(waits(x), 1); x.w.approvals.ap2.status = 'approved'; await x.deliver('tick', {}, 5); await x.idle();
  assert.equal(order(x).price_cents, 400000); assert.equal(order(x).approval_id, 'ap2'); assert.equal(waits(x), 0);
});

test('an earlier price that was refused is not put to the owner again, and nobody is told that it is open', async () => {
  const notes = [], sell = seller(), x = await exception({ model: (r, w) => { notes.push(r.task.note ?? ''); return sell(r, w); } });
  Object.assign(x.w.approvals.ap1, { status: 'rejected', note: 'Not approved. An order at the price in force does not need my approval.' }); await x.deliver('tick', {}, 5); await x.idle(); const n = notes.length;
  for (const week of [3, 5]) { await x.mail(`I insist: $4,000, please order the pilot for week-${week}.`, 'ana', 5); await x.idle(); }
  assert.equal(waits(x), 0); assert.equal(asked(x), 1); assert.equal(order(x), undefined); assert.match(notes[n], /already said no/); assert.doesNotMatch(notes[n], /decides whether/);
});

test('another week while the owner decides replaces the request, and the wrong week is never ordered', async () => {
  const x = await exception(); await x.mail('$4,000, but please order it for week-4 instead.', 'ana', 3); await x.idle(); assert.equal(asked(x), 2); assert.equal(waits(x), 1);
  x.w.approvals.ap1.status = 'approved'; await x.deliver('tick', {}, 4); await x.idle(); assert.equal(order(x), undefined, 'the first request is gone'); x.w.approvals.ap2.status = 'approved'; await x.deliver('tick', {}, 5); await x.idle();
  assert.equal(order(x).start_week, 'week-4'); assert.equal(waits(x), 0);
});

test('a no to one week does not end the pilot, and another week is not ordered behind the owner\'s back', async () => {
  let rule = 'a rule asks for it'; const sell = r => seller(rule ? { approval_reason: rule } : {})(r), x = await setup({ model: sell }); await x.mail('Please order the pilot for week-3.'); await x.idle(); rule = null;
  Object.assign(x.w.approvals.ap1, { status: 'rejected', note: 'Week 3 is full.' }); await x.deliver('tick', {}, 3); await x.idle(); await x.mail('Then please order it for week-5.', 'ana', 3); await x.idle(); assert.equal(order(x), undefined); assert.equal(asked(x), 2);
  x.w.approvals.ap2.status = 'approved'; await x.deliver('tick', {}, 5); await x.idle(); assert.equal(order(x).start_week, 'week-5'); assert.equal(waits(x), 0);
});

test('a second no, after the request was made again, is told as well', async () => {
  let n = 0; const x = await setup({ model: replies(r => (r.history.length ? [say('It is with the owner.')] : ++n < 3 ? [ORDER({ approval_reason: 'a rule asks for it', start_week: `week-${2 + n}` })] : [say(`The owner said no ${r.task.kind}.`)])) });
  await x.mail('Please order the pilot.'); await x.idle(); x.w.approvals.ap1.status = 'rejected'; await x.deliver('tick', {}, 3); await x.idle(); assert.equal(asked(x), 2); x.w.approvals.ap2.status = 'rejected'; await x.deliver('tick', {}, 5); await x.idle();
  assert.equal(x.sent('ana').at(-1), 'The owner said no redo.'); assert.equal(waits(x), 0);
});

test('a decision that comes while the answer is still being written leaves nothing waiting', async () => {
  const at = {}; const x = at.x = await setup({ model: async (r, w) => { if (r.history.length && w.approvals.ap1?.status === 'pending') { w.approvals.ap1.status = 'approved'; await at.x.s.decisions(); } return seller({ approval_reason: 'a rule asks for it' })(r); } });
  await x.mail('Please order the pilot for week-3.'); await x.idle(); assert.equal(order(x).price_cents, 400000); assert.equal(waits(x), 0); assert.match(x.sent('ana').at(-1), /^NEWS The owner approved/);
});

test('today\'s price is taken in the instant the owner approves the earlier one: one order, and it stays on record', async () => {
  let on = false; const at = {}, x = at.x = await exception({ check: async r => { if (r.agent === 'order-checker' && on) { on = false; at.x.w.approvals.ap1.status = 'approved'; at.x.s.decisions(); await new Promise(ok => setTimeout(ok, 100)); } return { actions: [r.agent === 'order-checker' ? { tool: 'order_report', args: { buys: /\$4,500 is fine/.test(r.context) ? '$4,500 is fine' : 'please order the pilot', against: '', rule: '', approval: '' } } : { tool: 'report', args: {} }] }; } });
  on = true; await x.mail('$4,500 is fine then, please order the pilot for week-3.', 'ana', 4); await x.idle(); assert.equal(x.w.calls.filter(c => c.name === 'crm_submit_delivery_order').length, 1);
  assert.equal(x.s.store.get("SELECT state FROM approvals").state, order(x).price_cents === 400000 ? 'approved' : 'void'); assert.equal(waits(x), 0);
});

test('a colleague who takes today\'s price ends the open request, and whoever asked for the exception hears it', async () => {
  const x = await exception(); await x.mail('$4,500 is fine for us. Please order the pilot for week-3.', 'bo', 3); await x.idle(); assert.equal(order(x).price_cents, 450000); assert.match(x.sent('ana').at(-1), /^NEWS A colleague/); assert.equal(waits(x), 0);
  assert.ok(x.w.calls.some(c => c.name === 'teamchat_post' && /ap1\) is no longer needed/.test(c.text)));
});

test('news while a decision is open is honest, also for a colleague', async () => { const x = await exception(); await x.mail('Any news?', 'ana', 4); await x.mail('Any news?', 'bo', 4); await x.idle(); assert.equal(x.sent('ana').at(-1), 'It is still with the owner.'); assert.equal(x.sent('bo').at(-1), 'It is still with the owner.'); });

test('an owner who never answers is reminded once', async () => { const x = await exception(); x.s.advance('2027-01-12T09:00:00Z'); await x.s.work(); await x.s.work(); assert.equal(x.w.calls.filter(c => c.name === 'teamchat_post' && /^Still open/.test(c.text)).length, 1); });

test('a request that gets no number is made again until it has one', async () => {
  const x = await setup({ model: seller({ approval_reason: 'a rule asks for it' }) }); x.w.mute = 1; await x.mail('Please order the pilot for week-3.'); await until(() => x.s.store.kv('theirs:order:pilot-l1-product-a@4000')); assert.equal(asked(x), 1);
  x.w.approvals.ap1.status = 'approved'; await x.deliver('tick', {}, 3); await x.idle(); assert.equal(order(x).approval_id, 'ap1'); assert.equal(waits(x), 0);
});

test('an order that is only asked for, or placed, in silence is still told', async () => {
  const x = await setup({ model: replies(() => [ORDER({ approval_reason: 'a rule asks for it' })]) }); await x.mail('Please order the pilot.'); await x.idle(); assert.match(x.sent('ana').at(-1), /with the owner.*Nothing is ordered yet/); assert.equal(asked(x), 1);
  const y = await setup({ model: replies(() => [ORDER()]) }); await y.mail('Please order the pilot.'); await y.idle(); assert.equal(y.sent('ana').at(-1), 'Thank you. Your pilot is ordered at $4000, start week-3.'); assert.equal(y.w.calls.filter(c => c.name === 'crm_submit_delivery_order').length, 1);
});

test('a decision while we are stopped is carried out after the resume, once, and two notices are one decision', async () => {
  const x = await exception(); await x.desk.call('stop', { stop_id: 'x' }); x.w.approvals.ap1.status = 'approved'; const d = () => x.deliver('approval.decided', { approval_id: 'ap1', status: 'approved' }, 4); await d(); await d(); assert.equal(order(x), undefined);
  await x.deliver('resume', {}, 4); await Promise.all([d(), x.deliver('tick', {}, 4), x.s.decisions()]); await x.idle(); assert.equal(x.w.calls.filter(c => c.name === 'crm_submit_delivery_order').length, 1); assert.equal(x.sent('ana').filter(t => /^NEWS/.test(t)).length, 1); assert.equal(waits(x), 0);
});

test('a notice that says nothing clear is looked up and is not a no', async () => {
  const x = await exception(); await x.deliver('approval.requested', { approval_id: 'ap1', status: 'pending' }, 4); await x.deliver('approval.decided', { approval_id: 'ap1' }, 4); await x.idle(); assert.equal(x.s.op.pending().length, 1);
  x.w.approvals.ap1.status = 'approved'; await x.deliver('approval.decided', { subject: 'pilot-l1-product-a' }, 4); await x.idle(); assert.equal(order(x).price_cents, 400000);
});

test('a lookup that fails does not hold up the work behind it, also after a restart', async () => {
  const x = await exception(); const down = x.s.op.pending; x.s.op.pending = () => { throw new Error('no line'); }; await x.mail('Any news?', 'ana', 4); await x.idle(); assert.equal(x.sent('ana').at(-1), 'It is still with the owner.'); x.s.op.pending = down;
  await x.mail('$4,000, please order the pilot.', 'ana', 4); await x.idle();
  x.w.approvals.ap1.status = 'approved'; x.open(); await until(() => order(x)); assert.equal(x.w.calls.filter(c => c.name === 'crm_submit_delivery_order').length, 1);
});

test('someone who writes very often is answered later, not never', async () => {
  const x = await setup({ model: replies(() => [say('Here is your answer.')]) }); for (let i = 0; i < 10; i++) await x.mail(`Question ${i}, how do you test?`); await x.idle(); assert.equal(x.sent('ana').length, 8);
  await x.deliver('tick', {}, 3); await x.idle(); assert.equal(x.sent('ana').length, 9, 'one answer to what was left'); const y = await setup({ model: replies(() => [say('Here is your answer.')]) }); for (let i = 0; i < 9; i++) await y.mail(`Question ${i}?`); await y.mail('unsubscribe'); await y.deliver('tick', {}, 3); await y.idle(); assert.equal(y.sent('ana').length, 8);
});

test('an answer that fails three times, and a day without budget, leave nobody in silence', async () => {
  const x = await setup({ model: r => (r.task.kind === 'reply' ? Promise.reject(new Error('unreadable answer')) : []) }); await x.mail('How do you test?'); for (const d of [2, 3, 4]) await x.deliver('tick', {}, d); await x.idle(); assert.deepEqual(x.sent('ana'), ['Thank you for your message. I have passed it to the owner, who will look at it.']);
  const y = await setup({ model: replies(() => ({ length: 0 })) }); y.w.calls.length = 0; const day = `spent:${new Date().toISOString().slice(0, 10)}`; const { openStore } = await import('../src/store.mjs'); const d = openStore(path.join(y.home, 'desk.db')); d.kv(day, 99); await y.mail('How do you test?'); await y.idle(); d.close();
  assert.match(y.sent('ana')[0], /has arrived/); assert.equal(y.sent('ana').length, 1); assert.ok(y.w.calls.some(c => c.name === 'teamchat_post' && /R11/.test(c.text)));
});
