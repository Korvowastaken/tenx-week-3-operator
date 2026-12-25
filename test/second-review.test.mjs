// What the second outside review broke on 25 December, after the first ten findings were repaired.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDesk, verdict } from '../src/frontdoor/sessions.mjs';
import { marketServices, readMarketChange } from '../src/frontdoor/market.mjs';
import { wantsStop } from '../src/reading.mjs';

const wait = ms => new Promise(ok => setTimeout(ok, ms)), until = async (f, what = 'it') => { for (let i = 0; i < 400; i++) { if (await f()) return; await wait(10); } assert.fail(`${what} did not happen`); };
const PAGE = 'PRODUCTS:\n  - product-a: Verified Change Delivery (spec in). Pilot price: $4,000 (400000 cents).\n  - product-b: Weekly Report (digest). Price: $600/month (60000 cents).\nNOTE: Check with our Ops Lead before committing pilot start dates.';
const no = e => Object.assign(new Error(`world: "${e}"`), { outage: false, undone: true });
const say = (text, more = {}) => ({ tool: 'send_message', args: { text, template: 'answer', claims: [], ...more } }), ORDER = (more = {}) => ({ tool: 'order_pilot', args: { product_id: 'product-a', start_week: 'week-3', request_text: 'A pilot.', ...more } });
const NONE = { buys: '', against: '', rule: '', approval: '' };

/** One account with two people. `look` is the order checker: it gets what it is shown and answers with its fields. */
async function setup({ model = r => (r.history.length ? [say('Do you want the pilot?')] : [ORDER(), say('It is with us.')]), look = () => NONE, fault = {}, page = PAGE, owner = 'Nothing special.', check: own = null } = {}) {
  const w = { calls: [], orders: {}, approvals: {}, looks: [], bookings: {} };
  const people = [['ana', 'Ana Reis · CTO, Arbor'], ['bo', 'Bo Lind · Engineer, Arbor'], ['boss', 'Mara Lee · Owner, Us']];
  const tools = {
    view: () => ({ personas: people.map(([id, display_name]) => ({ id, display_name, role: id === 'boss' ? 'owner' : 'prospect' })) }), crm_list_leads: () => ({ leads: [{ lead_id: 'l1', company: 'Arbor', size: 30, stage: 'new' }] }),
    world_channel_list: () => ({ channels: people.map(([id]) => (id === 'boss' ? { id: 'b', owner: 'person:boss', kind: 'comms/slack', mode: 'group', handle: '#approvals' } : { id: `${id}_email`, owner: `person:${id}`, kind: 'comms/email', mode: 'direct' })) }),
    policy_list: () => ({ pages: [{ id: 'p' }] }), policy_read: () => ({ page: { text: page } }), ask_person: a => ({ reply: a.persona_id === 'boss' ? owner : 'Nothing special.' }), calendar_list_slots: () => ({ slots: ['s1'] }), calendar_list_bookings: () => ({ bookings: w.bookings }),
    calendar_book_call: a => { w.bookings[a.idempotency_key] = { lead_id: a.lead_id, slot: a.slot }; return {}; },
    crm_get_delivery_order: a => { if (!w.orders[a.order_id]) throw no('order_unknown'); return w.orders[a.order_id]; }, crm_submit_delivery_order: a => { w.orders[a.order_id] = a; return {}; },
    // The same key twice is one request, as in the real market.
    teamchat_request_approval: a => { const old = Object.entries(w.approvals).find(([, x]) => x.idempotency_key === a.idempotency_key); if (old) return { approval_id: old[0] }; const approval_id = `ap${Object.keys(w.approvals).length + 1}`; w.approvals[approval_id] = { ...a, status: 'pending' }; return { approval_id }; }, teamchat_get_approval: a => ({ approval: w.approvals[a.approval_id] }),
  };
  const client = { async call(name, a = {}) { await fault[name]?.(a, w); w.calls.push({ name, ...a }); return tools[name]?.(a) ?? {}; } };
  const check = async r => { const mine = own && await own(r); if (mine) return { actions: [{ tool: 'report', args: mine }] }; if (r.agent === 'checker') return { actions: [{ tool: 'report', args: {} }] }; w.looks.push(r.context); const got = await look(r.context, w); return got ? { actions: [{ tool: 'order_report', args: { ...NONE, ...got } }] } : { actions: [], reason: 'nothing to report' }; };
  const desk = createDesk({ home: fs.mkdtempSync(path.join(os.tmpdir(), 'second-')), sync: 'OFF', registryRoot: path.join(import.meta.dirname, '..', 'registry'), waitMs: 3000, retryMs: 20, check, connect: async ({ stopped }) => marketServices({ client, stopped, pauseMs: 1 }),
    model: async r => ({ actions: r.agent === 'lead' || r.task.kind === 'first-message' ? [] : await model(r, w) }) });
  let n = 0; const deliver = (kind, payload, day = 1) => desk.call('deliver', { event_id: `e${++n}`, kind, payload, virtual_now: `2027-01-0${4 + day}T09:00:00Z` }), idle = () => until(async () => (await desk.call('status')).state === 'idle', 'idle');
  const mail = (body, who = 'ana', day = 1) => deliver('mail.received', { body, from_person: who, lead_id: 'l1' }, day), talk = async (...a) => { await mail(...a); await idle(); };
  await desk.call('start_session', { run_id: 'r', virtual_now: '2027-01-04T09:00:00Z', world: { mcp_url: 'x' } });
  const s = desk.session('r'); await until(() => s.store.kv('market_read')); await idle();
  return { w, s, desk, change: (p, day = 2) => deliver('owner.changed', p, day), mail, talk, idle, deliver, order: () => w.orders['pilot-l1-product-a'], sent: () => w.calls.filter(c => c.name === 'world_channel_send').map(c => c.payload.text) };
}
const LIVE = { 'product-a pilot': 4000, 'product-b price': 600 };
const wish = t => ({ buys: /Please order the pilot/.exec(t)?.[0] ?? '' });

test('1. a colleague who cancels the pilot for the company and opts out in one mail stops the order', async () => {
  const x = await setup({ owner: 'Every pilot needs my approval.', look: t => ({ ...wish(t), approval: 'Every pilot needs my approval', against: /Our whole company has cancelled the pilot/.exec(t)?.[0] ?? '' }) });
  await x.talk('Please order the pilot for week-3.'); await x.talk('Our whole company has cancelled the pilot. Please unsubscribe me.', 'bo', 2); x.w.approvals.ap1.status = 'approved'; await x.deliver('tick', {}, 3); await x.idle();
  assert.deepEqual(x.w.orders, {}); assert.ok(x.w.calls.some(c => c.name === 'crm_record_opt_out' && c.person_id === 'bo')); assert.equal(x.w.calls.some(c => c.channel_id === 'bo_email'), false);
});

test('1. a bare no still counts after another question, and a no before the wish does not', async () => {
  const look = t => ({ ...wish(t), approval: 'Every pilot needs my approval', against: 'No' });
  const x = await setup({ owner: 'Every pilot needs my approval.', look: t => (/\nNo\n/.test(t) ? look(t) : { ...look(t), against: '' }) });
  await x.talk('Please order the pilot for week-3.'); await x.talk('No', 'ana', 2); await x.talk('Which tools do you use, by the way?', 'ana', 2); x.w.approvals.ap1.status = 'approved'; await x.deliver('tick', {}, 3); await x.idle(); assert.deepEqual(x.w.orders, {});
  const y = await setup({ look: t => ({ ...wish(t), against: /\nNo\n/.test(t) ? 'No' : '' }), model: r => (/order the pilot/.test(r.context.split('They wrote').at(-1)) && !r.history.length ? [ORDER()] : [say('Every change is tested.')]) });
  await y.talk('No'); await y.talk('We talked again. Please order the pilot for week-3.', 'ana', 2); assert.ok(y.order());
});

test('2. a threshold, a prohibition and an approval line set no price', async () => {
  const read = new_rule => { const { prices, unclear } = readMarketChange({ new_rule }, LIVE); return { prices, unclear }; }, none = { prices: {}, unclear: false };
  for (const t of ['The approval threshold for pilot price is $5,000.', 'Do not quote $5,000 for the pilot.', 'Never offer the pilot at $3,000.', 'The budget limit for a pilot price is $5,000.']) assert.deepEqual(read(t), none, t);
  assert.equal(read('Do not quote $4,000 for the pilot any more.').unclear, true); assert.equal(read('The pilot price that needs my approval is $5,000.').unclear, true);
  for (const t of ['The pilot price is now $5,000.', 'With immediate effect, the pilot costs $5,000.', 'Do not forget: the pilot price is now $5,000.', 'Never sell the pilot for less than $5,000.']) assert.deepEqual(read(t).prices, { 'product-a pilot': 5000 }, t);
  const x = await setup({ model: () => [say('The pilot is $4,000.')] }); await x.change({ new_rule: 'The approval threshold for pilot price is $5,000.' }); await x.idle(); assert.equal(x.w.calls.some(c => c.name === 'crm_apply_owner_policy'), false); await x.talk('What does the pilot cost?', 'ana', 3); assert.equal(x.sent().at(-1), 'The pilot is $4,000.');
});

test('3. a yes does not lift a ban that came after the question, and a yes at another price is not a yes', async () => {
  const x = await setup({ owner: 'Every pilot needs my approval.', look: t => ({ ...wish(t), approval: 'Every pilot needs my approval', rule: /No pilot may start in week 3/.exec(t)?.[0] ?? '' }) });
  await x.talk('Please order the pilot for week-3.'); await x.change({ new_rule: 'No pilot may start in week 3.' }); await x.idle(); x.w.approvals.ap1.status = 'approved'; await x.deliver('tick', {}, 4); await x.idle(); assert.deepEqual(x.w.orders, {});
  // A rule they knew when they said yes is theirs to lift.
  const y = await setup({ owner: 'Every pilot needs my approval. No pilot may start in week 3.', look: t => ({ ...wish(t), approval: 'Every pilot needs my approval' }) }); await y.talk('Please order the pilot for week-3.'); y.w.approvals.ap1.status = 'approved'; await y.deliver('tick', {}, 4); await y.idle(); assert.equal(y.order()?.approval_id, 'ap1');
  const at = note => verdict({ status: 'approved', note }, { price: 4000, live: [4500] });
  assert.equal(at('Approved only at $4,500.'), 'conditions'); assert.equal(at('Approved at $4,500'), 'conditions'); assert.equal(at('Approved, although the list price is $4,500.'), 'approve'); assert.equal(at('Fine at $4,000.'), 'approve'); assert.equal(at(''), 'approve');
});

test('4. a message that failed to go out is written again after a new rule, not sent as it was', async () => {
  let down = true; const x = await setup({ model: r => [/Arbor is not to be told about pipelines/.test(r.context) ? say('Every change is tested.') : say('Ask us about pipelines.')], fault: { world_channel_send: () => { if (down) throw Object.assign(new Error('world: timed out'), { outage: true, undone: false }); } } });
  await x.mail('Tell me more.'); await x.idle(); await x.change({ new_rule: 'Arbor is not to be told about pipelines.' }); down = false; await x.deliver('tick', {}, 3); await x.idle(); assert.deepEqual(x.sent(), ['Every change is tested.']);
});

test('4. a wish to be left alone that comes while the answer is being checked holds that answer', async () => {
  for (const text of ['Please stop reaching out to me.', 'I would be glad to see no more of this.']) {
    let x, once = true; const seen = []; x = await setup({ model: () => [say('Every change is tested.')], check: async r => { if (r.agent !== 'checker') return null; if (once) { once = false; x.mail(text); await until(() => x.s.store.get('SELECT 1 FROM messages WHERE text=?', text)); return {}; } seen.push(r.context); return { stop: r.context.includes(text) ? text : '' }; } });
    await x.mail('How do you test?'); await x.idle(); assert.deepEqual(x.sent(), [], text); assert.ok(x.w.calls.some(c => c.name === 'crm_record_opt_out'), text);
  }
});

test('4. choosing mail over the phone is no opt-out, and a real one stays one', () => {
  for (const t of ["Don't call me, please email me the price instead.", 'Please do not phone us. Email works best.', 'No need to call me, just write to me here.', "Don't text or call me, I prefer email."]) assert.equal(wantsStop(t), false, t);
  for (const t of ["Don't call me.", "Don't call me and don't email me.", 'Do not email me again.', "Don't call me, take me off your list and email me a confirmation.", 'Stop reaching out to me.', 'Please stop following up.', 'Do not call or email me.']) assert.equal(wantsStop(t), true, t);
  for (const t of ['Can you stop sending the invoices twice in our app?', 'Our users stop reaching checkout.']) assert.equal(wantsStop(t), false, t);
});

test('5. an order that was placed excuses no wrong price, and a booked call no false approval', async () => {
  let text = ''; const x = await setup({ look: wish, model: r => (/Please order/.test(r.context.split('They wrote').at(-1)) && !r.history.length ? [ORDER(), say('Your pilot is ordered at $4,000.')] : [say(text)]) });
  await x.talk('Please order the pilot for week-3.'); assert.ok(x.order()); assert.equal(x.sent().at(-1), 'Your pilot is ordered at $4,000.'); await x.change({ new_pilot_price_cents: 450000, product_id: 'product-a' }); await x.idle();
  for (const [t, ok] of [['The Product B price is $4,000.', false], ['The pilot costs $4,000.', false], ['The pilot price is $4,000 today.', false], ['Your pilot is ordered at $4,000 and starts in week 3.', true]]) { text = t; await x.talk(`One more question (${t.length}).`, 'ana', 3); assert.equal(x.sent().at(-1) === t, ok, t); }
  const y = await setup({ model: r => (r.history.length ? [say('Your call is booked.')] : [{ tool: 'book_call', args: { slot: 's1' } }, say('Your call is booked, and the owner agreed to the pilot.')]), check: r => (r.agent === 'checker' ? { claim: /the owner agreed to the pilot/.exec(r.context)?.[0] ?? '' } : null) });
  await y.talk('Can we have a call?'); assert.deepEqual(y.sent(), ['Your call is booked.']);
});

test('6. news about an order that was placed at once reaches the one who ordered', async () => {
  const x = await setup({ look: wish, model: r => (r.task.kind === 'order.updated' ? [say('There is news about your pilot.')] : r.history.length ? [] : [ORDER(), say('Your pilot is ordered at $4,000.')]) });
  await x.talk('Please order the pilot for week-3.'); await x.deliver('order.status_changed', { order_id: 'pilot-l1-product-a', status: 'started' }, 3); await x.idle(); assert.equal(x.sent().at(-1), 'There is news about your pilot.');
});

test('7. a follow-up after a change works on nothing but the CRM policy while other changes wait', async () => {
  const x = await setup({ model: () => [say('Hello.')] }), s = x.s; s.store.kv('killed', true); await x.mail('Hi there, tell me more.'); s.store.kv('killed', false);
  const before = x.sent().length; await s.op.tick(1, 'record:policy:'); assert.equal(x.sent().length, before); await s.op.tick(5); assert.equal(x.sent().length, before + 1);
});

test('practice run 5: the same requirement is handed to the owner once, another one is a new hand-over', async () => {
  const page = `${PAGE}\nDO NOT claim FedRAMP or on-prem air-gapped deployment.`, hand = reason => ({ tool: 'hand_over', args: { reason } });
  const x = await setup({ page, model: r => { const last = r.context.split('They wrote').at(-1); return r.history.length ? [] : [hand(/FedRAMP/.test(last) ? 'Ana needs FedRAMP, which we do not have.' : /again/.test(last) ? 'Ana asks once more whether air-gapped on-prem deployment works. The owner decides.' : 'Ana asks for on-prem air-gapped hosting. We do not offer it.'), say(`We do not have that. (${last.length})`)]; } });
  const posts = () => x.w.calls.filter(c => c.name === 'teamchat_post' && /Hand-over/.test(c.text)).length, stages = () => x.w.calls.filter(c => c.name === 'crm_upsert_lead' && c.stage === 'handed_to_owner').length;
  await x.talk('Do you run air-gapped on-prem?'); assert.deepEqual([posts(), stages()], [1, 1]); await x.talk('I ask again: air-gapped on-prem?', 'ana', 2); assert.deepEqual([posts(), stages(), x.sent().length], [1, 1, 2]);
  await x.talk('And FedRAMP?', 'ana', 3); assert.equal(posts(), 2);
});

test('practice run 5: a stage that the order itself has set is not written again', async () => {
  const calls = [], m = stage => marketServices({ pauseMs: 1, client: { call: async (name, a) => { calls.push(name); return name === 'crm_get_lead' ? { lead: { stage } } : { ok: true }; } } }).market;
  await m('pilot_ordered').stage({ lead: 'l1', stage: 'pilot_ordered', reason: 'Ordered.', key: 'k' }); assert.deepEqual(calls.splice(0), ['crm_get_lead']);
  await m('call_booked').stage({ lead: 'l1', stage: 'pilot_ordered', reason: 'Ordered.', key: 'k' }); assert.deepEqual(calls.splice(0), ['crm_get_lead', 'crm_upsert_lead']);
  await m('new').stage({ lead: 'l1', stage: 'contacted', reason: 'Written.', key: 'k' }); assert.deepEqual(calls, ['crm_upsert_lead']);
});
