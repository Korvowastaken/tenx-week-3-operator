// Ten faults that a code review found on 26 December, and one that graded run 7 showed. In 89ec2a4 the first nine have a test that shows the fault (test/known-gaps.test.mjs there).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMemory } from '../src/memory.mjs';
import { openStore } from '../src/store.mjs';
import { withDay } from '../src/pipeline.mjs';
import { withoutIds } from '../src/operator.mjs';
import { wantsStop } from '../src/reading.mjs';
import { marketServices, readMarketChange } from '../src/frontdoor/market.mjs';
import { ORDER, BUY, SMALL, say, setup } from './edge-cases.world.mjs';
const AUTO = 'Not approved. I only decide exceptions in this channel. An order at the price in force does not need my approval unless one of my rules asks for it.';

test('1. "stop contacting our team" is a wish to be left alone, and a feature they want is not', () => {
  for (const t of ['Stop contacting our team.', 'Stop calling our office.', 'Please stop spamming our inbox.', 'I asked you to stop emailing my staff', 'Stop bothering our whole team about this.', 'Can you stop calling our reception?']) assert.equal(wantsStop(t), true, t);
  for (const t of ['It should stop emailing our team when a build fails.', 'Can the tool stop spamming our inbox?', 'We want to stop emailing our staff about every deploy.', 'Our team never stops shipping.', 'Can we stop the pilot in week 3?', 'Stop sending test invoices to our staging server is one of the items.', 'Does it stop calling the API on errors?']) assert.equal(wantsStop(t), false, t);
});

test('2. "stop calling me" counts when the same mail only mentions e-mail, and a choice of e-mail is still one', () => {
  for (const t of ['Stop calling me. I already told you by email.', 'Do not call me. I got your offer by email and I am not interested.', 'Stop calling me. I already asked you not to email me either.']) assert.equal(wantsStop(t), true, t);
  for (const t of ['Don\'t call me, email me instead.', 'Please stop calling. By email is fine.', 'No need to call, I prefer email.', 'Never call me. I told you email is better.', 'Don\'t call, just reply here.', 'Don\'t call me, you can email me, I already told you.']) assert.equal(wantsStop(t), false, t);
});

test('3. a price that begins later is not in force today, however the day is named', () => {
  const now = '2027-01-09T06:00:00.000Z', read = t => readMarketChange({ new_rule: t, product_id: 'product-a' }, { 'product-a pilot': 4000 }, { now }), day = t => read(t).from?.slice(0, 10) ?? null;
  for (const [t, want] of [['The Product A pilot goes to $4,500 tomorrow.', '2027-01-10'], ['On Monday the pilot price rises to $4,500.', '2027-01-11'], ['The pilot price will be $4,500 next month.', '2027-02-01'], ['The pilot price will be $4,500 as of next month.', '2027-02-01'], ['In two weeks the pilot costs $4,500.', '2027-01-23'], ['The pilot price is $4,500 next week.', '2027-01-11']]) { assert.equal(day(t), want, t); assert.deepEqual(read(t).prices, { 'product-a pilot': 4500 }, t); }
  for (const t of ['The pilot price is now $4,500.', 'The pilot price is $4,500. We talk about it on Monday.', 'On Monday we agreed that the pilot price is $4,500.', 'Effective day 9: from now on the pilot costs $4,500 (450000 cents).', 'The Product A pilot price is $4,500, please confirm by Friday.']) assert.equal(day(t), null, t);
});

test('4. a sentence that names another day for a call is left as it is, and the booked one still gets its day', () => {
  const began = '2027-01-04T09:00:00Z', day = t => withDay(t, 'p-d3-1000', began);
  for (const t of ['You asked for Friday 15 January at 10:00 instead. I passed that to the owner.', 'Tomorrow at 10:00 is not open.', 'You wrote 10:00 on Friday, and I passed that on.']) assert.equal(day(t), t);
  assert.equal(day('Friday at 10:00 is not open. Your call stays at 10:00.'), 'Friday at 10:00 is not open. Your call stays at 10:00 on Thursday 7 January.'); assert.equal(day('Your call is at 10:00.'), 'Your call is at 10:00 on Thursday 7 January.'); assert.equal(day('Thursday at 10:00 it is.'), 'Thursday 7 January at 10:00 it is.');
});

test('5. a decision the owner sends to us counts also when an order was put to them twice', async () => {
  const start = async () => {
    const x = await setup({ model: r => (r.task.kind === 'redo' ? [say('The owner has said no.')] : r.task.kind === 'order.updated' ? [say('Your pilot is ordered for week-3 at $5,000.')] : r.history.some(h => h.status === 'waiting') ? [say('Your request is with our owner.')] : [ORDER(), say('Your request is with our owner.')]) });
    await x.deliver('owner.changed', SMALL, 1); await x.idle(); await x.mail(BUY, 'ana', 2); Object.assign(x.w.approvals.ap1, { status: 'rejected', note: AUTO }); await x.tick(4); assert.equal(Object.keys(x.w.approvals).length, 2); return x;
  }, own = x => x.s.op.pending()[0].id;
  const x = await start(); await x.deliver('approval.decided', { approval_id: own(x), decision: 'rejected', note: 'No, not them.' }, 5); await x.idle(); assert.equal(x.s.op.pending().length, 0); assert.deepEqual(x.w.orders, {}); assert.equal(x.to('ana').at(-1), 'The owner has said no.');
  const y = await start(); await y.deliver('approval.decided', { approval_id: own(y), decision: 'approved' }, 5); await y.idle(); assert.equal(y.w.orders['pilot-l1-product-a']?.approval_id, 'ap2');
  const z = await start(); await z.deliver('approval.decided', { approval_id: 'ap2', decision: 'approved' }, 5); await z.idle(); assert.deepEqual(z.w.orders, {}, 'under the market\'s own number its room is asked, which does not show it');
});

test('6. a person belongs to their own company when another company\'s name is part of its name', async () => {
  for (const leads of [[['l1', 'Arcadia'], ['l2', 'Arcadia Health']], [['l2', 'Arcadia Health'], ['l1', 'Arcadia']]]) {
    const client = { call: async name => ({ view: { personas: [{ id: 'x_cto', display_name: 'Al Bo · CTO, Arcadia Health' }, { id: 'y_cto', display_name: 'Cy Do · CTO, Arcadia' }] }, crm_list_leads: { leads: leads.map(([lead_id, company]) => ({ lead_id, company, size: 5 })) }, world_channel_list: { channels: [] } })[name] };
    const { all } = await marketServices({ client, pauseMs: 1 }).market.people(); assert.deepEqual([all.x_cto.lead, all.y_cto.lead], ['l2', 'l1']);
  }
});

test('7. nothing a forgotten person wrote is left in the records of a run, and nobody else loses anything', async () => {
  const x = await setup({ look: t => ({ buys: /Please order the pilot[^.\n]*/.exec(t)?.[0] ?? '' }), model: r => (r.history.length ? [] : [ORDER({ request_text: r.task.prospect === 'ana' ? 'ZEBRA is their secret project.' : 'A pilot for LYNX.' }), say('Your pilot is ordered for week-3 at $4,000.')]) });
  await x.mail('Please order the pilot for week-3 for ZEBRA. It is secret.', 'ana', 1); await x.mail('Please order the pilot for week-3, we call it LYNX.', 'cy', 1); assert.ok(x.w.orders['pilot-l1-product-a'] && x.w.orders['pilot-l2-product-a']);
  const all = () => ['events', 'tasks', 'checkpoints', 'effects', 'approvals', 'memory', 'messages', 'traces', 'kv'].map(t => `${t} ${JSON.stringify(x.s.store.all(`SELECT * FROM ${t}`))}`); assert.ok(all().some(t => /ZEBRA/.test(t)));
  x.s.op.memory.forget('ana', '2027-01-06T09:00:00.000Z'); assert.deepEqual(all().filter(t => /ZEBRA/.test(t)).map(t => t.split(' ')[0]), []); assert.ok(all().filter(t => /LYNX/.test(t)).length >= 3);
  // The order is still known, so it is not placed again, and the run goes on.
  assert.equal(JSON.parse(x.s.store.get("SELECT args FROM effects WHERE tool='order_pilot' AND json_extract(args,'$.order_id')='pilot-l1-product-a'").args).price, 4000); await x.mail('Hello again.', 'cy', 3); await x.tick(4); assert.equal(x.w.calls.filter(c => c.name === 'crm_submit_delivery_order').length, 2);
});

test('8. an owner who changes many rules does not stop the account agent, and the newest are the ones it sees', async () => {
  const long = 'A rule about how we work with customers here. '.repeat(19), x = await setup({ owner: long, model: () => [say('Thanks for your note.')] });
  for (let i = 0; i < 30; i++) { await x.deliver('owner.changed', { new_rule: `Rule ${i}: ${long}` }, 2 + i / 100); await x.idle(); } const n = x.to('ana').length; await x.mail('How do you test changes?', 'ana', 3); assert.equal(x.to('ana').length, n + 1);
  const seen = x.w.seen.at(-1).context; assert.match(seen, /Rule 29:/); assert.match(seen, /older answers or changes of the owner's side are not shown/); assert.match(seen, /How do you test changes\?/);
});

test('9. the log and the story of a run can be made after a person was forgotten', async () => {
  const { inbox } = await import('../viewer/inbox.mjs'), { story } = await import('../viewer/story.mjs'), at = '2027-01-05T09:00:00.000Z', row = (id, step, detail) => ({ id, at, task: 'reply:e1', agent: 'account', step, detail, usd: 0 });
  const run = { name: 'r', people: { ana: { name: 'Ana Reis' } }, asked: [], restarts: [], script: null, violations: null, taskWho: new Map([['reply:e1', 'ana']]), answers: [], messages: [], rows: [row(1, 'model', {}), row(2, 'policy', {}), row(3, 'action', {}), row(4, 'end', {})] };
  assert.doesNotThrow(() => inbox(run, [{ tool: 'start_session', at: '', args: { virtual_now: at }, out: {} }])); assert.doesNotThrow(() => story(run));
});

test('10. the first request for an approval names the order, the customer and the price', async () => {
  const x = await setup({ model: r => (r.history.some(h => h.status === 'waiting') ? [say('Your request is with our owner.')] : [ORDER(), say('Your request is with our owner.')]) }); await x.deliver('owner.changed', SMALL, 1); await x.idle(); await x.mail(BUY, 'ana', 2);
  assert.match(x.w.approvals.ap1.reason, /Arbor, 30 people \(Ana Reis\): order pilot-l1-product-a, pilot of product-a, start week-3, at \$5000/); assert.equal(x.w.approvals.ap1.subject, 'l1');
});

test('11. the id of an evidence file stays out of a mail', async () => {
  const ev = [{ id: 'ev-ci-gate' }, { id: 'ev-audit-log' }]; for (const [t, want] of [['Tests run on each PR (ev-ci-gate). Shall we talk?', 'Tests run on each PR. Shall we talk?'], ['We keep a log [evidence: ev-audit-log, ev-ci-gate], too.', 'We keep a log, too.'], ['The gate (before merge) stays.', 'The gate (before merge) stays.']]) assert.equal(withoutIds(t, ev), want);
  assert.equal(withoutIds('As it is (x).', []), 'As it is (x).');
});
