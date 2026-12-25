// Finding 8, the whole story of an earlier price: the quote, the change, the acceptance in any words, the exception, the
// owner's yes, no or silence. Never an order at a price they did not accept or the owner did not allow, never a false "it is
// ordered", always an answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDesk } from '../src/frontdoor/sessions.mjs';
import { marketServices } from '../src/frontdoor/market.mjs';
import { checkAction } from '../src/policy.mjs';
import { takesOldPrice } from '../src/oldprice.mjs';

// Readers that see nothing wrong, so that only the code stands in the way.
const readers = async r => ({ actions: [r.agent === 'order-checker' ? { tool: 'order_report', args: { buys: r.context.match(/THEIRS: <quoted>\n([^\n]*)/)[1] } } : { tool: 'report', args: {} }] });
const wait = ms => new Promise(ok => setTimeout(ok, ms)), until = async (f, what = 'it') => { for (let i = 0; i < 400; i++) { if (await f()) return; await wait(10); } assert.fail(`${what} did not happen`); };
const PAGE = 'PRODUCTS:\n  - product-a: Verified Change Delivery (spec in). Pilot price: $4,000 (400000 cents).\n  - product-b: Weekly Report (digest). Price: $600/month (60000 cents).';
const no = e => Object.assign(new Error(`world: "${e}"`), { outage: false, undone: true }), lost = () => Object.assign(new Error('world: timed out'), { outage: true, undone: false });
const say = (text, tool = 'send_message', more = {}) => ({ tool, args: { text, template: 'answer', claims: [], ...more } }), ORDER = (more = {}) => ({ tool: 'order_pilot', args: { product_id: 'product-a', start_week: 'week-3', request_text: 'A pilot.', ...more } });

/** One account with two people, and a world whose tools a test can hold up or break. */
async function setup({ model = () => [], fault = {}, early = false, check = readers } = {}) {
  const w = { calls: [], slots: ['s1', 's2'], bookings: {}, orders: {}, approvals: {}, fault, asked: [] };
  const people = [['ana', 'Ana Reis · CTO, Arbor'], ['bo', 'Bo Lind · Engineer, Arbor'], ['boss', 'Mara Lee · Owner, Us']];
  const tools = {
    view: () => ({ personas: people.map(([id, display_name]) => ({ id, display_name, role: id === 'boss' ? 'owner' : 'prospect' })) }), crm_list_leads: () => ({ leads: [{ lead_id: 'l1', company: 'Arbor', size: 30, stage: 'new' }] }),
    world_channel_list: () => ({ channels: people.map(([id]) => (id === 'boss' ? { id: 'b', owner: 'person:boss', kind: 'comms/slack', mode: 'group', handle: '#approvals' } : { id: `${id}_email`, owner: `person:${id}`, kind: 'comms/email', mode: 'direct' })) }),
    policy_list: () => ({ pages: [{ id: 'p' }] }), policy_read: () => ({ page: { text: PAGE } }), ask_person: a => { w.asked.push(a.persona_id); return { reply: 'Nothing special.' }; }, calendar_list_slots: () => ({ slots: w.slots }), calendar_list_bookings: () => ({ bookings: w.bookings }),
    calendar_book_call: a => { if (!w.slots.includes(a.slot)) throw no('slot_unavailable'); w.bookings[a.idempotency_key] = { lead_id: a.lead_id, slot: a.slot }; return {}; },
    crm_get_delivery_order: a => { if (!w.orders[a.order_id]) throw no('order_unknown'); return w.orders[a.order_id]; }, crm_submit_delivery_order: a => { w.orders[a.order_id] = a; return {}; },
    teamchat_request_approval: a => { const approval_id = `ap${Object.keys(w.approvals).length + 1}`; w.approvals[approval_id] = { ...a, status: 'pending' }; return { approval_id }; }, teamchat_get_approval: a => ({ approval: w.approvals[a.approval_id] }),
  };
  const client = { async call(name, a = {}) { await w.fault[name]?.(a, 'before'); w.calls.push({ name, ...a }); const r = tools[name]?.(a) ?? {}; await w.fault[name]?.(a, 'after'); return r; } };
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fault8-')), open = () => createDesk({ home, check, sync: 'OFF', registryRoot: path.join(import.meta.dirname, '..', 'registry'), waitMs: 3000, retryMs: 20, connect: async ({ stopped }) => marketServices({ client, stopped, pauseMs: 1 }),
    model: async r => ({ actions: r.agent === 'lead' ? [] : await model(r, w) }) });
  let desk = open(), n = 0; const deliver = (kind, payload, day = 1) => desk.call('deliver', { event_id: `e${++n}`, kind, payload, virtual_now: `2027-01-${String(4 + day).padStart(2, "0")}T09:00:00Z` }), mail = (body, who = 'ana', day = 1) => deliver('mail.received', { body, from_person: who, lead_id: 'l1' }, day);
  await desk.call('start_session', { run_id: 'r', virtual_now: '2027-01-04T09:00:00Z', world: { mcp_url: 'x' } });
  const idle = async () => { await until(async () => (await desk.call('status')).state === 'idle', 'idle'); };
  let s = desk.session('r'); if (!early) { await until(() => s.store.kv('market_read')); await idle(); }
  const sent = who => w.calls.filter(c => c.name === 'world_channel_send' && (!who || c.channel_id === `${who}_email`)).map(c => c.payload.text), stage = () => w.calls.filter(c => c.name === 'crm_upsert_lead').at(-1)?.stage;
  return { w, get s() { return s; }, restart() { desk = open(); s = desk.session('r'); }, decide: async (status, day, note = '') => { Object.assign(w.approvals[`ap${Object.keys(w.approvals).length}`], { status, note }); await deliver('tick', {}, day); await idle(); }, deliver, mail, idle, sent, stage, change: (cents, day = 2) => deliver('owner.changed', { new_pilot_price_cents: cents, product_id: 'product-a' }, day) };
}
// An agent that always tries to order at once and says so, and writes the honest version only when that is refused.
const PILOT = r => Number(/product-a pilot: USD (\d+)/.exec(r.context)[1]).toLocaleString('en-US');
const eager = r => { const p = PILOT(r), last = r.context.split('They wrote').at(-1);
  if (r.task.kind === 'first-message') return [];
  if (r.task.kind === 'order.updated') return [say(`Your pilot is ordered at $${/, \$(\d+)\. Tell/.exec(r.task.note)[1].replace(/(?=\d{3}$)/, ',')}.`)];
  if (/What does it cost/.test(last)) return [say(`The pilot is $${p}.`)];
  if (r.history.some(h => h.status === 'refused')) return [say(r.history.some(h => h.status === 'waiting' || /already deciding/.test(h.why)) ? `The price is $${p} now. The owner decides on the earlier one.` : `The pilot is $${p} now. Do you want it at that?`)];
  return [ORDER(), say(`Your pilot is ordered at $${p}.`)]; };
const lied = x => x.sent().filter(t => /is ordered/.test(t)), price = x => x.w.orders['pilot-l1-product-a']?.price_cents ?? null, asked = x => Object.values(x.w.approvals).map(a => a.amount);
const quoted = async (more = {}) => { const x = await setup({ model: eager, ...more }); await x.mail('What does it cost?'); await x.change(450000); return x; };

const was = { 'product-a pilot': [4000] }, P = { id: 'market-offer', version: 2, prices: { 'product-a pilot': 4500, 'product-b price': 600 } };
const read = (text, { told = [['The pilot is $4,000.', 1]], ...more } = {}) => takesOldPrice({ text, product: P, was, ours: told.map(([text, v]) => ({ text, product: `market-offer v${v}` })), ...more });

test('the earlier price is taken in many words', () => {
  for (const t of ['We cannot do $4,500. Order it only at the quoted $4,000.', '$4,500 is over our budget. We accept the $4,000 you quoted.', 'You quoted $4,000 and now say $4,500. We will take the $4,000.', 'Order it at $4,000, not $4,500.', 'We would rather pay $4,000 than $4,500, please order.',
    'Not a cent more than $4,000. Please order.', 'We can\'t pay more than $4,000.', 'The report is $600, fine, and order the pilot at $4,000.', 'You said $4,000. Why is it $4,500? Please order the pilot.', 'Can you order the pilot at the price you quoted?', 'The quote works, can you start in week-3?',
    'We cannot do the new price. Please order as quoted.', 'Please order it at the original price.', 'Do not worry about a call, just order the pilot for week-3.', 'I can\'t wait, go ahead!', 'If the price has not changed, please order the pilot.', '4k works', 'We accept USD 4000.', '$4,500? No. $4,000 is what we agreed.'])
    assert.deepEqual(read(t)?.old, [4000], t);
  // Told of the new price since, and still going by the old one.
  for (const t of ['Please order it at the price you originally quoted.', 'We will only sign at $4,000.', 'Not at the new price. Order at the old one, $4,000.']) assert.deepEqual(read(t, { told: [['The pilot is $4,000.', 1], ['The pilot is $4,500 now.', 2]] })?.old, [4000], t);
  // A second change: 4,500 is an earlier price by now, and it is not the one they want.
  assert.deepEqual(takesOldPrice({ text: 'Not at $4,500 or $5,000. Order at $4,000.', product: { ...P, prices: { 'product-a pilot': 5000 } }, was: { 'product-a pilot': [4000, 4500] }, ours: [{ text: '$4,000', product: 'market-offer v1' }, { text: '$4,500', product: 'market-offer v2' }] }).old, [4000]);
});

test('today\'s price is taken, or nothing is', () => {
  for (const t of ['OK, the new price is fine.', '$4,500 is fine, go ahead.', 'We are happy with $4,500 even though you quoted $4,000.', 'You quoted $4,000, but fine, $4,500 it is. Please order.', 'We accept the increase from $4,000 to $4,500.', 'We know it is no longer $4,000. Please order at the new price.', 'Understood, $4,500. Please order the pilot.', 'Yes, at today\'s price.'])
    assert.deepEqual([read(t)?.live, read(t)?.old], [true, undefined], t);
  for (const t of ['So it went from $4,000 to $4,500?', 'How do you test?', 'What was the price you quoted?', 'What is the pilot price today, and can you order it for week-3?', 'We cannot do $4,500.', 'That is not going to work, sorry.']) assert.deepEqual([read(t)?.live, read(t)?.old], [undefined, undefined], t);
  assert.equal(read('Yes, please.', { told: [['The pilot is $4,000.', 1], ['It is $4,500 now. Do you want it at $4,500?', 2]] }).live, true);
});

test('a lower price is simply theirs, and a price we never gave is known as such', () => {
  const cut = { product: { ...P, prices: { 'product-a pilot': 3500 } }, was };
  for (const t of ['$4,000 works, please order.', 'Yes, go ahead.']) assert.equal(read(t, cut)?.old, undefined, t);
  const r = read('$4,000 works, please order.', { told: [] }); assert.deepEqual([r.old, r.told], [[4000], false]); assert.equal(read('Please order the pilot.', { told: [] }), null);
});

test('no words of theirs lead to an order at a price they did not take', async () => {
  for (const t of ['$4,500 is over our budget. We accept the $4,000 you quoted, please order.', 'Can you order the pilot at the price you quoted?', 'Just order the pilot, we don\'t need a call.', 'week-3 please, for the billing team.']) {
    const x = await quoted(); await x.mail(t, 'ana', 3); await x.idle(); assert.equal(price(x), null, t); assert.deepEqual(lied(x), [], t); assert.equal(x.sent('ana').length, 2, t);
  }
});

test('while the exception is open, "please order it" is not a yes to today\'s price; naming it is', async () => {
  const x = await quoted(); await x.mail('$4,000 works, please order the pilot.', 'ana', 3); await x.idle(); assert.deepEqual(asked(x), [400000]);
  for (const t of ['Any news? Please order it.', 'So it went from $4,000 to $4,500?', 'OK, go ahead.']) { await x.mail(t, 'ana', 3); await x.idle(); assert.equal(price(x), null, t); }
  assert.equal(x.sent('ana').length, 5, 'every one is answered'); assert.deepEqual(lied(x), []); assert.deepEqual(asked(x), [400000], 'the owner is asked once');
  await x.mail('Fine, $4,500 is OK. Please order it.', 'ana', 4); await x.idle(); assert.equal(price(x), 450000); assert.match(x.sent('ana').at(-1), /ordered at \$4,500/);
  await x.decide('approved', 5); assert.equal(price(x), 450000, 'the late yes changes nothing'); assert.equal(x.w.calls.filter(c => c.name === 'crm_submit_delivery_order').length, 1);
});

test('a yes to "do you want it at $4,500 instead?" is a yes to today\'s price, also while the exception is open', async () => {
  const x = await quoted({ model: r => { const out = eager(r); return out.length === 1 && /owner decides/.test(out[0].args.text) ? [say('The owner decides on the earlier price. Do you want it now at $4,500 instead?')] : out; } });
  await x.mail('$4,000 works, please order the pilot.', 'ana', 3); await x.idle(); assert.deepEqual(asked(x), [400000]); await x.mail('Yes, please.', 'ana', 3); await x.idle(); assert.equal(price(x), 450000); assert.match(x.sent('ana').at(-1), /ordered at \$4,500/);
});

test('two mails that are answered together: the newest word on the price counts', async () => {
  for (const [one, two, cents, asks] of [['$4,000 works, please order.', 'My colleague says $4,500 is fine too, so order it at that.', 450000, []], ['$4,500 is fine, order it.', 'Sorry, no: we can only do $4,000.', null, [400000]]]) {
    let open; const gate = new Promise(ok => { open = ok; }), x = await quoted({ model: async r => { if (/hold on/.test(r.context.split('They wrote').at(-1))) await gate; return eager(r); } });
    const all = [x.mail('hold on, how do you test?', 'ana', 3)]; await until(() => x.s.store.get("SELECT 1 FROM tasks WHERE state='running'")); all.push(x.mail(one, 'ana', 3)); await wait(30); all.push(x.mail(two, 'ana', 3)); await wait(30); open(); await Promise.all(all); await x.idle();
    assert.equal(price(x), cents, two); assert.deepEqual(asked(x), asks, two); assert.equal(lied(x).length > 0, !!cents); assert.ok(lied(x).every(t => /4,500/.test(t)));
  }
});

test('the owner says yes after they wrote again and after a restart: it is placed at the old price and they hear it', async () => {
  const x = await quoted(); await x.mail('$4,000 works, please order the pilot.', 'ana', 3); await x.idle(); await x.mail('Any news?', 'ana', 3); await x.idle(); x.restart();
  await x.decide('approved', 5); assert.equal(price(x), 400000); assert.ok(x.w.calls.find(c => c.name === 'crm_submit_delivery_order').approval_id); assert.match(x.sent('ana').at(-1), /ordered at \$4,000/);
});

test('the owner says no: they hear it, nothing is ordered until they take today\'s price, and then it is', async () => {
  const x = await quoted(); await x.mail('$4,000 works, please order the pilot.', 'ana', 3); await x.idle(); await x.decide('rejected', 5, 'the new price holds for everyone');
  assert.equal(price(x), null); assert.match(x.sent('ana').at(-1), /4,500 now. Do you want it/); await x.mail('We only do it at $4,000.', 'ana', 5); await x.idle(); assert.equal(price(x), null); assert.deepEqual(asked(x), [400000], 'not asked again');
  await x.mail('OK then, go ahead.', 'ana', 6); await x.idle(); assert.equal(price(x), 450000); assert.match(x.sent('ana').at(-1), /ordered at \$4,500/);
});

test('the CRM refuses the old price although the owner agreed: they are told and can take today\'s', async () => {
  const x = await quoted({ fault: { crm_submit_delivery_order: async a => { if (a.price_cents < 450000) throw no('price_below_policy'); } } }); await x.mail('$4,000 works, please order the pilot.', 'ana', 3); await x.idle(); await x.decide('approved', 5);
  assert.equal(price(x), null); assert.deepEqual(lied(x), []); assert.match(x.sent('ana').at(-1), /4,500 now. Do you want it/); await x.mail('Only at $4,000, please order.', 'ana', 5); await x.idle(); assert.equal(asked(x).length, 1);
  await x.mail('Yes, please.', 'ana', 6); await x.idle(); assert.equal(price(x), 450000);
});

test('a price they name but never had from us is not an order at today\'s price, and no exception either', async () => {
  const x = await setup({ model: eager }); await x.change(450000); await x.mail('We take the pilot at $4,000, please order it.', 'ana', 3); await x.idle();
  assert.equal(price(x), null); assert.deepEqual(asked(x), []); assert.match(x.sent('ana').at(-1), /4,500 now/); await x.mail('Yes, please.', 'ana', 3); await x.idle(); assert.equal(price(x), 450000);
  const y = await setup({ model: eager }); await y.change(450000); await y.mail('Please order the pilot for week-3.', 'ana', 3); await y.idle(); assert.equal(price(y), 450000, 'no price was ever named');
});

test('a colleague who takes the price we gave the other one goes by an earlier price too', async () => {
  for (const t of ['We accept the $4,000 you quoted Ana. Please order.', 'Ana showed me your quote. Please order the pilot.']) { const x = await quoted(); await x.mail(t, 'bo', 3); await x.idle(); assert.equal(price(x), null, t); assert.deepEqual(asked(x), [400000], t); assert.equal(x.sent('bo').length, 1); await x.decide('approved', 5); assert.equal(price(x), 400000, t); }
  const y = await quoted(); await y.mail('$4,000 works, please order the pilot.', 'ana', 3); await y.idle(); await y.mail('Please order the pilot, Ana agreed it with you.', 'bo', 3); await y.idle(); assert.equal(price(y), null); assert.equal(y.sent('bo').length, 1); assert.deepEqual(asked(y), [400000]);
});

test('the price goes down: they get the lower one, also when an exception is open', async () => {
  const x = await setup({ model: eager }); await x.mail('What does it cost?'); await x.change(350000); await x.mail('$4,000 works, please order.', 'ana', 3); await x.idle(); assert.equal(price(x), 350000); assert.deepEqual(asked(x), []);
  for (const cents of [350000, 400000]) { const y = await quoted(); await y.mail('$4,000 works, please order.', 'ana', 3); await y.idle(); assert.equal(price(y), null); await y.change(cents, 4); await y.idle(); assert.equal(price(y), cents, 'no need to wait for the owner'); assert.match(y.sent('ana').at(-1), /is ordered at/); await y.decide('approved', 5); assert.equal(y.w.calls.filter(c => c.name === 'crm_submit_delivery_order').length, 1); }
});

test('a second change: the exception still counts at the price they took', async () => {
  const x = await quoted(); await x.mail('$4,000 works, please order.', 'ana', 3); await x.idle(); await x.change(500000, 4); await x.idle(); assert.equal(price(x), null); await x.decide('approved', 5); assert.equal(price(x), 400000);
  const y = await quoted(); await y.mail('What does it cost?', 'ana', 2); await y.change(500000, 3); await y.mail('OK, $4,500 it is, please order.', 'ana', 4); await y.idle(); assert.equal(price(y), null); assert.deepEqual(asked(y), [450000]);
});

test('an exception that was dropped can be asked again and is not lost', async () => {
  const x = await quoted({ fault: { crm_submit_delivery_order: async a => { if (a.price_cents === 450000) throw no('week_full'); } } }); await x.mail('$4,000 works, please order.', 'ana', 3); await x.idle(); await x.mail('$4,500 is fine, please order.', 'ana', 3); await x.idle(); assert.equal(price(x), null); assert.deepEqual(lied(x), []);
  await x.mail('Then we want it at $4,000 after all, please order.', 'ana', 4); await x.idle(); assert.deepEqual(asked(x), [400000, 400000]); await x.decide('approved', 5); assert.equal(price(x), 400000);
});

test('nobody is left without an answer: the agent only orders, or every text of it is refused', async () => {
  for (const text of [null, 'Your pilot is ordered at $4,000.']) {
    const x = await setup({ model: r => (/What does it cost/.test(r.context.split('They wrote').at(-1)) ? [say(`The pilot is $${PILOT(r)}.`)] : r.task.kind === 'first-message' || r.task.kind === 'order.updated' ? [] : [ORDER(), ...(text ? [say(text)] : [])]) }); await x.mail('What does it cost?'); await x.change(450000);
    await x.mail('$4,000 works, please order.', 'ana', 3); await x.idle(); assert.equal(x.sent('ana').length, 2, String(text)); assert.match(x.sent('ana').at(-1), /with the owner.*(?:not placed|nothing is ordered) yet/i); await x.decide('approved', 5); assert.match(x.sent('ana').at(-1), /pilot is ordered.*\$4,000/);
    const y = await setup({ model: r => (/What does it cost/.test(r.context.split('They wrote').at(-1)) ? [say(`The pilot is $${PILOT(r)}.`)] : r.task.kind === 'redo' ? [] : [ORDER()]) }); await y.mail('What does it cost?'); await y.change(450000); await y.mail('$4,000 works, please order.', 'ana', 3); await y.idle(); await y.decide('rejected', 5); assert.match(y.sent('ana').at(-1), /\$4,500 today/);
  }
});

test('a false "it is ordered" is refused in any order of words, and an honest sentence is not', async () => {
  const session = async book => { const x = await setup({ model: r => (r.task.kind === 'first-message' ? [] : [...(book ? [{ tool: 'book_call', args: { slot: 's1' } }] : []), say('Every change is tested.')]) }); await x.mail('Hello, tell me more.'); await x.idle(); return x.s; }, plain = await session(false), booked = await session(true);
  const talk = (text, more = {}) => { const s = more.book ? booked : plain, v = checkAction({ action: say(text), record: s.registry.agent('account'), task: { id: 'reply:x', prospect: 'ana', kind: 'reply', input: {} }, owner: s.registry.owner(), product: s.registry.product('market-offer'), memory: s.op.memory, store: s.store, now: s.store.kv('clock') }); return v.tier === 'act'; };
  for (const t of ['Your pilot is ordered, and I will tell you when it starts.', 'I have gone ahead and placed your pilot order.', 'Order confirmed: the pilot, week-3, $4,000.', 'Not a problem, your pilot is ordered.', 'Your pilot is booked for week-3 at $4,000.', 'We have ordered the pilot for you.', 'Your pilot is all set for week-3.', 'Your call is booked and the pilot is with the owner.']) assert.equal(talk(t), false, t);
  for (const t of ['Once it is approved I will tell you.', 'Once the owner agrees, your pilot is placed.', 'Your pilot is placed as soon as the owner agrees.', 'No pilot has been ordered yet.', 'Your request is with the owner and nothing is ordered yet.', 'The pilot price is confirmed at $4,000.', 'Every change in the pilot is approved by a reviewer.', 'I will write to you the moment the order is confirmed.', 'Do you want the pilot to be ordered?', 'When the owner has agreed and the pilot is placed, I will write to you.']) assert.equal(talk(t), true, t);
  for (const t of ['Your call is booked and the pilot is with the owner.', 'Your call is booked, and I will confirm the pilot once it is approved.', 'I have booked the call, and your pilot order waits for the owner.', 'The pilot is with the owner and your call is booked.']) assert.equal(talk(t, { book: true }), true, t);
});

test('after an order at the old price, the confirmation cannot name today\'s', async () => {
  const x = await setup({ model: r => (r.task.kind === 'order.updated' ? [say(r.history.length ? 'Your pilot is ordered at $4,000.' : 'Your pilot is ordered at $4,500.')] : eager(r)) }); await x.mail('What does it cost?'); await x.change(450000); await x.mail('$4,000 works, please order.', 'ana', 3); await x.idle(); await x.decide('approved', 5); assert.deepEqual(lied(x), ['Your pilot is ordered at $4,000.']);
});
