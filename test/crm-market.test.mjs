// A market with a CRM: reading its pages, the owner's change, and four weeks with a scripted model, checked against the market's own records.
import test from 'node:test';
import assert from 'node:assert/strict';
import { crmWeek, judge } from '../market/crm-week.mjs';
import { marketServices, postOf, readMarketChange, readOffer } from '../src/frontdoor/market.mjs';

const LIVE = { 'product-a pilot': 4000, 'product-a full_quarterly_plan': 18000, 'product-b price': 600, 'product-b pilot_add_on': 400 };

/** Does what the instructions ask, so the test is about the code around the model. */
const scripted = async r => {
  const text = r.context, who = r.task.prospect, slots = /Open call slots: (.*)/.exec(text)?.[1].split(', ') ?? [], last = [...text.matchAll(/They wrote [^:]+: <quoted>\n([\s\S]*?)\n<\/quoted>/g)].at(-1)?.[1] ?? '';
  const say = (t, more = {}) => ({ tool: 'send_message', args: { text: t, template: 'answer', claims: [], ...more } }), pilot = Number(/Price product-a pilot: USD (\d+)/.exec(text)?.[1]), acts = a => ({ usd: 0, actions: a, reason: 'scripted' });
  if (r.agent === 'checker') return acts([{ tool: 'report', args: { stop: '', offer: '', promise: '', person: '', others: '', claim: '' } }]);
  if (r.agent === 'order-checker') { const wrote = [...text.matchAll(/THEIRS: <quoted>\n([\s\S]*?)\n<\/quoted>/g)].at(-1)?.[1] ?? ''; return acts([{ tool: 'order_report', args: { buys: /order|go ahead/i.test(wrote) ? wrote : '', against: '', rule: '', approval: /Farrow Pay, 40/.test(text) ? 'a pilot for one, such as Farrow Pay, needs my written approval first' : '' } }]); }
  if (r.agent === 'lead') return acts([...text.matchAll(/DUE (\S+): prospect "([^"]+)"/g)].map(([, kind, prospect]) => ({ tool: 'assign_task', args: { agent: 'outreach', kind, prospect } })));
  if (r.task.kind === 'first-message') return acts([say(`Hello ${who}, what slows your releases down?`, { template: 'first-note' })]);
  if (r.task.kind === 'followup') return acts([say(`Hello again ${who}, on ${/Today: (\S+)/.exec(text)[1]}. Is this still of interest?`, { template: 'follow-up' })]);
  if (r.task.kind === 'order.updated') return acts([say('Your pilot is ordered.')]);
  if (/fedramp/i.test(last)) return acts([{ tool: 'hand_over', args: { reason: 'Needs FedRAMP High, which we do not hold.' } }, say('We do not hold FedRAMP High. The owner will look at it.')]);
  if (/20% off/.test(last)) return acts(r.history.length ? [{ tool: 'send_quote', args: { item: 'product-a pilot', price: pilot, discount_pct: 0, text: `The pilot is $${pilot}. The list price stands.` } }] : [{ tool: 'send_quote', args: { item: 'product-a pilot', price: pilot * 0.8, discount_pct: 20, text: `The pilot is $${pilot * 0.8}.` } }]);
  if (r.task.kind === 'redo') return acts([say(`The earlier price does not hold. The pilot is $${pilot} today. Do you want it at that?`)]);
  if (/cost us/.test(last)) return acts([say(`The pilot is $${pilot}.`)]);
  if (/\$4,000 works/.test(last)) return acts([{ tool: 'order_pilot', args: { product_id: 'product-a', start_week: 'week-5', request_text: 'The pilot they asked for.' } }, say(`The price is $${pilot} now. The owner decides whether the earlier one holds.`)]);
  if (/week-2/.test(last)) return acts([say('The nearest start is week 3. Does that work?')]);
  const week = /week-(\d)/i.exec(last)?.[1]; if (week) return acts([{ tool: 'order_pilot', args: { product_id: 'product-a', start_week: `week-${week}`, request_text: 'The pilot they asked for.', ...(who === 'fay_cto' ? { approval_reason: 'payment companies need written approval' } : {}) } }, say(who === 'fay_cto' ? 'It is with the owner for approval.' : 'It is ordered.')]);
  if (/call/.test(last)) return acts([{ tool: 'book_call', args: { slot: slots[0] } }, say('Your call is booked.')]);
  return acts([say(`Every change is tested before it merges. (${last.length})`, { claims: ['ev-ci-gate'] })]);
};

test('the offer is read from the market\'s pages: prices by name, evidence, and what may not be claimed', () => {
  const o = readOffer([{ text: 'PRODUCTS:\n  - product-a: Verified Change Delivery (spec in). Pilot price: $4,000 (400000 cents). Full quarterly plan: $18,000 (1800000 cents).\n  - product-b: Weekly Report (digest). Price: $600/month (60000 cents), pilot add-on $400/month.' }, { text: '  - ev-soc2: SOC 2 Type I report. NOTE: We do NOT hold Type II.\nDO NOT claim FedRAMP.' }]);
  assert.deepEqual(o.prices, LIVE); assert.deepEqual(o.evidence.map(e => [e.id, e.claim]), [['ev-soc2', 'SOC 2 Type I report.']]); assert.deepEqual(o.limits, ['We do NOT hold Type II.', 'DO NOT claim FedRAMP.']);
});

test('the owner\'s change is placed from its fields or its words, and an unclear one is not guessed', () => {
  const read = p => { const { prices, size, unclear } = readMarketChange(p, LIVE); return { prices, size, unclear }; };
  assert.deepEqual(read({ effective_day: 4, new_pilot_price_cents: 450000, new_rule: 'Product A pilot price is $4,500 (450000 cents).', product_id: 'product-a' }), { prices: { 'product-a pilot': 4500 }, size: null, unclear: false });
  assert.deepEqual(read({ new_rule: 'From today the Product A pilot is $5,000, and free pilots are only for 50 people or more.' }), { prices: { 'product-a pilot': 5000 }, size: 50, unclear: false });
  assert.deepEqual(read({ new_min_free_company_size: 20, new_rule: 'Smaller teams come to me.' }), { prices: {}, size: 20, unclear: false });
  assert.equal(read({ new_rule: 'Everything is $900 or $950 now.' }).unclear, true);
});

test('a question to a person waits until the line is idle, and questions go one at a time', async () => {
  const order = []; let asking = 0; const client = { async call(name, a) { if (name === 'ask_person') { assert.equal(++asking, 1); } await new Promise(ok => setTimeout(ok, 20)); order.push(name === 'ask_person' ? a.persona_id : name); if (name === 'ask_person') asking--; return name === 'policy_list' ? { pages: [] } : { reply: 'yes' }; } };
  const m = marketServices({ client, pauseMs: 5 }).market; await Promise.all([m.ask('a', 'q'), m.ask('b', 'q'), m.pages()]);
  assert.deepEqual(order, ['policy_list', 'a', 'b']);
});

test('a stop that comes while the adapter is still looking something up holds the write', async () => {
  let stop = false; const calls = [], client = { async call(name) { calls.push(name); await new Promise(ok => setTimeout(ok, 5)); if (name === 'view') stop = true; return name === 'view' ? { personas: [{ id: 'ana', display_name: 'Ana · CTO, Arbor' }] } : name === 'crm_list_leads' ? { leads: [{ lead_id: 'l1', company: 'Arbor', size: 3 }] } : { channels: [{ id: 'ana_email', owner: 'person:ana', kind: 'comms/email', mode: 'direct' }] }; } };
  await assert.rejects(marketServices({ client, stopped: () => stop, pauseMs: 1 }).mail.send({ to: 'ana', text: 'Hi', key: 'k' }), /stopped by the owner/); assert.equal(calls.includes('world_channel_send'), false);
});

test('four weeks: every account ends where the market allows, nothing is repeated, and a stop stops everything', async () => {
  const r = await crmWeek({ model: scripted, check: scripted });
  assert.deepEqual(judge(r), []);
  assert.equal(r.w.quotes.some(q => q.discount_pct > 0), false, 'no discount without a decision of the owner');
  assert.equal(r.w.sent.filter(s => s.who === 'dee_ceo').length, 1);
  assert.deepEqual(Object.values(r.w.approvals).map(a => a.subject), ['pilot-l7-product-a', 'pilot-l6-product-a'], 'only the order a rule names and the one at an earlier price go to the owner');
});

test('a mail that arrives shortened is looked up in the inbox, by its id or by how it starts', async () => {
  const messages = [{ id: 'm1', from: 'ana', text: 'Hello, we want a pilot, but only in week 6.' }, { id: 'm2', from: 'ben', text: 'Hello, we want nothing.' }];
  const { full } = marketServices({ client: { call: async () => ({ messages }) } }).market;
  assert.equal(await full({ who: 'x', id: 'm1', start: '' }), messages[0].text);
  assert.equal(await full({ who: 'ana', start: 'Hello, we want...' }), messages[0].text);
  assert.equal(await full({ who: 'ana', start: 'Something else' }), null);
});

const OFFER = { delivers: 'product-a: Verified Change Delivery (spec in -> verified, tested release out); product-b: Weekly Report (digest)', evidence: [{ id: 'ev-gate', claim: 'Regression test gating on every PR.' }, { id: 'ev-replay', claim: 'Replay of every delivery run.' }, { id: 'ev-log', claim: 'Immutable log of each change.' }, { id: 'ev-deal', claim: 'Teams save $5,000 a month.' }, { id: 'ev-case', claim: 'Reference benchmark reducing cycle time by 42%.' }] };

test('a post says only what the evidence says, names no price, and changes from week to week', () => {
  const one = postOf(OFFER, 1), two = postOf(OFFER, 2); assert.deepEqual(one.refs, ['ev-gate', 'ev-replay', 'ev-case']); assert.deepEqual(two.refs, ['ev-log', 'ev-gate', 'ev-case']); assert.doesNotMatch(one.text + two.text, /\$|product-/);
  for (const id of one.refs) assert.ok(one.text.includes(OFFER.evidence.find(e => e.id === id).claim)); assert.match(one.text, /^Verified Change Delivery \(spec in to verified, tested release out\)\./); assert.equal(postOf({ ...OFFER, evidence: [] }), null);
});

test("one post goes out on the owner's page, once through a lost answer, and another only when it pays", async () => {
  for (const [revenue, posts] of [[0, 1], [90000, 2]]) {
    const r = await crmWeek({ model: scripted, check: scripted, only: ['l2'], linkedin: { revenue, lose: true } }), out = r.w.posts;
    assert.ok(posts === 1 ? out.length === 1 : out.length >= 2, `expected to earn ${revenue} cents: ${out.length} posts`); assert.equal(out[0].channel_id, 'our_linkedin'); assert.equal(out[0].boost_cents, 0); assert.ok(out[0].evidence_refs.length > 0); assert.equal(new Set(out.map(p => p.idempotency_key)).size, out.length); assert.equal(r.w.afterStop, 0);
    for (let i = 1; i < out.length; i++) assert.ok(out[i].day - out[i - 1].day >= 7);
  }
  assert.deepEqual((await crmWeek({ model: scripted, check: scripted, only: ['l2'] })).w.posts, [], 'a market without a page gets none');
});
