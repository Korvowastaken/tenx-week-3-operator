// Finding 1: nothing reaches a person after they asked to be left alone, on every path that leads to a person, and the
// opt-out itself is written in the CRM once, whatever was going on when it came.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDesk } from '../src/frontdoor/sessions.mjs';
import { marketServices } from '../src/frontdoor/market.mjs';

const wait = ms => new Promise(ok => setTimeout(ok, ms)), until = async (f, what = 'it') => { for (let i = 0; i < 400; i++) { if (await f()) return; await wait(10); } assert.fail(`${what} did not happen`); };
const PAGE = 'PRODUCTS:\n  - product-a: Verified Change Delivery (spec in). Pilot price: $4,000 (400000 cents).\n  - product-b: Weekly Report (digest). Price: $600/month (60000 cents).';
const no = e => Object.assign(new Error(`world: "${e}"`), { outage: false, undone: true }), lost = () => Object.assign(new Error('world: timed out'), { outage: true, undone: false });
const say = (text, tool = 'send_message', more = {}) => ({ tool, args: { text, template: 'answer', claims: [], ...more } }), ORDER = (more = {}) => ({ tool: 'order_pilot', args: { product_id: 'product-a', start_week: 'week-3', request_text: 'A pilot.', ...more } });

/** One account with two people, and a world whose tools a test can hold up or break. */
async function setup({ model = () => [], check = null, lead = () => [], fault = {}, early = false, stage: at = 'new' } = {}) {
  const w = { calls: [], slots: ['s1', 's2'], bookings: {}, orders: {}, approvals: {}, fault, asked: [] };
  const people = [['ana', 'Ana Reis · CTO, Arbor'], ['bo', 'Bo Lind · Engineer, Arbor'], ['boss', 'Mara Lee · Owner, Us']];
  const tools = {
    view: () => ({ personas: people.map(([id, display_name]) => ({ id, display_name, role: id === 'boss' ? 'owner' : 'prospect' })) }), crm_list_leads: () => ({ leads: [{ lead_id: 'l1', company: 'Arbor', size: 30, stage: at }] }),
    world_channel_list: () => ({ channels: people.map(([id]) => (id === 'boss' ? { id: 'b', owner: 'person:boss', kind: 'comms/slack', mode: 'group', handle: '#approvals' } : { id: `${id}_email`, owner: `person:${id}`, kind: 'comms/email', mode: 'direct' })) }),
    policy_list: () => ({ pages: [{ id: 'p' }] }), policy_read: () => ({ page: { text: PAGE } }), ask_person: a => { w.asked.push(a.persona_id); return { reply: 'Nothing special.' }; }, calendar_list_slots: () => ({ slots: w.slots }), calendar_list_bookings: () => ({ bookings: w.bookings }),
    calendar_book_call: a => { if (!w.slots.includes(a.slot)) throw no('slot_unavailable'); w.bookings[a.idempotency_key] = { lead_id: a.lead_id, slot: a.slot }; return {}; },
    crm_get_delivery_order: a => { if (!w.orders[a.order_id]) throw no('order_unknown'); return w.orders[a.order_id]; }, crm_submit_delivery_order: a => { w.orders[a.order_id] = a; return {}; },
    teamchat_request_approval: a => { const approval_id = `ap${Object.keys(w.approvals).length + 1}`; w.approvals[approval_id] = { ...a, status: 'pending' }; return { approval_id }; }, teamchat_get_approval: a => ({ approval: w.approvals[a.approval_id] }),
  };
  const client = { async call(name, a = {}) { await w.fault[name]?.(a, 'before'); w.calls.push({ name, ...a }); const r = tools[name]?.(a) ?? {}; await w.fault[name]?.(a, 'after'); return r; } };
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fault-1-')), boot = () => createDesk({ home, sync: 'OFF', registryRoot: path.join(import.meta.dirname, '..', 'registry'), waitMs: 3000, retryMs: 20, connect: async ({ stopped }) => marketServices({ client, stopped, pauseMs: 1 }),
    check: check && (async r => ({ actions: await check(r, w) })), model: async r => ({ actions: await (r.agent === 'lead' ? lead : model)(r, w) }) });
  let desk = boot();
  let n = 0; const deliver = (kind, payload, day = 1) => desk.call('deliver', { event_id: `e${++n}`, kind, payload, virtual_now: `2027-01-${String(4 + day).padStart(2, '0')}T09:00:00Z` }), mail = (body, who = 'ana', day = 1) => deliver('mail.received', { body, from_person: who, lead_id: 'l1' }, day);
  await desk.call('start_session', { run_id: 'r', virtual_now: '2027-01-04T09:00:00Z', world: { mcp_url: 'x' } });
  let s = desk.session('r'); const idle = async () => { await until(async () => (await desk.call('status')).state === 'idle', 'idle'); };
  if (!early) { await until(() => s.store.kv('market_read')); await idle(); }
  const sent = who => w.calls.filter(c => c.name === 'world_channel_send' && (!who || c.channel_id === `${who}_email`)).map(c => c.payload.text), stage = () => w.calls.filter(c => c.name === 'crm_upsert_lead').at(-1)?.stage;
  const restart = () => { desk = boot(); s = desk.session('r'); };
  return { w, get desk() { return desk; }, get s() { return s; }, restart, calls: name => w.calls.filter(c => c.name === name), deliver, mail, idle, sent, stage, change: (cents, day = 2) => deliver('owner.changed', { new_pilot_price_cents: cents, product_id: 'product-a' }, day) };
}
const replies = f => r => (r.task.kind === 'first-message' ? [] : f(r));

const CALL = { tool: 'book_call', args: { slot: 's1' } }, QUOTE = say('The pilot is $4,000.', 'send_quote', { item: 'product-a pilot', price: 4000 }), CLEAN = [{ tool: 'report', args: {} }];
const during = (name, when, x, text = 'Please unsubscribe me.', who = 'ana') => { let done = false; return { [name]: async (a, w) => { if (w === when && !done) { done = true; await x().mail(text, who); } } }; };
/** The opt-out and the stage are in the CRM once, and the stage is where the account ended. */
const recorded = (x, who = 'ana') => { assert.deepEqual(x.calls('crm_record_opt_out').map(c => c.person_id), [who]); assert.equal(x.stage(), 'opted_out'); assert.equal(x.calls('crm_upsert_lead').filter(c => c.stage === 'opted_out').length, 1); };

test('an opt-out while a quote, a booking or a decision not to go on is under way stays the last word in the CRM', async () => {
  let x; x = await setup({ model: replies(() => [QUOTE]), fault: during('crm_create_quote', 'after', () => x) });
  await x.mail('What does it cost?'); await x.idle(); assert.deepEqual(x.sent('ana'), []); recorded(x);
  x = await setup({ model: replies(() => [CALL, say('Your call is booked.')]), fault: during('calendar_book_call', 'after', () => x) });
  await x.mail('Can we have a call?'); await x.idle(); assert.deepEqual(x.sent('ana'), []); recorded(x);
  let done = false; x = await setup({ model: replies(async () => { if (!done) { done = true; await x.mail('unsubscribe'); } return [{ tool: 'set_stage', args: { stage: 'closed', reason: 'They said no.' } }]; }) });
  await x.mail('Not for us.'); await x.idle(); recorded(x);
});

test('an opt-out while the model or the checker works stops every kind of message', async () => {
  for (const at of ['model', 'check']) {
    let x, on = false; const stop = async () => { if (on) { on = false; await x.mail('Please unsubscribe me.'); } };
    x = await setup({ model: async r => { if (at === 'model') await stop(); return [say(r.task.kind === 'first-message' ? 'Hello Ana, what slows you down?' : 'Every change is tested.')]; }, check: async () => { if (at === 'check') await stop(); return CLEAN; } });
    assert.equal(x.sent('ana').length, 1); on = true; await x.mail('How do you test?'); await x.idle(); assert.equal(x.sent('ana').length, 1, at); recorded(x);
    // News of an order for them, and a planned follow-up, stay inside too.
    await x.deliver('order.status_changed', { order_id: 'o', person_id: 'ana', status: 'live' }, 3); x.s.op.addTask({ id: 'plan:ana:followup:followup-1', agent: 'account', kind: 'followup', prospect: 'ana', input: { product: 'market-offer' } }); await x.deliver('tick', {}, 4); await x.idle();
    assert.equal(x.sent('ana').length, 1, `${at}, later`);
  }
});

test('a first note, a follow-up, a second try and the fallback note are held when the opt-out comes in the middle', async () => {
  let x, on = true; const stop = async () => { if (on) { on = false; await x.mail('Please unsubscribe me.'); } };
  x = await setup({ early: true, model: async r => { if (r.task.kind === 'first-message') { await until(() => x); await stop(); } return [say('Hello Ana.')]; } }); await until(() => !on); await x.idle(); assert.deepEqual(x.sent('ana'), []); recorded(x);
  on = true; x = await setup({ model: async r => { if (r.task.kind === 'followup') await stop(); return [say(r.task.kind === 'followup' ? 'Still of interest?' : 'Hello Ana.')]; }, lead: r => (/DUE followup: prospect "ana"/.test(r.context) ? [{ tool: 'assign_task', args: { kind: 'followup', prospect: 'ana' } }] : []) });
  await x.deliver('tick', {}, 9); await until(() => !on, 'the follow-up'); await x.idle(); assert.deepEqual(x.sent('ana'), ['Hello Ana.']); recorded(x);
  // Every version is refused, and the opt-out comes with the last of them.
  on = true; x = await setup({ model: replies(async r => { if (r.history.length) await stop(); return [say('The pilot is $1.')]; }) });
  await x.mail('What does it cost?'); await x.idle(); assert.deepEqual(x.sent('ana'), []); recorded(x);
});

test('an order is neither placed nor put to the owner for someone who opted out while it was checked', async () => {
  for (const approval of ['', 'every pilot needs my approval']) {
    let x, on = true; x = await setup({ model: replies(() => [ORDER(), say('It is on its way.')]), check: async r => { if (r.agent !== 'order-checker') return CLEAN; if (on) { on = false; await x.mail('unsubscribe'); } return [{ tool: 'order_report', args: { buys: 'Please order the pilot', approval } }]; } });
    await x.mail('Please order the pilot for week-3.'); await x.idle(); assert.deepEqual(x.w.orders, {}); assert.deepEqual(x.w.approvals, {}); assert.deepEqual(x.sent('ana'), []); recorded(x);
  }
  // Approved, but they left before the decision came.
  const y = await setup({ model: replies(() => [ORDER({ approval_reason: 'a rule' }), say('It is with the owner.')]) }); await y.mail('Please order the pilot for week-3.'); await y.idle(); await y.mail('unsubscribe'); y.w.approvals.ap1.status = 'approved'; await y.deliver('tick', {}, 3); await y.idle();
  assert.deepEqual(y.w.orders, {}); assert.equal(y.sent('ana').length, 1); recorded(y);
});

test('what waits behind a question to a person is looked at again when the line is free', async () => {
  let free, left = false, halted = false; const calls = [], line = new Promise(ok => { free = ok; }), m = marketServices({ stopped: () => halted, pauseMs: 1, client: { async call(name, a) { calls.push(name); if (name === 'ask_person') { await line; return { reply: 'x' }; } return name === 'view' ? { personas: [{ id: 'ana', display_name: 'Ana · CTO, Arbor' }] } : name === 'crm_list_leads' ? { leads: [{ lead_id: 'l1', company: 'Arbor', size: 3 }] } : { channels: [{ id: 'ana_email', owner: 'person:ana', kind: 'comms/email', mode: 'direct' }] }; } } });
  const asked = m.market.ask('boss', 'q'); await until(() => calls.includes('ask_person'));
  const mail = m.mail.send({ to: 'ana', text: 'Hi', key: 'k', gate: () => (left ? 'R3 this person asked to be left alone' : null) }), quote = m.market.opt_out({ person: 'ana', reason: 'asked', key: 'o' }); await wait(20); left = true; free();
  await assert.rejects(mail, /left alone/); await quote; assert.equal(await asked, 'x'); assert.deepEqual(calls.filter(c => !/view|list/.test(c)), ['ask_person', 'crm_record_opt_out']);
});

test('nobody else at the account is written to instead, and a colleague who writes in is recorded first and answered', async () => {
  let want = true; const x = await setup({ model: r => [say(r.task.kind === 'first-message' ? `Hello ${r.task.prospect}.` : 'Every change is tested.')], lead: () => (want ? [{ tool: 'assign_task', args: { kind: 'first-message', prospect: 'bo' } }] : []) });
  await x.mail('Take me off your list, please.'); await x.idle(); recorded(x); x.s.op.heartbeat('h1'); await x.deliver('tick', {}, 2); await x.idle(); assert.deepEqual(x.sent('bo'), []); assert.equal(x.w.asked.includes('bo'), false);
  want = false; await x.mail('Bo here. How do you test changes?', 'bo', 3); await x.idle(); assert.deepEqual(x.sent('bo'), ['Every change is tested.']); assert.equal(x.sent('ana').length, 1);
  const at = f => x.w.calls.findIndex(f); assert.ok(at(c => c.name === 'crm_record_inbound_contact' && c.person_id === 'bo') < at(c => c.channel_id === 'bo_email'), 'on record before the answer'); assert.equal(x.calls('crm_record_inbound_contact').length, 1);
});

test('a colleague still gets a call, and their account moves on', async () => {
  const x = await setup({ model: replies(() => [CALL, say('Your call is booked.')]) }); await x.mail('unsubscribe'); await x.mail('Can we have a call?', 'bo', 2); await x.idle();
  assert.deepEqual(x.sent('bo'), ['Your call is booked.']); assert.equal(x.stage(), 'call_booked'); assert.deepEqual(x.sent('ana'), []);
});

test('an account the CRM lists as opted out gets no first note', async () => {
  const x = await setup({ stage: 'opted_out', model: () => [say('Hello.')] }); assert.deepEqual(x.sent(), []); assert.deepEqual(x.w.asked, ['boss']); await x.mail('We are back. How do you test?'); await x.idle(); assert.deepEqual(x.sent('ana'), ['Hello.']);
});

test('an opt-out before the market is read, or while everything is stopped, holds after a restart and is recorded once', async () => {
  let open; const gate = new Promise(ok => { open = ok; }), hello = () => [say('Hello Ana.')];
  let x = await setup({ early: true, model: hello, fault: { ask_person: async (a, when) => { if (when === 'before' && a.persona_id === 'boss') await gate; } } });
  const first = x.mail('unsubscribe'); await wait(20); open(); await first; await until(() => x.calls('crm_record_opt_out').length); await x.idle(); assert.deepEqual(x.sent('ana'), []); recorded(x);
  x = await setup({ model: replies(hello) }); await x.desk.call('stop', { stop_id: 's' }); await x.mail('How do you test?'); await x.mail('unsubscribe'); assert.equal(x.calls('crm_record_opt_out').length, 0);
  x.restart(); await wait(50); assert.equal(x.calls('crm_record_opt_out').length, 0, 'still stopped'); await x.deliver('owner.resume', {}, 2); await x.idle(); assert.deepEqual(x.sent('ana'), []); recorded(x);
  x.restart(); await x.deliver('tick', {}, 3); await x.idle(); recorded(x);
});

test('an outage delays the record of an opt-out and does not lose it or write it twice under another key', async () => {
  let down = 3; const lose = async (a, when) => { if (when === 'after' && down > 0) { down--; throw lost(); } }, x = await setup({ model: replies(() => [say('Hello.')]), fault: { crm_record_opt_out: lose } });
  await x.mail('unsubscribe'); await x.mail('unsubscribe', 'ana', 2); await until(() => down === 0); await x.idle(); await x.deliver('tick', {}, 4); await x.idle();
  assert.equal(new Set(x.calls('crm_record_opt_out').map(c => c.idempotency_key)).size, 1); assert.equal(x.stage(), 'opted_out'); assert.deepEqual(x.sent('ana'), []);
  assert.equal(x.s.store.get("SELECT count(*) n FROM tasks WHERE kind='record' AND state!='done'").n, 0);
});

test('an opt-out is seen in the subject, in a shortened mail, and in an event of its own under any name', async () => {
  for (const [kind, payload] of [['mail.received', { subject: 'Unsubscribe', body: 'Thanks, Ana', from_person: 'ana' }], ['lead.opted_out', { person_id: 'ana' }], ['channel.unsubscribed', { channel_id: 'ana_email' }], ['mail.received', { body: 'Please remove me from your list.', from: 'Ana Reis', lead_id: 'l1' }]]) {
    const x = await setup({ model: () => [say('Hello.')] }); await x.deliver(kind, payload); await x.idle(); assert.equal(x.sent('ana').length, 1, `${kind} ${JSON.stringify(payload)}`); recorded(x);
  }
  // A colleague's mail that also names the account is the colleague's.
  const y = await setup({ model: replies(() => [say('Hello.')]) }); await y.deliver('mail.received', { body: 'unsubscribe', from: 'Bo Lind', lead_id: 'l1' }); await y.idle(); recorded(y, 'bo'); await y.mail('How do you test?'); await y.idle(); assert.deepEqual(y.sent('ana'), ['Hello.']);
  // The rest of a shortened mail is not waited for when its start says enough.
  let x, on = false; x = await setup({ model: replies(async () => { on = true; const cut = x.deliver('mail.received', { snippet: 'Please unsubscribe me. I have...', from_person: 'ana' }); await wait(20); cut.catch(() => {}); return [say('Every change is tested.')]; }), fault: { world_channel_inbox: async () => { if (on) await wait(300); } } });
  await x.mail('How do you test?'); await x.idle(); assert.deepEqual(x.sent('ana'), []); recorded(x);
});
