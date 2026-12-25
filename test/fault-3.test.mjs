// The owner's change, in the many shapes a market may send it: the right price in force at once, nothing invented, and an
// unclear one held until the owner's side has said it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDesk, translate } from '../src/frontdoor/sessions.mjs';
import { freeSize, marketServices, readMarketChange, readOffer } from '../src/frontdoor/market.mjs';

const LIVE = { 'product-a pilot': 4000, 'product-a full_quarterly_plan': 18000, 'product-b price': 600, 'product-b pilot_add_on': 400 };
const NAMES = 'product-a: Verified Change Delivery (spec in -> release out); product-b: Weekly Change Intelligence Report (digest)', A = 'product-a pilot', PLAN = 'product-a full_quarterly_plan', B = 'product-b price', ADD = 'product-b pilot_add_on';
const NOW = '2027-01-12T09:00:00.000Z', BEGAN = '2027-01-04T09:00:00.000Z'; // a Tuesday, day 8
const read = (p, more = {}) => { const { text, ...r } = readMarketChange(typeof p === 'string' ? { new_rule: p } : p, LIVE, { names: NAMES, accounts: ['Arbor Labs', 'Farrow Pay'], now: NOW, began: BEGAN, ...more }); return Object.fromEntries(Object.entries(r).filter(([, v]) => v != null && v !== false && !(typeof v === 'object' && !Object.keys(v).length))); };
const table = rows => { const bad = []; for (const [p, want] of rows) { const got = read(p); try { assert.deepEqual(got, want); } catch { bad.push(`${JSON.stringify(p)}\n    got  ${JSON.stringify(got)}\n    want ${JSON.stringify(want)}`); } } assert.equal(bad.length, 0, `\n${bad.join('\n')}`); };
const is = (k, v) => ({ prices: { [k]: v } }), to = v => is(A, v), UNCLEAR = { unclear: true }, NONE = {}, SPECIAL = { special: true };

test('prices by fields, in every shape', () => table([
  [{ effective_day: 4, new_pilot_price_cents: 450000, new_rule: 'Effective now: Product A pilot price is $4,500 (450000 cents).', product_id: 'product-a' }, to(4500)],
  [{ new_pilot_price_cents: 350000, product_id: 'product-a' }, to(3500)], [{ new_pilot_price_cents: 450000 }, to(4500)], [{ new_price_cents: 450000, product_id: 'product-a' }, to(4500)], [{ new_price_cents: 450000 }, to(4500)],
  [{ new_pilot_price: 4500 }, to(4500)], [{ new_pilot_price_usd: 4500, product_id: 'product_a' }, to(4500)], [{ pilot_price: '$4,500' }, to(4500)], [{ newPilotPriceCents: 450000, productId: 'product-a' }, to(4500)], [{ new_pilot_price: 450000 }, to(4500)],
  [{ new_price_cents: 70000, product_id: 'product-b' }, is(B, 700)], [{ new_pilot_price_cents: 50000, product_id: 'product-b' }, is(ADD, 500)], [{ new_full_quarterly_plan_price_cents: 2000000, product_id: 'product-a' }, is(PLAN, 20000)], [{ quarterly_plan_price_cents: 2000000 }, is(PLAN, 20000)],
  [{ new_price_cents: 2000000, product_id: 'product-a' }, is(PLAN, 20000)], [{ new_price_cents: 900000, product_id: 'product-a' }, UNCLEAR],
  [{ change: { product_id: 'product-a', item: 'pilot', old_price_cents: 400000, new_price_cents: 450000 } }, to(4500)], [{ changes: [{ product_id: 'product-a', new_pilot_price_cents: 450000 }, { product_id: 'product-b', new_price_cents: 70000 }] }, { prices: { [A]: 4500, [B]: 700 } }],
  [{ change: { field: 'pilot_price_cents', from: 400000, to: 450000 }, product_id: 'product-a' }, to(4500)], [{ field: 'pilot_price', old_value: 4000, new_value: 4500 }, to(4500)], [{ pilot_price: { old: 4000, new: 4500 } }, to(4500)], [{ pilot_price_cents: { from: 400000, to: 450000 } }, to(4500)],
  [{ prices: { 'product-a': { pilot: 4500, full_quarterly_plan: 19000 }, 'product-b': { price: 650 } } }, { prices: { [A]: 4500, [PLAN]: 19000, [B]: 650 } }], [{ update: { pricing: { pilot_cents: 450000 } } }, to(4500)],
  [{ new_pilot_price_cents: 450000, new_quarterly_plan_price_cents: 1950000, product_id: 'product-a' }, { prices: { [A]: 4500, [PLAN]: 19500 } }],
  [{ new_min_price_cents: 450000 }, { prices: { [A]: 4500 }, min: 4500 }], [{ min_price_cents: 350000 }, { min: 3500 }], [{ min_price_cents: 450000, min_free_company_size: 50 }, { prices: { [A]: 4500 }, min: 4500, size: 50 }], [{ policy: { min_price_cents: 380000, min_free_company_size: 25 } }, { min: 3800, size: 25 }],
  [{ new_pilot_price_cents: 4500, new_rule: 'The pilot price is $4,500.' }, to(4500)], [{ new_pilot_price_cents: 4500 }, UNCLEAR], [{ new_pilot_price_cents: 450000, new_rule: 'The pilot price is $4,800.' }, UNCLEAR], [{ new_pilot_price_cents: 450000, product_id: 'product-z' }, UNCLEAR], [{ new_pilot_price_cents: 0 }, UNCLEAR],
  [{ approval_threshold_price_cents: 500000, new_rule: 'Ask me first above that.' }, NONE], [{ max_discount_cents: 50000 }, NONE], [{ old_pilot_price_cents: 400000, new_rule: 'Ask before you call on Fridays.' }, NONE], [{ approval_company_size: 50 }, NONE], [{ earliest_start_week: 4, freeze_weeks: [2, 3] }, NONE], [{ old_rule: 'The pilot price is $3,000.', new_rule: 'The pilot price is $4,500.' }, to(4500)],
  [{ new_pilot_price_cents: 400000 }, to(4000)], [{}, NONE], [null, NONE], [{ effective_day: 4500 }, NONE], [{ new_setup_fee_cents: 50000 }, UNCLEAR],
]));

test('prices by words', () => table([
  ['From today the Product A pilot goes from $4,000 to $4,500.', to(4500)], ['Product A pilot price goes up to $4,500.', to(4500)], ['We raise the pilot price to $4,500, up from $4,000.', to(4500)], ['The pilot is now $3,500 instead of $4,000.', to(3500)], ['Pilot price: $4,000 -> $4,500', to(4500)], ['The pilot, until now $4,000, is $4,500.', to(4500)],
  ['The pilot price drops to $3,500, effective immediately.', to(3500)], ['Please quote $4,500 for the Product A pilot from now on.', to(4500)], ['$4,500 is the new price of the pilot.', to(4500)], ['New pilot price: $4.5k', to(4500)], ['The Product A pilot price is 4500 dollars.', to(4500)], ['The pilot price is now 4,500.', to(4500)], ['The pilot price is 450000 cents.', to(4500)],
  ['The pilot price is no longer $4,000 but $4,500.', to(4500)], ['Verified Change Delivery pilots cost $4,500 from today.', to(4500)], ['Product B goes to $700 a month.', is(B, 700)], ['The Weekly Change Intelligence Report is $700 per month now.', is(B, 700)], ['The full quarterly plan of Product A is now $20,000.', is(PLAN, 20000)], ['The pilot add-on for Product B becomes $600.', is(ADD, 600)],
  ['The Product A pilot is now $4,500 and the quarterly plan is $20,000.', { prices: { [A]: 4500, [PLAN]: 20000 } }], ['Prices from today: $4,500 for the Product A pilot and $700 for Product B.', { prices: { [A]: 4500, [B]: 700 } }], ['Product A pilot is $4,500; Product B is $700/month.', { prices: { [A]: 4500, [B]: 700 } }], ['Product A changes today. The pilot price is $4,500.', to(4500)],
  ['The pilot price goes up by $500.', { ...to(4500), relative: true }], ['The pilot price goes up by $500 to $4,500.', to(4500)], ['All prices go up by 10%.', { prices: { [A]: 4400, [PLAN]: 19800, [B]: 660, [ADD]: 440 }, relative: true }], ['The pilot price stays at $4,000.', to(4000)], ['No discounts: the pilot price is $4,500.', to(4500)], ['The pilot price is $4,500 and needs no approval.', to(4500)], ['The pilot price is $4,500. Anything under $4,500 needs my approval.', to(4500)],
  ['The minimum pilot price is now $4,500.', { ...to(4500), min: 4500 }], ['Never sell a pilot below $4,500.', { ...to(4500), min: 4500 }], ['The price floor for pilots is $3,600.', { min: 3600 }], ['From today the Product A pilot is $5,000, and free pilots are only for 50 people or more.', { ...to(5000), size: 50 }],
]));

test('rules with amounts, sizes and weeks change no price', () => table([
  ...['Product A pilot orders over $5,000 need approval.', 'Pilots of $5,000 or more need my sign-off.', 'Pilot orders at $5,000 need my approval.', 'Any order above $4,500 comes to me first.', 'Discounts above $500 are not allowed.', 'You may give up to $400 off the pilot for a first order.', 'Discounts are capped at 10%.', 'A price cut over 10% needs my approval.', 'Never sell a pilot under $5,000 without my approval.', 'Companies with 50 people or more need my approval.', 'Free pilots need my approval for companies over 50 people.', 'No pilot may start in week 5.', 'Release freeze from day 10 to day 14: no pilot starts before week 4.', 'Do not contact Farrow Pay until I say so.',
    'Our advertising budget is $5,000 a month.', 'Do not write to anyone more than twice a week.', 'Feel free to call companies with 50 people.', 'All pilots need two weeks of lead time.', 'The pilot price has not changed.', 'We raised $3,000,000 last week.', 'Pilots may start in January 2027.', 'Prices may only be quoted by email.'].map(t => [t, NONE]),
  ['For companies over 100 people the pilot price is $6,000.', SPECIAL], ['For Farrow Pay the pilot is $3,500.', SPECIAL], ['If they pay up front the pilot price is $3,600.', SPECIAL], ['Payment companies pay $5,000 for the pilot.', SPECIAL],
]));

test('an unclear one is not guessed', () => table(['Think of $5,000 for the pilot.', 'Everything is $900 or $950 now.', 'The pilot is $4,500 or $5,000.', 'Our prices have changed, see the brief.', 'Products A and B both go to $5,000.', 'The discounted pilot price is $3,500.', 'The pilot price changes by $500.', 'The annual plan is $5,000 now.'].map(t => [t, UNCLEAR])));

test('a day that words put later is later; a number in a field or a word such as now is not', () => {
  const from = t => read(t).from ?? null; assert.equal(from({ effective_day: 12, new_pilot_price_cents: 450000 }), null); assert.equal(from({ effective_day: 12, new_rule: 'Effective now: the pilot price is $4,500.' }), null);
  for (const [t, want] of [['From day 12 the pilot price is $4,500.', '2027-01-16'], ['From day 8 the pilot price is $4,500.', null], ['From day 9 the pilot price is $4,500.', null], ['The pilot price is $4,500 starting next Monday.', '2027-01-18'], ['Effective 2027-01-20 the pilot price is $4,500.', '2027-01-20'], ['The pilot price is $4,500 from January 20.', '2027-01-20'], ['From 20 January the pilot price is $4,500.', '2027-01-20'], ['Effective January 10 the pilot price is $4,500.', null], ['The pilot price is $4,500 from tomorrow.', '2027-01-13'], ['From today the pilot price is $4,500.', null]]) { assert.equal(from(t)?.slice(0, 10) ?? null, want, t); assert.deepEqual(read(t).prices, { [A]: 4500 }, t); }
});

test('the size for a free pilot is the smallest one, and only when the rule says free', () => {
  for (const [t, want] of [['Free pilots only for companies with 100 or more people.', 100], ['No free pilots for companies under 20 people.', 20], ['Companies with fewer than 20 people do not get a free pilot.', 20], ['Free pilots start at 50 employees.', 50], ['Free pilots only for teams of 50+ people.', 50], ['Free pilots only for companies up to 10 people.', null], ['No free pilots for companies over 100 people.', null], ['Companies over 50 people need my approval, free pilots included.', null], ['Minimum free company size: 40', 40], ['No free pilots at all.', null]]) assert.equal(freeSize(t), want, t);
});

test('a page that shows the earlier price beside the new one is read right', () => {
  const pilot = t => readOffer([{ text: `PRODUCTS:\n  - product-a: Verified Change Delivery (spec in). ${t} Full quarterly plan: $18,000 (1800000 cents).` }]).prices;
  for (const t of ['Pilot price: $4,500 (was $4,000).', 'Pilot price: $4,000 → $4,500.', 'Pilot price: ~~$4,000~~ $4,500.', 'New pilot price: $4,500 (450000 cents), previously $4,000.', 'Pilot price: from $4,000 to $4,500.']) assert.deepEqual(pilot(t), { [A]: 4500, [PLAN]: 18000 }, t);
});

// From here on the whole desk, with a scripted model and a small world that a test can hold up or break.
const wait = ms => new Promise(ok => setTimeout(ok, ms)), until = async (f, what = 'it') => { for (let i = 0; i < 600; i++) { if (await f()) return; await wait(10); } assert.fail(`${what} did not happen`); };
const PAGE = 'PRODUCTS:\n  - product-a: Verified Change Delivery (spec in). Pilot price: $4,000 (400000 cents).\n  - product-b: Weekly Report (digest). Price: $600/month (60000 cents).';
const no = e => Object.assign(new Error(`world: "${e}"`), { outage: false, undone: true }), lost = () => Object.assign(new Error('world: timed out'), { outage: true, undone: false }), down = () => Object.assign(new Error('world: service_unavailable'), { outage: true, undone: true });
const say = (text, tool = 'send_message', more = {}) => ({ tool, args: { text, template: 'answer', claims: [], ...more } }), ORDER = { tool: 'order_pilot', args: { product_id: 'product-a', start_week: 'week-3', request_text: 'A pilot.' } };
const priceIn = r => Number(/Price product-a pilot: USD (\d+)/.exec(r.context)[1]), usd = n => `$${n.toLocaleString('en-US')}`, quoting = r => (r.task.kind === 'first-message' ? [] : [say(`The pilot is ${usd(priceIn(r))}.`)]);

async function setup({ model = quoting, check = null, fault = {}, answers = {}, early = false } = {}) {
  const w = { calls: [], page: PAGE, orders: {}, min: 400000, asked: [], fault, answers };
  const people = [['ana', 'Ana Reis · CTO, Arbor'], ['boss_finance', 'Tess Kerr · Finance Controller, Us'], ['boss_owner', 'Mara Lee · Owner, Us']], ours = id => id.startsWith('boss');
  const tools = {
    view: () => ({ personas: people.map(([id, display_name]) => ({ id, display_name, role: ours(id) ? 'owner' : 'prospect' })) }), crm_list_leads: () => ({ leads: [{ lead_id: 'l1', company: 'Arbor', size: 30, stage: 'new' }] }),
    world_channel_list: () => ({ channels: people.map(([id]) => (ours(id) ? { id: `${id}_s`, owner: `person:${id}`, kind: 'comms/slack', mode: 'group', handle: '#approvals' } : { id: `${id}_email`, owner: `person:${id}`, kind: 'comms/email', mode: 'direct' })) }),
    policy_list: () => ({ pages: [{ id: 'p', title: 'Brief' }] }), policy_read: () => ({ page: { text: w.page } }), ask_person: a => { w.asked.push(a); return { reply: (/just changed/.test(a.question) && w.answers[a.persona_id]) || 'Nothing special.' }; }, calendar_list_slots: () => ({ slots: ['s1'] }), calendar_list_bookings: () => ({ bookings: {} }),
    crm_get_delivery_order: a => { if (!w.orders[a.order_id]) throw no('order_unknown'); return w.orders[a.order_id]; }, crm_submit_delivery_order: a => { if (a.price_cents < w.min) throw no('price_below_policy'); w.orders[a.order_id] = a; return {}; },
    crm_apply_owner_policy: a => { w.min = a.min_price_cents; w.size = a.min_free_company_size; return {}; }, teamchat_request_approval: () => ({ approval_id: 'ap1' }), teamchat_get_approval: () => ({ approval: { status: 'pending' } }),
  };
  const client = { async call(name, a = {}) { await w.fault[name]?.(a, 'before'); w.calls.push({ name, ...a }); const r = tools[name]?.(a) ?? {}; await w.fault[name]?.(a, 'after'); return r; } }, home = fs.mkdtempSync(path.join(os.tmpdir(), 'fault3-'));
  const open = () => createDesk({ home, sync: 'OFF', registryRoot: path.join(import.meta.dirname, '..', 'registry'), waitMs: 3000, retryMs: 20, connect: async ({ stopped }) => marketServices({ client, stopped, pauseMs: 1 }), check: check && (async r => ({ actions: await check(r, w) })), model: async r => ({ actions: r.agent === 'lead' ? [] : await model(r, w) }) });
  const x = { w, home, desk: open() }; let n = 0; x.deliver = (kind, payload, day = 1, event_id = `e${++n}`) => x.desk.call('deliver', { event_id, kind, payload, virtual_now: `2027-01-${String(4 + day).padStart(2, '0')}T09:00:00Z` }); x.mail = (body, day = 1) => x.deliver('mail.received', { body, from_person: 'ana', lead_id: 'l1' }, day);
  x.change = (p, day = 2) => x.deliver('owner.changed', typeof p === 'string' ? { new_rule: p } : p, day); x.restart = () => { x.desk = open(); };
  await x.desk.call('start_session', { run_id: 'r', virtual_now: '2027-01-04T09:00:00Z', world: { mcp_url: 'x' } });
  x.idle = async () => { await until(async () => (await x.desk.call('status')).state === 'idle', 'idle'); }; x.live = (k = A) => x.desk.session('r').registry.product('market-offer').prices[k]; x.store = () => x.desk.session('r').store;
  x.sent = () => w.calls.filter(c => c.name === 'world_channel_send').map(c => c.payload.text); x.policy = () => w.calls.filter(c => c.name === 'crm_apply_owner_policy').map(c => [c.min_price_cents, c.min_free_company_size]);
  x.said = () => x.desk.session('r').op.memory.list('business', 'insiders').map(e => `${e.key}: ${e.value}`);
  if (!early) { await until(() => x.store().kv('market_read')); await x.idle(); } return x;
}

test('the CRM gets only what changed: a size keeps the price, a price keeps the size, and product B or a rule touches neither', async () => {
  const x = await setup(); await x.change({ product_id: 'product-b', new_price_cents: 70000 }); await x.change('Pilots of $5,000 or more need my approval.'); await x.change('Companies with 50 people or more need my approval.'); await x.idle();
  assert.equal(x.live(B), 700); assert.equal(x.live(), 4000); assert.deepEqual(x.policy(), []);
  await x.change({ min_free_company_size: 50 }); await x.change({ new_pilot_price_cents: 450000 }); await x.change('The price floor for pilots is $3,600.'); await x.idle(); assert.deepEqual(x.policy(), [[400000, 50], [450000, 50], [360000, 50]]); assert.equal(x.live(), 4500);
});

test('two rules on one day are both kept, and the agent sees each with its number', async () => {
  let seen = ''; const x = await setup({ model: r => { seen = r.context; return quoting(r); } }); await x.change('No pilot may start in week 5.'); await x.change('Pilots over $5,000 need my approval.'); await x.mail('What does it cost?', 2); await x.idle();
  assert.match(seen, /CHANGED BY THE OWNER 2027-01-06, change 1, in force now[^\n]*week 5/); assert.match(seen, /change 2, in force now[^\n]*over \$5,000/); assert.deepEqual(x.sent(), ['The pilot is $4,000.']);
});

test('the same change twice, two in a row, and a way back: the last word is in force', async () => {
  const x = await setup(); await x.change('The pilot price goes up by $500.'); await x.change('The pilot price goes up by $500.'); assert.equal(x.live(), 4500, 'one rise');
  await Promise.all([x.change({ new_pilot_price_cents: 480000 }), x.change({ new_pilot_price_cents: 500000 })]); assert.equal(x.live(), 5000); await x.change('The pilot price is $4,000 again.', 3); await x.idle(); assert.equal(x.live(), 4000); assert.equal(x.w.min, 400000);
});

test('a policy that failed and is tried later does not undo a newer one', async () => {
  let first = true; const x = await setup({ fault: { crm_apply_owner_policy: async (a, when) => { if (when === 'before' && first) { first = false; throw down(); } } } });
  await x.change({ new_pilot_price_cents: 450000 }); await x.change({ new_pilot_price_cents: 500000 }); await x.deliver('tick', {}, 3); await until(() => x.policy().length); await wait(80); await x.idle(); assert.equal(x.w.min, 500000); assert.deepEqual(x.policy(), [[500000, 0]]);
});

test('an order at a price that was just cut waits for the CRM to know it, and is placed', async () => {
  let failing = true; const x = await setup({ model: r => (r.task.kind === 'first-message' ? [] : r.history.length ? [say('No order.')] : [ORDER, say('Your pilot is ordered.')]), fault: { crm_apply_owner_policy: async (a, when) => { if (when === 'before' && failing) throw down(); } } });
  await x.change({ new_pilot_price_cents: 350000 }); await x.mail('Please order the pilot for week-3.', 2); assert.deepEqual(x.w.orders, {}); failing = false; await until(() => x.w.orders['pilot-l1-product-a']); await x.idle();
  assert.equal(x.w.orders['pilot-l1-product-a'].price_cents, 350000); assert.deepEqual(x.sent(), ['Your pilot is ordered.']);
});

test('pages that lag do not bring the old price back, and a page with a newer price is not hidden', async () => {
  const x = await setup(); await x.change({ new_pilot_price_cents: 450000 }); await x.change({ new_pilot_price_cents: 500000 }); x.w.page = PAGE.replace('$4,000 (400000 cents)', '$4,500 (450000 cents)'); await x.change('Be polite.', 3); assert.equal(x.live(), 5000, 'the page is one change behind');
  x.w.page = PAGE.replace('$4,000 (400000 cents)', '$5,500 (550000 cents), previously $4,500'); await x.change('Prices have changed, see the brief.', 4); await x.idle(); assert.equal(x.live(), 5500); assert.equal(x.w.min, 550000); assert.equal(x.store().kv('price_unclear'), null);
  x.w.page += '\nUPDATE: from now on the Product A pilot price is $6,000.\nNo pilot starts in week 6.'; await x.change('See the brief.', 5); await x.idle(); assert.ok(x.said().some(t => /ADDED TO THE OWNER'S PAGES.*\n?.*week 6/s.test(t)));
});

test('a price that only a new line of the pages names is found', async () => {
  const x = await setup(); x.w.page += '\nUPDATE: the Product A pilot price is $4,600.'; await x.change('See the updated brief.', 2); await x.idle(); assert.equal(x.live(), 4600); assert.equal(x.w.min, 460000); await x.mail('What does it cost?', 3); await x.idle(); assert.deepEqual(x.sent(), ['The pilot is $4,600.']);
});

test('an unclear price is held, asked for, and the customer who waited gets the answer', async () => {
  let open; const gate = new Promise(ok => { open = ok; }), x = await setup({ answers: { boss_finance: 'I think the pilot is $4,700.', boss_owner: 'The Product A pilot is $4,500 from today.' }, fault: { ask_person: async (a, when) => { if (when === 'before' && /just changed/.test(a.question)) await gate; } } });
  const change = x.change('Think of $4,500 for the pilot.'); await until(() => x.store().kv('price_unclear')); await x.mail('What does the pilot cost?', 2); assert.equal(x.live(), 4000); assert.equal(x.sent().some(t => /\$/.test(t)), false); assert.equal(x.sent().length, 1, 'they get a plain note');
  open(); await change; await x.idle(); assert.equal(x.live(), 4500); assert.equal(x.w.min, 450000); assert.equal(x.sent().at(-1), 'The pilot is $4,500.'); assert.match(x.w.asked.at(-1).question, /cost from now on/);
});

test('a clear price for one product does not settle an unclear one for another', async () => {
  const x = await setup(); await x.change('Think of $4,500 for the Product A pilot.'); await x.change({ product_id: 'product-b', new_price_cents: 70000 }); await x.idle(); assert.equal(x.live(B), 700); assert.ok(x.store().kv('price_unclear')); await x.change('The Product A pilot stays at $4,000.'); assert.equal(x.store().kv('price_unclear'), null); await x.mail('What does it cost?', 3); await x.idle(); assert.equal(x.sent().at(-1), 'The pilot is $4,000.');
});

test('a price announced for a later day waits for that day, then counts without another word', async () => {
  const x = await setup(); await x.change('From day 9 the Product A pilot price is $4,500.', 2); await x.mail('What does it cost?', 3); await x.idle(); assert.equal(x.live(), 4000); assert.deepEqual(x.policy(), []); assert.ok(x.said().some(t => /counts from 2027-01-13 and not before/.test(t)));
  await x.mail('And what does it cost today?', 9); await x.idle(); assert.equal(x.live(), 4500); assert.deepEqual(x.sent(), ['The pilot is $4,000.', 'The pilot is $4,500.']); assert.equal(x.w.min, 450000);
});

test('a message that was being written when a rule changed is written again with the rule', async () => {
  let open, busy = false; const gate = new Promise(ok => { open = ok; });
  const x = await setup({ model: async r => { if (r.task.kind === 'first-message') return []; if (/Never offer calls/.test(r.context)) return [say('Happy to answer here.')]; busy = true; await gate; return [say('Shall we have a call?')]; } });
  const mail = x.mail('Hello, who are you?', 2); await until(() => busy); const change = x.change('Never offer calls.'); await until(() => x.said().some(t => /Never offer calls/.test(t))); open(); await mail; await change; await x.idle(); assert.deepEqual(x.sent(), ['Happy to answer here.']);
});

test('a rule that comes while an order is being checked is read before the order goes out', async () => {
  let open, busy = false; const gate = new Promise(ok => { open = ok; }), EMPTY = { buys: 'Please order the pilot', against: '', rule: '', approval: '' };
  const x = await setup({ model: r => (r.task.kind === 'first-message' ? [] : r.history.length ? [say('Week 3 is closed. Does week 4 work?')] : [ORDER, say('Ordered.')]), check: async r => { if (r.agent !== 'order-checker') return [{ tool: 'report', args: {} }]; if (/No pilot may start in week 3/.test(r.context)) return [{ tool: 'order_report', args: { ...EMPTY, rule: 'No pilot may start in week 3' } }]; busy = true; await gate; return [{ tool: 'order_report', args: EMPTY }]; } });
  const mail = x.mail('Please order the pilot for week-3.', 2); await until(() => busy); const change = x.change('No pilot may start in week 3.'); await until(() => x.said().some(t => /week 3/.test(t))); open(); await mail; await change; await x.idle(); assert.deepEqual(x.w.orders, {}); assert.deepEqual(x.sent(), ['Week 3 is closed. Does week 4 work?']);
});

test('a page that could not be read is read at the next event, also after a restart', async () => {
  const x = await setup(); x.w.fault.policy_list = async () => { throw lost(); }; x.w.page = PAGE.replace('$4,000 (400000 cents)', '$4,500'); await x.change('Our prices have changed, see the brief.'); assert.equal(x.live(), 4000); assert.ok(x.store().kv('price_unclear'));
  x.restart(); x.w.fault.policy_list = null; await x.deliver('tick', {}, 3); await until(() => x.live() === 4500); await x.idle(); assert.equal(x.store().kv('price_unclear'), null); assert.equal(x.w.min, 450000); await x.mail('What does it cost?', 4); await x.idle(); assert.equal(x.sent().at(-1), 'The pilot is $4,500.');
});

test('a change that comes before the market is read reaches the CRM, also when the page already shows it', async () => {
  let open; const gate = new Promise(ok => { open = ok; }), x = await setup({ early: true, fault: { view: async (a, when) => { if (when === 'before') await gate; } } }); x.w.page = PAGE.replace('$4,000 (400000 cents)', '$3,500'); const change = x.change({ new_pilot_price_cents: 350000 }, 1); await wait(30); open(); await change; await until(() => x.w.min === 350000); await x.idle(); assert.equal(x.live(), 3500);
});

test('a price for some customers only leaves the list price alone and tells the agent what to do', async () => {
  const x = await setup(); await x.change('For companies over 100 people the pilot price is $6,000.'); await x.mail('What does it cost?', 3); await x.idle(); assert.deepEqual(x.sent(), ['The pilot is $4,000.']); assert.deepEqual(x.policy(), []); assert.ok(x.said().some(t => /\$6,000.*use hand_over/.test(t)));
});

test('the owner\'s change is known by other names of the event too, and an approval is not one', () => {
  for (const k of ['owner.changed', 'owner_changed', 'owner.updated', 'owner.rule_changed', 'owner.policy_updated', 'price.changed', 'pricing.updated', 'policy.updated', 'rule.added']) assert.equal(translate({ event_id: 'x', kind: k }).type, 'owner.changed', k);
  for (const k of ['approval.decided', 'owner.decision', 'owner.approval_decided']) assert.equal(translate({ event_id: 'x', kind: k }).type, 'decision', k);
});
