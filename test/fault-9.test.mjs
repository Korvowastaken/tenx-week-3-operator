// Finding 9: one colleague could erase what another reached. The first half is the table of every stage against every later
// sign; the second half plays the same situations through the desk against a CRM that keeps what it is told.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDesk } from '../src/frontdoor/sessions.mjs';
import { marketServices } from '../src/frontdoor/market.mjs';
import { account, cannotMeet, person } from '../src/stages.mjs';

// ana decides at this account, bo is a colleague.
const SIGN = { note: ['contacted', 'First note sent.'], reply: ['qualified', 'They answered.'], quote: ['proposal_sent', 'Quoted $4,000.'], call: ['call_booked', 'Call booked at s1.'], order: ['pilot_ordered', 'Pilot ordered.'],
  terms: ['handed_to_owner', 'Asks for a 20% discount.'], need: ['handed_to_owner', 'Requires FedRAMP High.'], no: ['declined', 'No budget.'], stop: ['opted_out', 'Asked not to be contacted.'] };
const play = signs => { const each = {}; signs.split(' ').forEach((s, i) => { const [who, sign] = s.split(':'), [stage, reason] = SIGN[sign]; each[who] = person(each[who], { stage, reason, hard: stage === 'handed_to_owner' && cannotMeet(reason), n: i + 1 }); }); return account(each, 'ana', { ana: 'Ana', bo: 'Bo' }); };
const SHORT = { q: 'qualified', p: 'proposal_sent', c: 'call_booked', o: 'pilot_ordered', h: 'handed_to_owner', d: 'declined', x: 'opted_out' }, LATER = ['reply', 'quote', 'call', 'order', 'terms', 'need', 'no', 'stop'];
const table = (rows, from, by) => { for (const [first, ends] of Object.entries(rows)) ends.split(' ').forEach((e, i) => assert.equal(play(`${from}:${first} ${by}:${LATER[i]}`).stage, SHORT[e], `${from}:${first}, then ${by}:${LATER[i]}`)); };

test('the same person: every stage against every later sign', () => table({
  //      reply quote call order terms need no stop
  reply: 'q p c o h h d x',
  quote: 'p p c o h h d x',
  call:  'c c c o c h d x',
  order: 'o o o o o o o o',
  terms: 'h h c o h h d x',
  need:  'h h c o h h h x',
  no:    'd p c o h h d x',
  stop:  'x x x o x x x x',
}, 'ana', 'ana'));

test('a colleague later: what the one who decides there reached stands', () => table({
  reply: 'q p c o h h q x',
  quote: 'p p c o h h p p',
  call:  'c c c o c c c c',
  order: 'o o o o o o o o',
  terms: 'h h c o h h h h',
  need:  'h h c o h h h h',
  no:    'd d c o h h d x',
  stop:  'x x c o h h x x',
}, 'ana', 'bo'));

test('the one who decides comes later: their no ends a colleague\'s talk, and nothing a colleague reached', () => table({
  reply: 'q p c o h h d x',
  quote: 'p p c o h h d x',
  call:  'c c c o c c c c',
  order: 'o o o o o o o o',
  terms: 'h h c o h h h h',
  need:  'h h c o h h h h',
  no:    'q p c o h h d x',
  stop:  'x p c o h h x x',
}, 'bo', 'ana'));

test('two people: the order in which they wrote does not change where the account ends', () => {
  for (const a of Object.keys(SIGN)) for (const b of Object.keys(SIGN)) assert.equal(play(`ana:${a} bo:${b}`).stage, play(`bo:${b} ana:${a}`).stage, `${a} and ${b}`);
});

test('three steps: what is left when someone takes back their own part', () => {
  for (const [signs, stage] of [['ana:call bo:call ana:stop', 'call_booked'], ['ana:need bo:call bo:no', 'handed_to_owner'], ['bo:stop ana:call ana:no', 'opted_out'], ['ana:no bo:stop', 'opted_out'], ['ana:quote bo:call bo:stop', 'proposal_sent'], ['ana:call bo:order ana:stop', 'pilot_ordered'], ['ana:no ana:reply ana:quote ana:no', 'declined'], ['ana:terms ana:order', 'pilot_ordered']]) assert.equal(play(signs).stage, stage, signs);
});

test('a reason belongs to its stage and keeps what stands beside it', () => {
  assert.match(play('ana:call ana:need').reason, /^Requires FedRAMP High\. Before: Call booked at s1\./); assert.match(play('ana:call ana:terms').reason, /^Call booked at s1\. Then: Asks for a 20% discount\./);
  assert.match(play('ana:terms ana:need').reason, /^Requires FedRAMP/); assert.match(play('ana:need ana:no').reason, /^Requires FedRAMP High\. Then: No budget\./); assert.match(play('ana:call bo:need').reason, /^Call booked at s1\. Bo, handed to the owner: Requires FedRAMP/);
  const twice = play('ana:need ana:need'); assert.equal(twice.reason, 'Requires FedRAMP High.');
});

test('a need we cannot meet is told from a question of price or terms', () => {
  const limits = ['We do NOT hold SOC 2 Type II, FedRAMP High or HIPAA BAA.', 'DO NOT claim COBOL support.'];
  for (const r of ['Needs FedRAMP High before a contract.', 'Requires air-gapped on-prem deployment. Our offer excludes both.', 'They want a phone line, which we do not offer.', 'Wants cobol work at contract price.']) assert.equal(cannotMeet(r, limits), true, r);
  for (const r of ['Asked for a pilot starting week-2 at USD 4,000. The owner turned down the earlier order, and R9 requires approval.', 'Wants 20% off, which we do not offer.', 'Asks for their own contract and payment terms.', 'Would like to talk to the owner.']) assert.equal(cannotMeet(r, limits), false, r);
});

const wait = ms => new Promise(ok => setTimeout(ok, ms)), until = async (f, what = 'it') => { for (let i = 0; i < 400; i++) { if (await f()) return; await wait(10); } assert.fail(`${what} did not happen`); };
const PAGE = 'PRODUCTS:\n  - product-a: Verified Change Delivery (spec in). Pilot price: $4,000 (400000 cents).\nWe do NOT hold FedRAMP High.';
const no = e => Object.assign(new Error(`world: "${e}"`), { outage: false, undone: true });
const say = text => ({ tool: 'send_message', args: { text, template: 'answer', claims: [] } });
/** What each mail makes the agent do. */
const DOES = [[/fedramp/i, () => [{ tool: 'hand_over', args: { reason: 'Requires FedRAMP High, which we do not hold.' } }, say('We do not have that.')]], [/discount/i, () => [{ tool: 'hand_over', args: { reason: 'Asks for a discount.' } }, say('The owner will look at it.')]], [/not for us/i, () => [{ tool: 'set_stage', args: { stage: 'closed', reason: 'They have no budget.' } }, say('Thank you.')]], [/no thanks/i, () => [{ tool: 'set_stage', args: { stage: 'closed' } }, say('Thank you.')]],
  [/cost/i, r => [{ tool: 'send_quote', args: { text: 'The pilot is $4,000.', item: 'product-a pilot', price: 4000, template: 'answer', claims: [] } }]], [/order/i, r => [{ tool: 'order_pilot', args: { product_id: 'product-a', start_week: 'week-3', request_text: 'A pilot.', ...(/approval/.test(r.context.split('They wrote').at(-1)) ? { approval_reason: 'a rule asks for it' } : {}) } }, say('Noted.')]], [/call/i, r => [{ tool: 'book_call', args: { slot: /Open call slots: (\S+?)(?:,|\n)/.exec(r.context)[1] } }, say('Your call is booked.')]]];

async function setup({ fault = {} } = {}) {
  const w = { calls: [], slots: ['s1', 's2', 's3'], orders: {}, approvals: {}, crm: { l1: { stage: 'new' } }, fault }, home = fs.mkdtempSync(path.join(os.tmpdir(), 'fault9-'));
  const people = [['ana', 'Ana Reis · CTO, Arbor'], ['bo', 'Bo Lind · Engineer, Arbor'], ['boss', 'Mara Lee · Owner, Us']];
  const tools = {
    view: () => ({ personas: people.map(([id, display_name]) => ({ id, display_name, role: id === 'boss' ? 'owner' : 'prospect' })) }), crm_list_leads: () => ({ leads: [{ lead_id: 'l1', company: 'Arbor', size: 30, stage: w.crm.l1.stage }] }),
    world_channel_list: () => ({ channels: people.map(([id]) => (id === 'boss' ? { id: 'b', owner: 'person:boss', kind: 'comms/slack', mode: 'group', handle: '#approvals' } : { id: `${id}_email`, owner: `person:${id}`, kind: 'comms/email', mode: 'direct' })) }),
    policy_list: () => ({ pages: [{ id: 'p' }] }), policy_read: () => ({ page: { text: PAGE } }), ask_person: () => ({ reply: 'Nothing special.' }), calendar_list_slots: () => ({ slots: w.slots }), calendar_list_bookings: () => ({ bookings: {} }),
    calendar_book_call: a => { w.slots = w.slots.filter(s => s !== a.slot); return {}; }, crm_upsert_lead: a => { w.crm[a.lead_id] = { stage: a.stage, reason: a.reason }; return {}; },
    crm_get_delivery_order: a => { if (!w.orders[a.order_id]) throw no('order_unknown'); return w.orders[a.order_id]; }, crm_submit_delivery_order: a => { w.orders[a.order_id] = a; return {}; },
    teamchat_request_approval: a => { const approval_id = `ap${Object.keys(w.approvals).length + 1}`; w.approvals[approval_id] = { ...a, status: 'pending' }; return { approval_id }; }, teamchat_get_approval: a => ({ approval: w.approvals[a.approval_id] }),
  };
  const client = { async call(name, a = {}) { await w.fault[name]?.(a, 'before'); w.calls.push({ name, ...a }); const r = tools[name]?.(a) ?? {}; await w.fault[name]?.(a, 'after'); return r; } };
  const open = () => createDesk({ home, sync: 'OFF', registryRoot: path.join(import.meta.dirname, '..', 'registry'), waitMs: 3000, retryMs: 20, connect: async ({ stopped }) => marketServices({ client, stopped, pauseMs: 1 }),
    model: async r => { const have = /already has a call at (\S+)\. Book/.exec(r.history.at(-1)?.why?.join() ?? '')?.[1]; if (have) return { actions: [{ tool: 'book_call', args: { slot: have } }, say('You are in the call.')] }; if (r.agent === 'lead' || r.task.kind === 'first-message' || r.history.length) return { actions: [] }; const last = /<quoted>\n([\s\S]*?)\n<\/quoted>/.exec(r.context.split('They wrote').at(-1))?.[1] ?? ''; return { actions: DOES.find(([re]) => re.test(last))?.[1](r) ?? [say(`Every change is tested. (${r.task.prospect} ${last.length})`)] }; } });
  const x = { w, desk: open() }; let n = 0;
  x.deliver = (kind, payload, day = 1) => x.desk.call('deliver', { event_id: `e${++n}`, kind, payload, virtual_now: `2027-01-0${4 + day}T09:00:00Z` });
  x.idle = async () => { for (let i = 0; i < 3; i++) { await until(async () => (await x.desk.call('status')).state === 'idle', 'idle'); await wait(5); } };
  x.mail = async (body, who = 'ana', day = 1) => { const r = await x.deliver('mail.received', { body, from_person: who, lead_id: 'l1' }, day); await x.idle(); return r; }; x.tick = async (day = 2) => { await x.deliver('tick', {}, day); await x.idle(); };
  x.restart = async () => { await x.idle(); x.desk = open(); await x.idle(); };
  await x.desk.call('start_session', { run_id: 'r', virtual_now: '2027-01-04T09:00:00Z', world: { mcp_url: 'x' } });
  await until(() => x.desk.session('r').store.kv('market_read')); await x.idle(); return x;
}

test('a booked call survives a hand-over about terms, and not one about a need we cannot meet', async () => {
  const x = await setup(); await x.mail('Can we have a call?'); await x.mail('Is there a discount?'); assert.equal(x.w.crm.l1.stage, 'call_booked'); assert.match(x.w.crm.l1.reason, /^Call booked at s1\./); assert.ok(x.w.calls.some(c => c.name === 'teamchat_post' && /discount/.test(c.text)), 'the owner hears of it in words');
  await x.mail('We need FedRAMP High.'); assert.equal(x.w.crm.l1.stage, 'handed_to_owner'); assert.match(x.w.crm.l1.reason, /^Requires FedRAMP/);
  await x.mail('What does it cost?'); await x.mail('Then it is not for us.'); assert.equal(x.w.crm.l1.stage, 'handed_to_owner'); assert.match(x.w.crm.l1.reason, /FedRAMP/); assert.ok(x.w.calls.some(c => c.name === 'teamchat_post' && /said no since.*no budget/.test(c.text)));
});

test('a hand-over for a discount that later becomes an order ends as the order', async () => {
  const x = await setup(); await x.mail('Is there a discount?'); assert.equal(x.w.crm.l1.stage, 'handed_to_owner'); await x.mail('Fine, please order the pilot.'); assert.equal(x.w.crm.l1.stage, 'pilot_ordered'); assert.match(x.w.crm.l1.reason, /^Pilot pilot-l1-product-a ordered at \$4000/);
});

test('two people in one call: one opts out, also after a restart, and the call stands for the other', async () => {
  const x = await setup(); await x.mail('Can we have a call?'); await x.mail('Can I have a call too?', 'bo'); assert.equal(x.w.calls.filter(c => c.name === 'calendar_book_call').length, 1); assert.ok(x.w.calls.some(c => c.name === 'teamchat_post' && /Bo Lind joins the call at s1/.test(c.text)));
  await x.restart(); await x.mail('unsubscribe'); assert.equal(x.w.crm.l1.stage, 'call_booked'); await x.mail('unsubscribe', 'bo'); assert.equal(x.w.crm.l1.stage, 'opted_out');
});

test('a colleague who wants a call after the one who had it opted out gets their own', async () => {
  const x = await setup(); await x.mail('Can we have a call?'); await x.mail('unsubscribe'); assert.equal(x.w.crm.l1.stage, 'opted_out'); await x.mail('Can I have a call?', 'bo');
  assert.deepEqual(x.w.calls.filter(c => c.name === 'calendar_book_call').map(c => c.slot), ['s1', 's2']); assert.equal(x.w.crm.l1.stage, 'call_booked'); assert.match(x.w.crm.l1.reason, /s2/);
});

test('a no taken back: the call that is still in the calendar counts again', async () => {
  const x = await setup(); await x.mail('Can we have a call?'); await x.mail('It is not for us.'); assert.equal(x.w.crm.l1.stage, 'declined'); await x.mail('Sorry, we do want that call.'); assert.equal(x.w.crm.l1.stage, 'call_booked'); assert.equal(x.w.calls.filter(c => c.name === 'calendar_book_call').length, 1);
});

test('an opt-out that comes while a call is being booked or a quote recorded stays the last word', async () => {
  for (const [body, tool] of [['Can we have a call?', 'calendar_book_call'], ['What does it cost?', 'crm_create_quote']]) {
    let x; x = await setup({ fault: { [tool]: async (a, when) => { if (when === 'after') await x.deliver('mail.received', { body: 'unsubscribe', from_person: 'ana', lead_id: 'l1' }); } } });
    await x.mail(body); assert.equal(x.w.crm.l1.stage, 'opted_out', tool);
  }
});

test('a colleague who asks the price after an opt-out does not reopen the account; a call does', async () => {
  const x = await setup(); await x.mail('unsubscribe'); await x.mail('What does it cost?', 'bo'); assert.equal(x.w.crm.l1.stage, 'opted_out'); assert.ok(x.w.calls.some(c => c.name === 'crm_record_inbound_contact' && c.person_id === 'bo'));
  await x.mail('Can we have a call?', 'bo'); assert.equal(x.w.crm.l1.stage, 'call_booked');
});

test('a pilot that waits for the owner is with the owner, and moves on with the decision', async () => {
  for (const status of ['approved', 'rejected']) {
    const x = await setup(); await x.mail('Please order the pilot, with your approval.'); assert.equal(x.w.crm.l1.stage, 'handed_to_owner'); assert.match(x.w.crm.l1.reason, /week-3.*\$4000/);
    Object.assign(x.w.approvals.ap1, { status, note: 'Not this month.' }); await x.tick(); assert.equal(x.w.crm.l1.stage, status === 'approved' ? 'pilot_ordered' : 'handed_to_owner'); assert.equal(x.w.calls.filter(c => c.name === 'crm_upsert_lead' && c.stage === 'handed_to_owner').length, 1, 'written once');
  }
});

test('a no without a reason carries their own words', async () => { const x = await setup(); await x.mail('No thanks, we are fine as we are.'); assert.equal(x.w.crm.l1.stage, 'declined'); assert.match(x.w.crm.l1.reason, /we are fine as we are/); });

test('two records of one account are written one after the other, and the newest is last', async () => {
  let open; const gate = new Promise(ok => { open = ok; }), x = await setup({ fault: { crm_upsert_lead: async (a, when) => { if (when === 'before' && a.stage === 'qualified') await gate; } } });
  const both = [x.deliver('mail.received', { body: 'How do you test?', from_person: 'ana' }), wait(80).then(() => x.deliver('mail.received', { body: 'Can we have a call?', from_person: 'bo' }))]; await wait(300); open(); await Promise.all(both); await x.idle();
  assert.equal(x.w.crm.l1.stage, 'call_booked');
});

test('a stage the CRM refused is tried under another key, and one it refused for good or moved itself is mended at the next tick', async () => {
  let refuse = 3; const x = await setup({ fault: { crm_upsert_lead: async (a, when) => { if (when === 'before' && a.stage === 'call_booked' && refuse > 0) { refuse--; (x.w.keys ??= []).push(a.idempotency_key); throw no('stage_locked'); } } } });
  await x.mail('Can we have a call?'); for (let i = 1; i < 4; i++) await x.deliver('mail.received', { body: 'Thanks!', from_person: 'ana' }, 1 + i), await x.idle();
  assert.equal(refuse, 0); assert.equal(new Set(x.w.keys).size, 3); await x.tick(5); assert.equal(x.w.crm.l1.stage, 'call_booked');
  x.w.crm.l1 = { stage: 'opted_out' }; await x.tick(5); assert.equal(x.w.crm.l1.stage, 'call_booked', 'the market moved the account when a colleague opted out');
  const n = x.w.calls.filter(c => c.name === 'crm_upsert_lead').length; await x.tick(5); assert.equal(x.w.calls.filter(c => c.name === 'crm_upsert_lead').length, n, 'nothing is written when both agree');
});

test('a stage the CRM never takes is not tried for ever, and nothing is mended after a stop', async () => {
  const x = await setup(); await x.mail('Can we have a call?'); for (let i = 0; i < 6; i++) { x.w.crm.l1 = { stage: 'new' }; await x.tick(2); } assert.equal(x.w.crm.l1.stage, 'new'); assert.equal(x.w.calls.filter(c => c.name === 'crm_upsert_lead' && c.stage === 'call_booked').length, 4);
  const y = await setup(); await y.mail('Can we have a call?'); y.w.crm.l1 = { stage: 'new' }; await y.desk.call('stop', { stop_id: 's', reason: 'x' }); const n = y.w.calls.length; await y.deliver('tick', {}, 2); await wait(60); assert.equal(y.w.calls.length, n);
});
