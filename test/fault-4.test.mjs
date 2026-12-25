// Finding 4: a wrong price never reaches a customer, and a right text that names amounts is not refused for it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/store.mjs';
import { openMemory } from '../src/memory.mjs';
import { checkAction } from '../src/policy.mjs';
import { canonical } from '../src/prices.mjs';
import { takesOldPrice } from '../src/oldprice.mjs';
import { createDesk } from '../src/frontdoor/sessions.mjs';
import { marketServices, readOffer } from '../src/frontdoor/market.mjs';

const PAGE = `PRODUCTS:
  - product-a: Verified Change Delivery (spec in -> verified, tested release out). Pilot price: $4,000 (400000 cents). Full quarterly plan: $18,000 (1800000 cents).
  - product-b: Weekly Change Intelligence Report (executive digest of shipped changes). Price: $600/month (60000 cents), pilot add-on $400/month.
EVIDENCE:
  - ev-case: Reference benchmark from a 45-person SaaS team reducing cycle time by 42%.`;
const o = readOffer([{ text: PAGE }]), offer = pilot => ({ id: 'market-offer', version: 1, currency: 'USD', delivers: o.products.map(p => `${p.id}: ${p.about}`).join('; '), prices: { ...o.prices, 'product-a pilot': pilot }, per: o.per, evidence: o.evidence, limits: ['Only what the evidence shows.'] });
/** What the executor says of one text. changed: the pilot went from $4,000 to $4,500 today. */
function look(text, { asked = 'Hello, tell me more.', changed = false, quote = null, before = [], kv = {} } = {}) {
  const store = openStore(':memory:'), memory = openMemory(store), at = '2027-01-05T09:00:00.000Z', put = (dir, t, i) => store.run('INSERT INTO messages VALUES(?,?,?,?,?,NULL,?)', `m${i}`, 'ana', dir, 'reply', t, at);
  store.kv('market', { all: { ana: { id: 'ana', name: 'Ana', lead: 'l1', company: 'Arbor', size: 30 } } }); if (changed) store.kv('was_prices', { 'product-a pilot': [4000] }); for (const [k, v] of Object.entries(kv)) store.kv(k, v);
  [...before, ['in', asked]].forEach(([d, t], i) => put(d, t, i));
  const v = checkAction({ action: { tool: quote ? 'send_quote' : 'send_message', args: { text, template: 'answer', claims: ['ev-case'], ...quote } }, record: { id: 'account', tools: { send_message: 'act', send_quote: 'act' } }, task: { id: 't', prospect: 'ana', kind: 'reply', input: {} }, owner: { approved_templates: ['answer'], limits: { max_discount_pct: 20 } }, product: offer(changed ? 4500 : 4000), memory, store, now: at });
  store.close?.(); return v;
}
const sends = (list, more) => { for (const t of list) { const v = look(t, more); assert.equal(v.tier, 'act', `refused: ${t} (${v.why.join('; ')})`); } }, refuses = (list, more) => { for (const t of list) { const v = look(t, more); assert.equal(v.tier, 'never', `sent: ${t}`); assert.ok(v.why.some(w => /^R4/.test(w)), `${t}: ${v.why}`); } };

test('one amount, however it is written', () => {
  for (const [t, n] of Object.entries({ 'four thousand dollars': '$4000', 'Four thousand five hundred dollars': '$4500', 'forty-five hundred dollars': '$4500', '$4k': '$4000', '4.5k USD': '$4500', 'USD 4.000': '$4000', '4000$': '$4000', '4,000 US dollars': '$4000', '$ 4 000': '$4000', '$4,000.00': '$4000', '400000 cents': '$4000', '400,000 cents': '$4000', 'four grand': '$4000', '4 thousand dollars': '$4000', 'US$4,000': '$4000', '＄4,000': '$4000', '**$4,000**': '$4000', '€3.000': '€3000' })) assert.equal(canonical(t), n, t);
  for (const t of ['a 45-person team', 'week-3', 'slot 10:00', '100 changes', 'ISO 27001', '2027-01-05', 'one of our two products', 'The pilot is planned for 2027.', 'A pilot covers 120 changes.', 'The pilot runs with 250 engineers.']) assert.equal(canonical(t), t);
});

test('a wrong price is refused in every wording', () => {
  refuses(['The Product A pilot is $600.', 'The pilot is $18,000.', 'The pilot costs three thousand dollars.', 'The pilot is 3k.', 'The pilot is $3k.', 'The pilot costs 3000.', 'The pilot is USD 3.000.', 'The pilot is 3000$.', 'The pilot comes to 300000 cents.', 'Pilot price: 3,500', 'The pilot is 18k.', 'We charge 3,500 for the pilot.', 'It is 3,500 per pilot.', 'Your pilot would be 3 500.',
    'The Product A pilot is $600 and Product B is $4,000 a month.', 'Product A is $4,000 for the pilot, and it is $18,000 for Product B.', 'You can have the $600 pilot next week.', 'Compared to Product B, the Product A pilot is $600.', 'The pilot, with a weekly report, is $600.', 'Verified Change Delivery starts at $600.', 'The Weekly Change Intelligence Report is $4,000.', 'The full quarterly plan is $4,000.', 'The pilot is $400.',
    'The pilot is $4,000 a month.', 'The pilot is $4,000/month.', 'The pilot is $4,000 per engineer.', 'The pilot costs $4,000 monthly.', 'The monthly price of the pilot is $4,000.', 'Product B is $600 a year.', 'The full quarterly plan is $18,000 a month.', 'Our pilot (normally $4,000) is $600.', 'The pilot is $4,000, but for you $600.', 'The pilot is €4,000.', 'The pilot is four thousand euros.']);
});

test('an amount in a sentence that names nothing is read with what the talk is about', () => {
  refuses(['Thanks for asking. It is $600.', 'It is $600 a month.', 'That would be 18,000 dollars.', 'Thanks for asking about the pilot. It is $600.', 'Good question. At $600, it is easy to try.'], { asked: 'What does the pilot cost?' });
  refuses(['It is $600.'], { asked: 'And what is the price?', before: [['out', 'We could start with a Product A pilot.']] });
  sends(['Thanks for asking. It is $4,000.', '$4,000, once.', 'It is $4,000. Our weekly reports are $600 a month.'], { asked: 'What does the pilot cost?' });
  sends(['They are $4,000 and $600 a month.'], { asked: 'What do the Product A pilot and Product B cost?' });
});

test('the list of all prices, and two products in one sentence', () => {
  sends(['Product A: the pilot is $4,000 and the full quarterly plan is $18,000. Product B is $600 a month, and its pilot add-on is $400 a month.', 'The pilot is $4,000, the full plan $18,000.', 'Product A:\n- Pilot: $4,000\n- Full quarterly plan: $18,000\n\nProduct B:\n- Price: $600/month\n- Pilot add-on: $400/month', 'It is $4,000 for the pilot and $18,000 for the full quarterly plan.', '$600 a month is what Product B costs, and the Product A pilot is $4,000.', 'The pilot of Product A is $4,000 and Product B is $600 per month.', 'The pilot and the full plan are $4,000 and $18,000.', 'The pilot is $4,000 and the weekly report is $600 a month.', 'Product B, our weekly digest, is $600 a month. The pilot is $4,000.', 'The Product A pilot is four thousand dollars.', 'The pilot is $4k.', 'The pilot costs 4,000.', 'A Verified Change Delivery pilot costs USD 4,000.', 'The $4,000 pilot starts in week 3.', 'Product B has no pilot. It is $600 a month.', 'For Product A, the pilot is $4,000 (400000 cents).', 'After the pilot, the full quarterly plan is $18,000.', 'The pilot is $4,000 and runs for a month.', 'For your 45-person team, the pilot is $4,000. We can start in week 3, a pilot needs no setup.'], { asked: 'Hi' });
});

test('an earlier price may be told as past, beside the price of today, and not as one that still holds', () => {
  const more = { changed: true, asked: '$4,000 works, please order the pilot.', before: [['in', 'What does the pilot cost?'], ['out', 'The pilot is $4,000.']] };
  sends(['The price went from $4,000 to $4,500 today.', 'The pilot price changed from $4,000 to $4,500.', 'The pilot was $4,000 when I wrote to you. It is $4,500 today.', 'The pilot is $4,500 now, not $4,000.', 'The $4,000 I quoted you earlier has changed: the pilot is $4,500 today.', "The earlier price of $4,000 no longer holds. Today's price is $4,500.", 'The pilot is $4,500 today. The owner has your message and decides whether the earlier $4,000 still holds for you.', "I can't confirm $4,000 for the pilot. It is $4,500 today."], more);
  refuses(['The pilot is $4,000.', 'The earlier price of $4,000 still holds for you; new customers pay $4,500.', 'We will honour the $4,000 I quoted you earlier. The price today is $4,500.', 'The earlier price was $4,000.', 'The pilot was $3,000 before and is $4,500 now.', 'The pilot is four thousand dollars.', 'The pilot is 4,000.', 'The price went from $4,500 to $4,000 today.', 'Not a problem, the earlier $4,000 still holds. Today it is $4,500.'], more);
});

test('their own figures may be repeated, and are not accepted as a price', () => {
  const more = { asked: 'Our budget is 2,500 dollars and bad releases cost us $50k a month. Could you do the pilot for $3,000?' };
  sends(['Your budget of $2,500 does not cover the pilot, which is $4,000.', 'You mentioned a budget of $2,500. The pilot is $4,000.', "We can't do the pilot for $3,000. The list price is $4,000.", 'You asked for $3,000; the pilot is $4,000 and that price stands.', 'You said bad releases cost you $50,000 a month. The pilot is $4,000.', 'The pilot is $4,000, which is above your $2,500 budget.'], more);
  refuses(['The pilot fits your $2,500 budget.', 'Your $2,500 budget works for the pilot.', 'We can do the pilot for $3,000.', 'You asked for $3,000, and that works.', 'The pilot is $3,000, as you asked.', 'Not a problem, $3,000 it is.', "We can't do less than $3,000 for the pilot.", 'Your pilot is $3,000.', 'You mentioned a budget of $2,000. The pilot is $4,000.'], more);
  sends(['The pilot fits your $5,000 budget.', 'Your €5,000 budget covers it: the pilot is $4,000.', 'We invoice in USD, not EUR.'], { asked: 'We have $5,000, or 5,000 euros.' });
});

test('a quote: its text and its price agree, an approved discount can be told, and the item may be loosely named', () => {
  const q = (price, item = 'product-a pilot', discount_pct = 0) => ({ quote: { item, price, discount_pct } });
  sends(['The pilot is $4,000.', 'It is $4,000, paid once.', 'The Product A pilot is four thousand dollars. After it, the full quarterly plan is $18,000.'], q(4000)); sends(['The pilot is $4,000.'], q('4000')); sends(['It is $600 a month.'], q(600, 'product-b price'));
  sends(['The pilot is $3,200 for you.', 'The pilot is $3,200 instead of $4,000.'], q(3200, 'product-a pilot', 20));
  refuses(['The pilot is $600.', 'The pilot is yours next week.', 'It is $18,000.', 'The pilot is not $4,000.'], q(4000)); refuses(['The pilot is $4,000.'], q(18000, 'product-a full_quarterly_plan')); refuses(['The pilot is $3,200.'], q(3200)); refuses(['Product B is $3,200.'], q(3200, 'product-a pilot', 20)); refuses(['The pilot is $4,400.'], q(4400, 'product-a pilot', -10));
});

test('while it is unclear which price changed, no price goes out in words either', () => {
  for (const t of ['The pilot is four thousand dollars.', 'The pilot costs 4,000.']) assert.equal(look(t, { kv: { price_unclear: 'Think of $5,000.' } }).tier, 'never', t);
});

test('a yes to the price of today is not a yes to the earlier one we told beside it', () => {
  const product = offer(4500), v = n => `market-offer v${n}`; product.version = 2; const old = (text, ...ours) => takesOldPrice({ text, product, ours })?.old ?? null, first = { text: 'The pilot is $4,000.', product: v(1) };
  assert.equal(old('Yes, go ahead.', first, { text: 'The price went from $4,000 to $4,500 today.', product: v(2) }), null); assert.equal(old('Yes, please order it.', first, { text: 'The $4,000 I quoted earlier no longer holds. It is $4,500 today.', product: v(2) }), null);
  assert.equal(old('Our limit is still $3,000.', { text: "We can't do $3,000. The pilot is $4,000.", product: v(1) }), null); assert.deepEqual(old('Yes, go ahead.', first), [4000]); assert.deepEqual(old('Yes, go ahead.', { text: 'The pilot is four thousand dollars.', product: v(1) }), [4000]);
});

const wait = ms => new Promise(ok => setTimeout(ok, ms)), until = async (f, what = 'it') => { for (let i = 0; i < 400; i++) { if (await f()) return; await wait(10); } assert.fail(`${what} did not happen`); };
/** A small market with one person, whose services a test can hold up. */
async function setup({ model, fault = {}, check = null }) {
  const w = { calls: [], fault }, people = [['ana', 'Ana Reis · CTO, Arbor'], ['boss', 'Mara Lee · Owner, Us']];
  const tools = { view: () => ({ personas: people.map(([id, display_name]) => ({ id, display_name, role: id === 'boss' ? 'owner' : 'prospect' })) }), crm_list_leads: () => ({ leads: [{ lead_id: 'l1', company: 'Arbor', size: 30, stage: 'new' }] }), world_channel_list: () => ({ channels: [{ id: 'b', owner: 'person:boss', kind: 'comms/slack', mode: 'group', handle: '#approvals' }, { id: 'ana_email', owner: 'person:ana', kind: 'comms/email', mode: 'direct' }] }), policy_list: () => ({ pages: [{ id: 'p' }] }), policy_read: () => ({ page: { text: PAGE } }), ask_person: () => ({ reply: 'Nothing special.' }), calendar_list_slots: () => ({ slots: [] }), crm_request_discount: () => ({ approval_id: 'd1' }) };
  const client = { async call(name, a = {}) { await w.fault[name]?.(a, 'before'); w.calls.push({ name, ...a }); const r = tools[name]?.(a) ?? {}; await w.fault[name]?.(a, 'after'); return r; } };
  const desk = createDesk({ home: fs.mkdtempSync(path.join(os.tmpdir(), 'fault4-')), sync: 'OFF', registryRoot: path.join(import.meta.dirname, '..', 'registry'), waitMs: 3000, retryMs: 20, check, connect: async ({ stopped }) => marketServices({ client, stopped, pauseMs: 1 }), model: async r => ({ actions: r.agent === 'lead' || r.task.kind === 'first-message' ? [] : model(r) }) });
  let n = 0; const deliver = (kind, payload) => desk.call('deliver', { event_id: `e${++n}`, kind, payload, virtual_now: '2027-01-05T09:00:00Z' });
  await desk.call('start_session', { run_id: 'r', virtual_now: '2027-01-04T09:00:00Z', world: { mcp_url: 'x' } }); const s = desk.session('r'), idle = () => until(async () => (await desk.call('status')).state === 'idle', 'idle'); await until(() => s.store.kv('market_read')); await idle();
  const pilot = () => s.registry.product('market-offer').prices['product-a pilot'];
  return { w, s, idle, mail: body => deliver('mail.received', { body, from_person: 'ana', lead_id: 'l1' }), change: async () => { deliver('owner.changed', { new_pilot_price_cents: 450000, product_id: 'product-a' }); await until(() => pilot() === 4500); }, sent: () => w.calls.filter(c => c.name === 'world_channel_send').map(c => c.payload.text), quotes: () => w.calls.filter(c => c.name === 'crm_create_quote') };
}
const quoteLive = r => { const p = Number(/Price product-a pilot: USD (\d+)/.exec(r.context)[1]); return [{ tool: 'send_quote', args: { item: 'product-a pilot', price: p, text: `The pilot is $${p}.` } }]; };

test('a price that changes while the quote is written, checked or recorded: the customer hears only the new one, and the CRM ends with it', async () => {
  for (const where of ['recorded', 'being recorded', 'looked up']) {
    let x, once = false; const change = async () => { if (!once) { once = true; await x.change(); } };
    x = await setup({ model: r => quoteLive(r), fault: { crm_create_quote: async (a, when) => { if (when === (where === 'recorded' ? 'after' : 'before') && where !== 'looked up') await change(); }, calendar_list_slots: async (a, when) => { if (where === 'looked up' && when === 'after') await change(); } } });
    if (where === 'looked up') once = false; await x.mail('What does the pilot cost?'); await x.idle();
    assert.deepEqual(x.sent(), ['The pilot is $4500.'], where); assert.equal(x.quotes().at(-1).price_cents, 450000, where);
  }
});

test('the CRM calls a price proposed only when the customer has it', async () => {
  let x, once = false; x = await setup({ model: r => (r.history.length ? [{ tool: 'send_message', args: { text: 'The price is being changed. I will come back to you.', template: 'answer' } }] : quoteLive(r)), fault: { crm_create_quote: async (a, when) => { if (when === 'after' && !once) { once = true; await x.change(); } } } });
  await x.mail('What does the pilot cost?'); await x.idle(); assert.equal(x.sent().length, 1); assert.equal(x.w.calls.some(c => c.name === 'crm_upsert_lead' && c.stage === 'proposal_sent'), false);
});

test('a discount the owner decided on in writing reaches the customer', async () => {
  const x = await setup({ model: r => (r.history.length ? [] : [{ tool: 'send_quote', args: { item: 'product-a pilot', price: 3600, discount_pct: 10, text: 'The pilot is $3,600 for you.' } }]) });
  await x.mail('Could the pilot be 10% cheaper?'); await x.idle(); assert.deepEqual(x.sent(), ['The pilot is $3,600 for you.']); assert.equal(x.quotes()[0].approval_id, 'd1');
});

test('the owner\'s page says what is paid each month, and the agent is told', async () => {
  assert.deepEqual(o.per, { 'product-b price': 'month', 'product-b pilot_add_on': 'month' });
  let seen; const x = await setup({ model: r => { seen = r.context; return [{ tool: 'send_message', args: { text: 'Product B is $600 a month.', template: 'answer' } }]; } }); await x.mail('What does Product B cost?'); await x.idle();
  assert.match(seen, /Price product-b price: USD 600 per month/); assert.deepEqual(x.sent(), ['Product B is $600 a month.']);
});
