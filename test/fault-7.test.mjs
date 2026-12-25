// Booking a call in a market: slots that go, a calendar that is down or loses its answer, names of slots nobody planned for,
// and calls that should be moved, cancelled or shared. Every case but the last failed before its fix.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDesk } from '../src/frontdoor/sessions.mjs';
import { marketServices } from '../src/frontdoor/market.mjs';
import { slotTime } from '../src/pipeline.mjs';

const wait = ms => new Promise(ok => setTimeout(ok, ms)), until = async (f, what = 'it') => { for (let i = 0; i < 600; i++) { if (await f()) return; await wait(10); } assert.fail(`${what} did not happen`); };
const PAGE = 'PRODUCTS:\n  - product-a: Verified Change Delivery (spec in). Pilot price: $4,000 (400000 cents).';
const no = e => Object.assign(new Error(`world: "${e}"`), { outage: false, undone: true }), down = () => Object.assign(new Error('world: service_unavailable'), { outage: true, undone: false });
const say = text => ({ tool: 'send_message', args: { text, template: 'answer', claims: [] } }), call = slot => ({ tool: 'book_call', args: { slot } }), hand = reason => ({ tool: 'hand_over', args: { reason } });
const ORDER = { tool: 'order_pilot', args: { product_id: 'product-a', start_week: 'week-3', request_text: 'A pilot.' } };
const open = r => /Open call slots: (.*)/.exec(r.context)[1], first = r => (/first-open/.test(open(r)) ? 'first-open' : open(r).split(', ')[0]), last = r => r.context.split('They wrote').at(-1);

/** Three accounts, one of them with two people, and a calendar that keeps its keys, gives a slot once and can be down. */
async function setup({ model, fault = {}, slots = ['s1', 's2'] } = {}) {
  const w = { calls: [], slots, bookings: {}, orders: {}, fault, told: [] }, keys = new Map(), home = fs.mkdtempSync(path.join(os.tmpdir(), 'fault7-'));
  const people = [['ana', 'Ana Reis · CTO, Arbor'], ['bo', 'Bo Lind · Engineer, Arbor'], ['cy', 'Cy Moran · CTO, Bexley'], ['di', 'Di Roe · CTO, Corvid'], ['boss', 'Mara Lee · Owner, Us']], taken = s => Object.values(w.bookings).some(b => b.slot === s);
  const tools = {
    view: () => ({ personas: people.map(([id, display_name]) => ({ id, display_name, role: id === 'boss' ? 'owner' : 'prospect' })) }), crm_list_leads: () => ({ leads: [['l1', 'Arbor'], ['l2', 'Bexley'], ['l3', 'Corvid']].map(([lead_id, company]) => ({ lead_id, company, size: 30, stage: 'new' })) }),
    world_channel_list: () => ({ channels: people.map(([id]) => (id === 'boss' ? { id: 'b', owner: 'person:boss', kind: 'comms/slack', mode: 'group', handle: '#approvals' } : { id: `${id}_email`, owner: `person:${id}`, kind: 'comms/email', mode: 'direct' })) }),
    policy_list: () => ({ pages: [{ id: 'p' }] }), policy_read: () => ({ page: { text: PAGE } }), ask_person: () => ({ reply: 'Nothing special.' }), calendar_list_slots: () => ({ slots: w.slots.filter(s => !taken(s)) }), calendar_list_bookings: () => ({ bookings: w.bookings }),
    calendar_book_call: a => { if (keys.has(a.idempotency_key)) return keys.get(a.idempotency_key); if (!w.slots.some(s => (s.slot_id ?? s) === a.slot) || taken(a.slot)) throw no('slot_unavailable'); const id = `bk_${Object.keys(w.bookings).length + 1}`; w.bookings[id] = { lead_id: a.lead_id, slot: a.slot }; keys.set(a.idempotency_key, { ok: true }); return { ok: true }; },
    crm_get_delivery_order: a => { if (!w.orders[a.order_id]) throw no('order_unknown'); return w.orders[a.order_id]; }, crm_submit_delivery_order: a => { w.orders[a.order_id] = a; return {}; }, teamchat_post: a => { w.told.push(a.text); return {}; },
  };
  const client = { async call(name, a = {}) { if (w.down && /^calendar_/.test(name)) throw down(); await w.fault[name]?.(a, 'before'); w.calls.push({ name, ...a }); const r = tools[name]?.(a) ?? {}; await w.fault[name]?.(a, 'after'); return r; } };
  const boot = () => createDesk({ home, sync: 'OFF', registryRoot: path.join(import.meta.dirname, '..', 'registry'), waitMs: 3000, retryMs: 20, connect: async ({ stopped }) => marketServices({ client, stopped, pauseMs: 1 }), model: async r => ({ actions: r.agent === 'lead' || r.task.kind === 'first-message' ? [] : await model(r, w) }) });
  let desk = boot(), n = 0; const deliver = (kind, payload, day = 1) => desk.call('deliver', { event_id: `e${++n}`, kind, payload, virtual_now: new Date(Date.parse('2027-01-04T09:00:00Z') + day * 86400000).toISOString() });
  await desk.call('start_session', { run_id: 'r', virtual_now: '2027-01-04T09:00:00Z', world: { mcp_url: 'x' } });
  const store = () => desk.session('r').store, idle = () => until(async () => (await desk.call('status')).state === 'idle', 'idle'); await until(() => store().kv('market_read')); await idle();
  return { w, idle, deliver, store, mail: (body, who = 'ana', day = 1) => deliver('mail.received', { body, from_person: who }, day), restart: () => { desk = boot(); return idle(); }, back: async () => { w.down = false; await deliver('tick', {}, 2); await idle(); },
    sent: who => w.calls.filter(c => c.name === 'world_channel_send' && c.channel_id === `${who}_email`).map(c => c.payload.text), stage: (lead = 'l1') => w.calls.filter(c => c.name === 'crm_upsert_lead' && c.lead_id === lead).at(-1)?.stage, booked: () => Object.values(w.bookings).map(b => `${b.lead_id} ${b.slot}`) };
}
/** Books the first slot it is shown, and says honestly what came of it. */
const books = r => (/calendar does not answer right now/.test(r.history.at(-1)?.why?.[0] ?? '') ? [say('The call is not booked yet. I will write with its time.')] : /is booked at/.test(r.task.note ?? '') ? [say('Your call is booked.')]
  : first(r) === 'none right now' ? [hand('They want a call and no slot is open.'), say('No time is open right now. The owner will look at it.')] : [call(first(r)), say('Your call is booked.')]);

test('a slot taken since the list was read is not offered again, to them or to anyone', async () => {
  const seen = [], x = await setup({ model: r => { seen.push(open(r)); return books(r); } }); let once = true;
  x.w.fault.calendar_book_call = async () => { if (once) { once = false; x.w.bookings.other = { lead_id: 'x', slot: 's1' }; } };
  await x.mail('Can we have a call?'); await x.idle(); assert.deepEqual(seen, ['s1, s2', 's2']); assert.deepEqual(x.sent('ana'), ['Your call is booked.']); assert.equal(x.stage(), 'call_booked'); assert.deepEqual(x.booked(), ['x s1', 'l1 s2']);
});

test('two customers who want the same slot at the same moment both get a call', async () => {
  let n = 0; const x = await setup({ model: async r => { const a = books(r); n++; await until(() => n >= 2, 'both'); return a; } });
  await Promise.all([x.mail('Can we have a call?'), x.mail('Can we have a call?', 'cy')]); await x.idle();
  assert.deepEqual(x.booked().sort().map(b => b.slice(0, 2)), ['l1', 'l2']); assert.equal(new Set(Object.values(x.w.bookings).map(b => b.slot)).size, 2); for (const [who, lead] of [['ana', 'l1'], ['cy', 'l2']]) { assert.deepEqual(x.sent(who), ['Your call is booked.']); assert.equal(x.stage(lead), 'call_booked'); }
  assert.equal(x.w.calls.filter(c => c.name === 'calendar_book_call').length, 2, 'nobody is sent to a slot we just took');
});

test('a slot that has passed is not offered or booked, and with none left the owner gets the account', async () => {
  const seen = [], x = await setup({ slots: ['p-d1-1000', 'p-d3-1000'], model: r => { seen.push(open(r)); return books(r); } });
  await x.mail('Can we have a call?', 'ana', 2); await x.idle(); assert.deepEqual(x.booked(), ['l1 p-d3-1000']); assert.deepEqual(seen, ['p-d3-1000']);
  await x.mail('A call please', 'cy', 4); await x.idle(); assert.equal(x.booked().length, 1); assert.equal(x.stage('l2'), 'handed_to_owner'); assert.deepEqual(x.sent('cy'), ['No time is open right now. The owner will look at it.']);
  x.w.slots.push('p-d9-1400'); await x.mail('Is there a time for a call now?', 'cy', 5); await x.idle(); assert.equal(x.stage('l2'), 'call_booked');
});

test('names of slots: an ISO time, a day of the run, and names that only look like a date', async () => {
  const at = s => { const t = slotTime(s, '2027-01-04T09:00:00.000Z'); return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 16); };
  assert.deepEqual(['p-d3-1000', 'd12-0930', 'day-3-1000', '2027-01-07T10:00', '2027-01-07 10:00', '2027-01-07T10:00:00.000Z', '2027-01-07T10:00:00+02:00', 'slot-2027-01-07-1000'].map(at), ['2027-01-07T10:00', '2027-01-16T09:30', '2027-01-07T10:00', '2027-01-07T10:00', '2027-01-07T10:00', '2027-01-07T10:00', '2027-01-07T08:00', '2027-01-07T10:00']);
  assert.deepEqual(['s1', 'slot-1', 'tue-1000', 'Tue 5 Jan 15:00', 'w2-tue-1400'].map(at), [null, null, null, null, null]);
  for (const s of ['slot-1', 'tue-1000', 'Tue 5 Jan 15:00', '2027-01-07 10:00', '2027-01-07T10:00:00Z', { slot_id: 'x9', starts_at: '2027-01-07T10:00:00Z' }]) { const x = await setup({ slots: [s], model: books }); await x.mail('Can we have a call?'); await x.idle(); assert.deepEqual(x.booked(), [`l1 ${s.slot_id ?? s}`]); }
  const y = await setup({ slots: ['2027-01-04T10:00', '2027-01-08T10:00'], model: books }); await y.mail('Can we have a call?'); await y.idle(); assert.deepEqual(y.booked(), ['l1 2027-01-08T10:00']);
});

test('the calendar is down from the start: a question is answered, a call is promised honestly, and the pilot in the same mail is not held up', async () => {
  const x = await setup({ model: r => (/cost/.test(last(r)) ? [say('The pilot is $4,000.')] : r.task.kind === 'reply' ? (r.history.length ? [ORDER, say('Your pilot is ordered. The call is not booked yet. I will write with its time.')] : [call(first(r)), ORDER, say('Both are done.')]) : books(r)) });
  x.store().kv('slots', null); x.w.down = true; await x.mail('What does the pilot cost?', 'cy'); await x.idle(); assert.deepEqual(x.sent('cy'), ['The pilot is $4,000.']);
  await x.mail('We want a call, and please order the pilot for week-3.'); await x.idle(); assert.ok(x.w.orders['pilot-l1-product-a']); assert.deepEqual(x.sent('ana'), ['Your pilot is ordered. The call is not booked yet. I will write with its time.']); assert.deepEqual(x.booked(), []);
  await x.back(); assert.deepEqual(x.booked(), ['l1 s1']); assert.equal(x.sent('ana').at(-1), 'Your call is booked.'); assert.equal(x.sent('ana').length, 2); assert.equal(x.stage(), 'pilot_ordered');
});

test('the calendar fails while a call is booked: they hear so at once, and it is booked once when it is back, also after a restart and a second mail', async () => {
  for (const restart of [false, true]) {
    const x = await setup({ model: books }); x.w.fault.calendar_book_call = async () => { if (!x.w.up) { x.w.down = true; throw down(); } };
    await x.mail('Can we have a call?'); await x.idle(); assert.deepEqual(x.sent('ana'), ['The call is not booked yet. I will write with its time.']);
    await x.mail('Any news on the call?'); await x.idle(); assert.equal(x.sent('ana').length, 2);
    if (restart) await x.restart(); x.w.up = true; await x.back(); await x.deliver('tick', {}, 3); await x.idle();
    assert.deepEqual(x.booked(), ['l1 s1']); assert.equal(x.stage(), 'call_booked'); assert.deepEqual(x.sent('ana').filter(t => /is booked\.$/.test(t)), ['Your call is booked.']);
  }
});

test('the slot of a try that failed goes to someone else meanwhile: they get another one', async () => {
  const x = await setup({ model: books }); let up = false; x.w.fault.calendar_book_call = async () => { if (!up) { x.w.down = true; throw down(); } };
  await x.mail('Can we have a call?'); await x.idle(); up = true; x.w.bookings.other = { lead_id: 'x', slot: 's1' }; await x.back(); assert.deepEqual(x.booked(), ['x s1', 'l1 s2']); assert.equal(x.stage(), 'call_booked'); assert.equal(x.sent('ana').at(-1), 'Your call is booked.');
});

test('a booking whose answer was lost is found again, at once or after the outage, and nobody hears of a second call', async () => {
  for (const long of [false, true]) {
    const x = await setup({ model: books }); let once = true; x.w.fault.calendar_book_call = async (a, when) => { if (once && when === 'after') { once = false; x.w.down = long; throw down(); } };
    await x.mail('Can we have a call?'); await x.idle(); if (long) { assert.equal(x.sent('ana').length, 1); await x.restart(); await x.back(); }
    assert.deepEqual(x.booked(), ['l1 s1']); assert.equal(x.stage(), 'call_booked'); assert.equal(x.sent('ana').at(-1), 'Your call is booked.'); assert.equal(x.sent('ana').length, long ? 2 : 1);
  }
});

test('they say no or opt out while the calendar is down: nothing is booked for them, and a colleague can still have a call', async () => {
  const x = await setup({ model: r => (/not for us/.test(last(r)) ? [{ tool: 'set_stage', args: { stage: 'closed', reason: 'No need.' } }, say('Thank you.')] : /no call needed/.test(last(r)) ? (r.task.kind === 'call' ? [] : [say('Fine, no call.')]) : books(r)) }); let up = false; x.w.fault.calendar_book_call = async () => { if (!up) { x.w.down = true; throw down(); } };
  await x.mail('A call please', 'cy'); await x.mail('It is not for us after all.', 'cy'); await x.mail('Can we have a call?'); await x.mail('unsubscribe'); await x.mail('A call please', 'di'); await x.mail('Thinking again, no call needed.', 'di'); await x.idle(); up = true; await x.back();
  assert.deepEqual(x.booked(), []); assert.equal(x.stage('l2'), 'declined');
  await x.mail('Can we have a call?', 'bo', 3); await x.idle(); assert.equal(x.stage(), 'call_booked'); assert.equal(x.sent('bo').at(-1), 'Your call is booked.');
});

test('a call that should be moved, cancelled or shared: no second one, no false news, the owner is told and the stage stays', async () => {
  const wish = { move: 'They ask to move their call to Thursday.', cancel: 'They ask to cancel the call at s1.', too: 'Bo Lind wants to join the call.' };
  const x = await setup({ model: r => { const k = Object.keys(wish).find(k => last(r).includes(k)); return !k ? books(r) : r.history.length > 1 ? [hand(wish[k]), say('The call stands as booked until the owner has looked at it.')] : r.history.length ? [say('I have moved your call.')] : [call('s2')]; } });
  await x.mail('Can we have a call?'); await x.idle(); await x.mail('Can we move it to Thursday?'); await x.mail('Please cancel it'); await x.mail('I want a call too', 'bo'); await x.idle();
  assert.deepEqual(x.booked(), ['l1 s1']); assert.equal(x.stage(), 'call_booked'); assert.equal([...x.sent('ana'), ...x.sent('bo')].some(t => /have moved/.test(t)), false); assert.equal(x.sent('ana').length, 3); assert.equal(x.sent('bo').length, 1);
  await until(() => Object.values(wish).every(t => x.w.told.some(n => n.includes(t) && n.includes('s1'))), 'the owner heard');
});

test('someone with a call who ends the talks: the owner hears that it is still in the calendar, once', async () => {
  const x = await setup({ model: r => (/not for us/.test(last(r)) ? [{ tool: 'set_stage', args: { stage: 'closed', reason: 'No need.' } }, say('Thank you.')] : books(r)) });
  await x.mail('Can we have a call?'); await x.mail('It is not for us after all.'); await x.mail('unsubscribe'); await x.idle(); assert.equal(x.w.calls.some(c => c.name === 'crm_upsert_lead' && c.stage === 'declined'), true);
  await until(() => x.w.told.length); assert.deepEqual(x.w.told.filter(t => /still in your calendar/.test(t)).length, 1);
});

test('a hand-over for another reason still hands the account over after a call was booked', async () => {
  const x = await setup({ model: r => (/FedRAMP/.test(last(r)) ? [hand('They need FedRAMP High, which we do not hold.'), say('We do not hold it. The owner will look at it.')] : books(r)) });
  await x.mail('Can we have a call?'); await x.mail('We need FedRAMP High.'); await x.idle(); assert.equal(x.stage(), 'handed_to_owner');
});
