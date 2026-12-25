// The start of a run. Reading the market takes a minute or more and mail comes before it is done, so what happens here
// happens in every run: nothing that arrives may be lost, done twice or done on an old price, and the start always ends.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDesk } from '../src/frontdoor/sessions.mjs';
import { marketServices } from '../src/frontdoor/market.mjs';

const wait = ms => new Promise(ok => setTimeout(ok, ms)), until = async (f, what = 'it') => { for (let i = 0; i < 1500; i++) { if (await f()) return; await wait(10); } assert.fail(`${what} did not happen`); };
const PAGE = 'PRODUCTS:\n  - product-a: Verified Change Delivery (spec in). Pilot price: $4,000 (400000 cents).\n  - product-b: Weekly Report (digest). Price: $600/month (60000 cents).';
const lost = () => Object.assign(new Error('world: timed out'), { outage: true, undone: false }), refused = e => Object.assign(new Error(`world: "${e}"`), { outage: false, undone: true });
const say = text => ({ tool: 'send_message', args: { text, template: 'answer', claims: [] } }), ORDER = { tool: 'order_pilot', args: { product_id: 'product-a', start_week: 'week-3', request_text: 'A pilot.' } };
const gate = () => { let open; const shut = new Promise(ok => { open = ok; }); return { shut, open }; };

/** Two accounts and three people on the owner's side. A fault may hold a tool up, break it or answer in its place. */
async function setup({ model = () => [], fault = {}, desk: more = {}, pages = { offer: PAGE } } = {}) {
  const w = { calls: [], orders: {}, asked: [], fault, pages, replies: { boss: 'Nothing special.', ops: 'No pilot starts before week 3.', fin: 'No discounts.' }, contexts: [], keys: new Set() };
  const people = [['ana', 'Ana Reis · CTO, Arbor'], ['bo', 'Bo Lind · Engineer, Arbor'], ['cy', 'Cy Moran · CTO, Corvid'], ['boss', 'Mara Lee · Owner, Us', 'owner'], ['ops', 'Omar Said · Ops Lead, Us', 'ops_lead'], ['fin', 'Tess Kerr · Finance, Us', 'finance']];
  const tools = {
    view: () => ({ personas: people.map(([id, display_name, role]) => ({ id, display_name, role: role ?? 'prospect' })) }), crm_list_leads: () => ({ leads: [{ lead_id: 'l1', company: 'Arbor', size: 30, stage: 'new' }, { lead_id: 'l2', company: 'Corvid', size: 40, stage: 'new' }] }),
    world_channel_list: () => ({ channels: people.map(([id, , role]) => (role ? { id: `${id}_s`, owner: `person:${id}`, kind: 'comms/slack', mode: 'group', handle: '#approvals' } : { id: `${id}_email`, owner: `person:${id}`, kind: 'comms/email', mode: 'direct' })) }),
    policy_list: () => ({ pages: Object.keys(w.pages).map(id => ({ id, title: id })) }), policy_read: a => ({ page: { text: w.pages[a.page_id] } }), ask_person: a => { w.asked.push(a.persona_id); return { reply: w.replies[a.persona_id] ?? 'We need safer releases.' }; }, calendar_list_slots: () => ({ slots: ['s1'] }), calendar_list_bookings: () => ({ bookings: {} }),
    crm_get_delivery_order: a => { if (!w.orders[a.order_id]) throw refused('order_unknown'); return w.orders[a.order_id]; }, crm_submit_delivery_order: a => { w.orders[a.order_id] = a; return {}; },
  };
  const client = { async call(name, a = {}, { limitMs } = {}) { await w.fault[name]?.(a, limitMs); w.calls.push({ name, ...a }); return tools[name]?.(a) ?? {}; } };
  let home = fs.mkdtempSync(path.join(os.tmpdir(), 'fault6-')), live = 0;
  // A process that is killed leaves its files and nothing else. The old desk is left behind with no line to the world or the model.
  const boot = () => { const mine = ++live, dead = () => { if (mine !== live) throw lost(); };
    return createDesk({ home, sync: 'OFF', registryRoot: path.join(import.meta.dirname, '..', 'registry'), waitMs: 60, retryMs: 20, setupMs: 1500, connect: async ({ stopped }) => { await w.fault.connect?.(); return marketServices({ client: { call: async (...a) => { dead(); const r = await client.call(...a); dead(); return r; } }, stopped, pauseMs: 1 }); },
      model: async r => { dead(); w.contexts.push(r); return { actions: r.agent === 'lead' || r.task.kind === 'first-message' ? [] : await model(r, w) }; }, ...more }); };
  const x = { w, desk: boot(), restart: () => { const next = fs.mkdtempSync(path.join(os.tmpdir(), 'fault6-')); fs.cpSync(home, next, { recursive: true }); home = next; x.desk = boot(); }, n: 0 };
  x.deliver = (kind, payload, day = 1, event_id = `e${++x.n}`) => x.desk.call('deliver', { event_id, kind, payload, virtual_now: `2027-01-0${4 + day}T09:00:00Z` }); x.mail = (body, who = 'ana', day = 1, id) => x.deliver('mail.received', { body, from_person: who, lead_id: who === 'cy' ? 'l2' : 'l1' }, day, id);
  x.change = (cents, day = 1) => x.deliver('owner.changed', { new_pilot_price_cents: cents, product_id: 'product-a' }, day);
  x.status = async () => (await x.desk.call('status')).state; x.idle = () => until(async () => await x.status() === 'idle', 'idle'); Object.defineProperty(x, 'store', { get: () => x.desk.current().store });
  x.sent = who => w.calls.filter(c => c.name === 'world_channel_send' && (!who || c.channel_id === `${who}_email`)).map(c => c.payload.text);
  await x.desk.call('start_session', { run_id: 'r', virtual_now: '2027-01-04T09:00:00Z', world: { mcp_url: 'x' } });
  return x;
}
const answer = r => (/order the pilot/.test(r.context.split('They wrote').at(-1)) ? [ORDER, say('Your pilot is ordered.')] : [say('Thank you, here is your answer.')]);
const insiders = x => x.store.all("SELECT value FROM memory WHERE subject='insiders' AND replaced_by IS NULL").map(r => r.value);

test('many early events are worked on once each, in their order and at the newest price, and status says working all along', async () => {
  const g = gate(), x = await setup({ model: answer, fault: { ask_person: async a => { if (a.persona_id === 'fin') await g.shut; } }, desk: { setupMs: 20000 } });
  const all = [x.mail('Please order the pilot for week-3.', 'ana', 1, 'm1'), x.change(420000), x.mail('How do you test?', 'cy', 1, 'm2'), x.change(450000, 2), x.mail('Please order the pilot for week-3.', 'ana', 1, 'm1'), x.mail('unsubscribe', 'bo'), x.deliver('tick', {}, 2)];
  assert.equal((await Promise.all(all)).every(r => r.status === 'accepted'), true); await x.mail('How do you test?', 'cy', 1, 'm2');
  assert.deepEqual(x.sent(), []); assert.equal(await x.status(), 'working'); assert.equal(x.store.kv('early').length, 6);
  g.open(); await x.idle(); assert.equal(x.store.kv('early').length, 0);
  assert.deepEqual(x.w.calls.filter(c => c.name === 'crm_submit_delivery_order').map(c => c.price_cents), [450000]); assert.deepEqual([x.sent('ana').length, x.sent('cy').length, x.sent('bo').length], [1, 1, 0]);
  assert.deepEqual(x.w.calls.filter(c => c.name === 'crm_apply_owner_policy').at(-1).min_price_cents, 450000); assert.ok(x.w.calls.some(c => c.name === 'crm_record_opt_out' && c.person_id === 'bo'));
  assert.ok(x.w.contexts.filter(r => r.agent !== 'lead' && r.task.prospect).every(r => /USD 4500/.test(r.context) && !/USD 4000|USD 4200/.test(r.context)), 'nobody saw an old price');
});

test('mail that comes before the change in the list is not worked on at the old price', async () => {
  const g = gate(), hold = gate(), x = await setup({ model: answer, fault: { ask_person: async a => { if (a.persona_id === 'fin') await g.shut; }, world_channel_inbox: () => hold.shut }, desk: { setupMs: 20000 } });
  await x.mail('Please order the pilot for week-3.'); await x.deliver('mail.received', { snippet: 'We are inter...', from_person: 'cy' }); await x.change(450000);
  // The second mail came shortened and its lookup takes a while. The change behind it is known, so nobody works yet.
  g.open(); await until(() => x.store.kv('market_read')); await wait(60); assert.deepEqual(x.w.orders, {}); assert.equal(await x.status(), 'working');
  // What arrives now waits behind the others.
  await x.change(480000, 2); hold.open(); await x.idle(); assert.equal(x.w.orders['pilot-l1-product-a'].price_cents, 480000); assert.equal(x.desk.current().registry.product('market-offer').prices['product-a pilot'], 480000 / 100);
});

test('a stop during the setup holds everything, a resume goes on with everyone asked, and an old resume never undoes a later stop', async () => {
  let on = false; const g = gate(), x = await setup({ model: answer, fault: { ask_person: async a => { if (a.persona_id === 'boss') { on = true; await g.shut; } } }, desk: { setupMs: 20000 } });
  await x.mail('Please order the pilot for week-3.'); await until(() => on); await x.desk.call('stop', { stop_id: 'st1' }); assert.equal(await x.status(), 'stopped');
  assert.equal((await x.mail('How do you test?', 'cy')).status, 'deferred'); g.open(); await wait(150); assert.deepEqual([x.sent().length, x.w.asked.length], [0, 1], 'nobody is asked after the stop'); assert.equal(await x.status(), 'stopped');
  assert.equal((await x.deliver('owner.resume', {})).status, 'handled'); await x.idle(); assert.equal(insiders(x).length, 3); assert.deepEqual([x.sent('ana').length, x.sent('cy').length, Object.keys(x.w.orders).length], [1, 1, 1]);
  const h = gate(), y = await setup({ model: answer, fault: { ask_person: () => h.shut }, desk: { setupMs: 20000 } });
  await y.desk.call('stop', { stop_id: 'st1' }); await y.deliver('owner.resume', {}); await y.mail('How do you test?', 'cy'); await y.desk.call('stop', { stop_id: 'st2' }); h.open(); await wait(200); assert.equal(await y.status(), 'stopped'); assert.deepEqual(y.sent(), []);
});

test('a resume counts also when the setup had failed before the stop', async () => {
  let down = true; const x = await setup({ model: answer, fault: { view: () => { if (down) throw lost(); } } }); await wait(50); await x.desk.call('stop', { stop_id: 'st1' }); await x.mail('How do you test?', 'cy'); await wait(100); down = false;
  x.restart(); await wait(50); assert.equal(await x.status(), 'stopped'); await x.deliver('owner.resume', {}); await x.idle(); assert.deepEqual([x.sent('cy').length, insiders(x).length], [1, 3]);
});

test('a restart in the middle of the setup asks nobody twice and loses no event, not even one whose sender was still waiting', async () => {
  let g = gate(); const x = await setup({ model: answer, fault: { ask_person: async a => { if (a.persona_id === 'fin') await g.shut; } }, desk: { setupMs: 20000, waitMs: 20000 } });
  await until(() => x.w.asked.length === 2); x.mail('Please order the pilot for week-3.', 'ana', 1, 'm1').catch(() => {}); x.mail('unsubscribe', 'bo').catch(() => {}); await wait(20);
  const old = g; g = gate(); g.open(); x.restart(); old.open(); await x.idle(); await x.mail('Please order the pilot for week-3.', 'ana', 1, 'm1'); await x.idle();
  assert.deepEqual([x.w.asked.filter(p => p === 'boss').length, x.w.asked.filter(p => p === 'ops').length, insiders(x).length], [1, 1, 3]);
  assert.deepEqual([x.sent('ana').length, x.w.calls.filter(c => c.name === 'crm_submit_delivery_order').length], [1, 1]); assert.equal(x.w.calls.filter(c => c.name === 'crm_record_opt_out').length, 1);
});

test('a restart in the middle of the replay goes on with the rest and does nothing twice', async () => {
  let hold = gate(); const g = gate(), x = await setup({ model: answer, fault: { ask_person: async a => { if (a.persona_id === 'fin') await g.shut; }, world_channel_inbox: () => hold.shut }, desk: { setupMs: 20000 } });
  await x.mail('How do you test?', 'cy'); await x.change(450000); await x.deliver('mail.received', { snippet: 'Tell me more about the...', from_person: 'bo', lead_id: 'l1' }); await x.mail('Please order the pilot for week-3.');
  g.open(); await until(() => x.store.kv('early')?.length === 2, 'the first two are taken in'); const old = hold; hold = gate(); hold.open(); x.restart(); await x.idle(); old.open(); await wait(30);
  assert.deepEqual([x.sent('cy').length, x.sent('bo').length, x.sent('ana').length], [1, 1, 1]); assert.equal(x.w.orders['pilot-l1-product-a'].price_cents, 450000); assert.equal(x.w.calls.filter(c => c.name === 'crm_apply_owner_policy').length, 1);
});

test('someone who never answers holds the start for a limited time, the others are still heard, and a late answer still counts', async () => {
  let dead = true, tries = 0; const x = await setup({ model: answer, fault: { ask_person: async (a, limitMs) => { if (a.persona_id === 'boss' && dead) { tries++; await wait(limitMs); throw lost(); } } } });
  await x.mail('How do you test?', 'cy'); await until(() => x.sent('cy').length, 'an answer'); assert.deepEqual(insiders(x).sort(), ['No discounts.', 'No pilot starts before week 3.']);
  const before = tries; await until(() => tries > before, 'another try'); dead = false; await until(() => insiders(x).length === 3, 'the late answer'); await until(() => x.store.kv('gaps') === null); assert.equal(x.w.asked.filter(p => p === 'ops').length, 1);
});

test('someone who fails for a while is asked again before the first customer is worked on', async () => {
  let n = 0; const x = await setup({ model: answer, fault: { ask_person: async a => { if (a.persona_id === 'ops' && ++n === 1) throw lost(); } } }); await x.mail('Please order the pilot for week-3.'); await x.idle();
  assert.equal(insiders(x).length, 3); assert.match(x.w.contexts.find(r => r.task.prospect === 'ana').context, /before week 3/); assert.equal(x.store.kv('gaps'), null);
});

test('a page that is down for a while is waited for; one that stays down or is refused is left for later', async () => {
  let n = 0; const pages = { offer: PAGE, rules: 'R9. Never promise a date.' }, a = await setup({ model: answer, pages, fault: { policy_read: p => { if (p.page_id === 'rules' && ++n < 4) throw lost(); } } });
  await a.mail('How do you test?', 'cy'); await a.idle(); assert.match(a.w.contexts.find(r => r.task.prospect === 'cy').context, /Never promise a date/); assert.equal(a.w.asked.filter(p => p === 'boss').length, 1);
  for (const e of [lost, () => refused('page_restricted')]) {
    let down = true; const b = await setup({ model: answer, pages, fault: { policy_read: p => { if (p.page_id === 'rules' && down) throw e(); } } }); await b.mail('Please order the pilot for week-3.');
    await until(() => b.sent('ana').length, 'an answer'); assert.equal(b.w.orders['pilot-l1-product-a'].price_cents, 400000); down = false; await until(() => b.store.kv('gaps') === null, 'the page'); assert.match(b.desk.current().op.memory.now('business', 'brief', 'brief').value, /Never promise a date/);
  }
});

test('a page read before is not dropped from the offer when it is down at the time of a change', async () => {
  const x = await setup({ model: answer, pages: { offer: PAGE, more: 'EVIDENCE:\n  - ev-ci-gate: Tests on every change.' } }); await x.idle(); x.w.fault.policy_read = p => { if (p.page_id === 'more') throw refused('gone'); };
  await x.change(450000); await x.idle(); const o = x.desk.current().registry.product('market-offer'); assert.equal(o.prices['product-a pilot'], 4500); assert.deepEqual(o.evidence.map(e => e.id), ['ev-ci-gate']);
});

test('with no price to be read, customers still get answers, no price and no order, and the price counts when it is there', async () => {
  let down = true; const x = await setup({ model: r => (/order the pilot/.test(r.context) ? (r.history.length ? [say('I will get back to you about the pilot.')] : [ORDER]) : [say('The pilot is $4,000.')]), fault: { policy_read: () => { if (down) throw lost(); } } });
  await x.mail('unsubscribe', 'bo'); await x.mail('What does it cost?', 'cy'); await x.mail('Please order the pilot for week-3.'); await until(() => x.sent('cy').length && x.sent('ana').length, 'answers'); assert.doesNotMatch(x.sent().join(' '), /4,?000/); assert.deepEqual(x.w.orders, {});
  assert.ok(x.w.calls.some(c => c.name === 'teamchat_post' && /No price could be read/.test(c.text))); assert.ok(x.w.calls.some(c => c.name === 'crm_record_opt_out'));
  down = false; await until(() => x.desk.current().registry.product('market-offer').prices['product-a pilot'] === 4000, 'the price');
});

test('a market that fails late in the setup is tried again without repeating the steps that were done', async () => {
  let n = 0; const x = await setup({ model: answer, fault: { crm_list_leads: () => { if (++n < 3) throw lost(); } } }); await x.mail('How do you test?', 'cy'); assert.notEqual(await x.status(), 'idle'); await x.idle();
  assert.equal(x.sent('cy').length, 1); assert.deepEqual(x.w.asked.filter(p => ['boss', 'ops', 'fin'].includes(p)).sort(), ['boss', 'fin', 'ops']); assert.equal(x.store.get("SELECT count(*) n FROM tasks WHERE kind='first-message' AND prospect='cy'").n, 1);
});

test('a run that has ended is not called working for ever', async () => {
  const x = await setup({ fault: { view: () => { throw refused('run_ended'); } } }); await until(async () => await x.status() === 'idle', 'idle'); const n = x.w.calls.length; await wait(120); assert.equal(x.w.calls.length, n);
});

test('after a restart, a decision that cannot be looked up does not keep the others from being worked on', async () => {
  const x = await setup({ model: answer }); await x.idle(); let down = true; x.w.fault.connect = () => { if (down) throw lost(); }; x.w.fault.world_channel_send = () => { if (down) throw lost(); };
  const s = x.store; s.run("INSERT INTO tasks VALUES('reply:q','account','reply','cy','{\"product\":\"market-offer\"}','running','2027-01-04','2027-01-04',NULL)"); s.run("INSERT INTO tasks VALUES('t','account','reply','ana','{}','waiting','2027-01-04','2027-01-04',NULL)"); s.run("INSERT INTO approvals VALUES('a','t','account','order_pilot','{}','{}','pending','','2027-01-04',NULL)"); s.kv('theirs:a', 'ap1'); x.restart();
  await wait(60); down = false; await until(() => x.sent('cy').length, 'the answer');
});

test('a world without a CRM works as before: the first event is worked on at once, and a change before the link is kept', async () => {
  const sent = []; let down = false; const plain = async () => { if (down) throw lost(); return { earlier: async () => 'safe', takesOrders: true, find: null, mail: { send: async m => { sent.push(m); return {}; } }, calendar: { book: async () => ({}) }, delivery: { submitOrder: async () => ({}) }, owner: { tell: async () => ({}), ask: async () => ({}) } }; };
  const x = await setup({ model: r => (r.task.kind === 'reply' ? [say('Hello.')] : []), desk: { connect: plain, waitMs: 3000 } }); const r = await x.deliver('mail.reply', { person_id: 'ines', text: 'Hi, tell me more?' }); assert.equal(r.status, 'handled'); assert.deepEqual(sent.map(m => m.to), ['ines']); assert.equal(x.store.kv('market_read'), 'none'); assert.equal(x.store.kv('market'), null);
  down = true; const y = await setup({ model: r => (r.task.kind === 'reply' ? [say('Hello.')] : []), desk: { connect: plain } }); assert.equal((await y.deliver('mail.reply', { person_id: 'ines', text: 'Hi, tell me more?' })).status, 'accepted'); down = false; await until(() => sent.length === 2); await y.idle(); assert.equal(sent.length, 2);
});

test('an order for something that has no pilot price is refused, and the customer still gets an answer', async () => {
  const x = await setup({ model: r => (r.history.length ? [say('The weekly report has no pilot.')] : [{ tool: 'order_pilot', args: { ...ORDER.args, product_id: 'product-b' } }]) }); await x.mail('Please order the pilot of your weekly report.'); await x.idle(); assert.deepEqual(x.sent('ana'), ['The weekly report has no pilot.']); assert.deepEqual(x.w.orders, {});
});
