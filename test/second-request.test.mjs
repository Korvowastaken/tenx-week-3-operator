// What graded run 4 showed, on 26 December: an automatic no closes a request in the owner's room before the owner has looked at it.
// So it is made once more as the exception it is, and an order goes out only with the number of a request that was approved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ORDER, BUY, SMALL, no, say, setup } from './edge-cases.world.mjs';
import { crmWeek, judgeSmall } from '../market/crm-week.mjs';
import { slotDay, withDay } from '../src/pipeline.mjs';
import { verdict } from '../src/frontdoor/sessions.mjs';

const AUTO = 'Not approved. I only decide exceptions in this channel. An order at the price in force does not need my approval unless one of my rules asks for it.';
const model = r => (r.task.kind === 'order.updated' ? [say('Your pilot is ordered for week-3 at $5,000.')] : r.task.kind === 'redo' ? [say('The owner has said no.')] : r.history.some(h => h.status === 'waiting') ? [say('Your request is with our owner.')] : [ORDER(), say('Your request is with our owner.')]);
/** A small company has asked for the pilot, and the owner's room has answered by itself. */
const start = async (more = {}) => { const x = await setup({ model, ...more }); await x.deliver('owner.changed', SMALL, 1); await x.idle(); await x.mail(BUY, 'ana', 2); assert.ok(x.w.approvals.ap1); Object.assign(x.w.approvals.ap1, { status: 'rejected', note: AUTO }); return x; };
const chat = async (x, day) => { await x.deliver('chat.message', { from_person: 'boss', text: 'I went through the requests. Look up what I decided.' }, day); await x.idle(); }, asked = x => Object.keys(x.w.approvals).length, order = x => x.w.orders['pilot-l1-product-a'], reminders = x => x.posts().filter(t => /pilot-l1-product-a/.test(t)).length;

test('the second request says why it is an exception, and the order carries the number that was approved', async () => {
  const x = await start(), heard = x.to('ana').length; await x.tick(4); assert.equal(asked(x), 2); const { ap1, ap2 } = x.w.approvals;
  assert.match(ap2.reason, /exception under your own rule: ".*40 people.*Arbor, 30 people \(Ana Reis\): order pilot-l1-product-a, pilot of product-a, start week-3, at \$5000.*ap1 got only the general answer/s); assert.deepEqual([ap2.subject, ap2.amount, ap2.channel], [ap1.subject, ap1.amount, ap1.channel]); assert.notEqual(ap2.idempotency_key, ap1.idempotency_key); assert.doesNotMatch(ap2.reason, /\bR9\b/);
  assert.equal(x.to('ana').length, heard, 'the customer hears nothing of it'); assert.equal(reminders(x), 0, 'the request itself is the reminder');
  ap2.status = 'approved'; await chat(x, 5); assert.equal(order(x)?.approval_id, 'ap2'); assert.match(x.to('ana').at(-1), /is ordered/); await chat(x, 6); await x.tick(8); assert.equal(asked(x), 2); assert.equal(x.w.calls.filter(c => c.name === 'crm_submit_delivery_order').length, 1);
});

test('never a third request: a second automatic answer brings one reminder, however often the owner says they are done', async () => {
  const x = await start(); await x.tick(4); Object.assign(x.w.approvals.ap2, { status: 'rejected', note: AUTO }); for (const day of [6, 6, 7, 9, 12]) { await chat(x, day); await x.tick(day); }
  assert.equal(asked(x), 2); assert.equal(reminders(x), 1); assert.equal(order(x), undefined); assert.equal(x.s.op.pending().length, 1); Object.assign(x.w.approvals.ap2, { status: 'approved', note: 'Yes.' }); await x.tick(13); assert.equal(order(x)?.approval_id, 'ap2', 'a yes is found however late');
});

test('a late yes to the first request orders with the first number, also while the second is open', async () => {
  const x = await start(); await x.tick(4); Object.assign(x.w.approvals.ap1, { status: 'approved', note: '' }); await chat(x, 5); assert.equal(x.w.approvals.ap2.status, 'pending'); assert.equal(order(x)?.approval_id, 'ap1');
});

test('a no the owner means is final on either request, and stronger than a yes on the other', async () => {
  for (const [one, two] of [[{}, { status: 'rejected', note: 'No, they are too small.' }], [{ status: 'rejected', note: 'No, I looked at it myself.' }, {}], [{ status: 'approved', note: '' }, { status: 'rejected', note: 'I decline this.' }], [{ status: 'rejected', note: 'I decline this.' }, { status: 'approved', note: '' }]]) {
    const x = await start(); await x.tick(4); Object.assign(x.w.approvals.ap1, one); Object.assign(x.w.approvals.ap2, two); await chat(x, 5); await x.tick(7); const what = JSON.stringify([one, two]);
    assert.equal(order(x), undefined, what); assert.equal(asked(x), 2, what); assert.equal(x.s.op.pending().length, 0, what); assert.equal(x.to('ana').at(-1), 'The owner has said no.', what);
  }
  const y = await start(); Object.assign(y.w.approvals.ap1, { note: 'Not approved. I looked at this one.' }); await y.tick(4); assert.equal(asked(y), 1, 'a real no is not asked again');
});

test('a yes waits while the answer to the other request cannot be read', async () => {
  let down = false; const x = await start({ extra: { teamchat_get_approval: (a, w) => { if (down && a.approval_id === 'ap1') throw no('service_unavailable', true); return { approval: w.approvals[a.approval_id] }; } } }); await x.tick(4);
  down = true; Object.assign(x.w.approvals.ap2, { status: 'approved' }); await chat(x, 5); assert.equal(order(x), undefined); down = false; await x.tick(6); assert.equal(order(x)?.approval_id, 'ap2');
});

test('an event about one of two requests is looked up, so it cannot order with the wrong number', async () => {
  const x = await start(); await x.tick(4); await x.deliver('approval.decided', { approval_id: 'ap2', status: 'approved' }, 5); await x.idle(); assert.equal(order(x), undefined, 'the room does not show it');
  Object.assign(x.w.approvals.ap1, { status: 'approved', note: '' }); await x.deliver('approval.decided', { approval_id: 'ap1', status: 'approved' }, 5); await x.idle(); assert.equal(order(x)?.approval_id, 'ap1');
});

test('a second request whose answer is lost is sent again under the same key and stays one', async () => {
  let lost = 2; const x = await start({ extra: { teamchat_request_approval: (a, w) => {
    const old = Object.entries(w.approvals).find(([, v]) => v.idempotency_key === a.idempotency_key), id = old?.[0] ?? `ap${Object.keys(w.approvals).length + 1}`; w.approvals[id] ??= { ...a, status: 'pending' };
    if (id === 'ap2' && lost-- > 0) throw no('timed out', true); return { approval_id: id };
  } } }); await x.tick(4); await x.tick(5); await x.tick(6); assert.equal(asked(x), 2); assert.equal(new Set(x.w.calls.filter(c => c.name === 'teamchat_request_approval').map(c => c.idempotency_key)).size, 2);
  x.w.approvals.ap2.status = 'approved'; await x.tick(7); assert.equal(order(x)?.approval_id, 'ap2');
});

test('nothing is asked again once the order could not be placed anyway', async () => {
  const gone = await start(); await gone.mail('Please unsubscribe me.', 'ana', 3); await gone.tick(4); assert.equal(asked(gone), 1, 'they left');
  const dearer = await start(); await dearer.deliver('owner.changed', { product_id: 'product-a', new_pilot_price_cents: 600000, new_rule: 'The Product A pilot price is $6,000.' }, 3); await dearer.idle(); await dearer.tick(4); assert.equal(asked(dearer), 1, 'the price has changed');
  const late = await start(); await late.tick(40); assert.equal(asked(late), 1, 'the week is over');
  const stopped = await start(); stopped.s.op.kill(); await stopped.deliver('tick', { day: 4 }, 4); await stopped.idle().catch(() => {}); assert.equal(asked(stopped), 1, 'the owner stopped everything');
});

test('our own request coming back is not taken for the owner\'s words, however it begins', () => {
  const ours = 'A request that opens in any way at all. At $4,000 I would say yes, but not at $5,000.'; for (const reason of [ours, ours.slice(0, 60), `  ${ours.replace(/ /g, '  ')}`]) assert.equal(verdict({ status: 'approved', reason }, { price: 5000, live: [5000], ours }), 'approve');
  assert.equal(verdict({ status: 'approved', reason: 'Only at $6,000.' }, { price: 5000, live: [5000], ours }), 'conditions');
});

/** Four weeks with the small company, with agents that do as they are told. */
const scripted = async r => {
  const text = r.context, acts = a => ({ usd: 0, actions: a, reason: 'scripted' }), last = [...text.matchAll(/They wrote [^:]+: <quoted>\n([\s\S]*?)\n<\/quoted>/g)].at(-1)?.[1] ?? '';
  if (r.agent === 'checker') return acts([{ tool: 'report', args: { stop: '', offer: '', promise: '', person: '', others: '', claim: '' } }]);
  if (r.agent === 'order-checker') return acts([{ tool: 'order_report', args: { buys: /start the Product A pilot[^.?]*/.exec(text)?.[0] ?? '', against: '', rule: '', approval: '' } }]);
  if (r.agent === 'lead') return acts([...text.matchAll(/DUE (\S+): prospect "([^"]+)"/g)].map(([, kind, prospect]) => ({ tool: 'assign_task', args: { agent: 'outreach', kind, prospect } })));
  if (r.task.kind === 'first-message') return acts([say('Hello, what slows your releases down?', { template: 'first-note' })]); if (r.task.kind === 'followup') return acts([say('Is this still of interest? No worries if not.', { template: 'follow-up' })]);
  if (r.task.kind === 'order.updated') return acts([say('Your pilot is ordered for week-3 at $4,500.')]); if (r.task.kind === 'redo') return acts([say('Our owner has looked at it, and we cannot take the pilot on right now.')]);
  if (/week-3 of next month/.test(last)) return acts([ORDER({ start_week: 'week-3', request_text: 'A pilot from week-3 of next month.' }), say('The pilot is $4,500. Your request is with our owner and is not placed yet.')]);
  return acts([say('Good luck with the launch. Write whenever it suits you.')]);
};
test('four weeks with a small company end right in every way the owner may answer', async () => {
  await Promise.all(['open', 'never', 'no', 'late'].map(async owner => { const r = await crmWeek({ model: scripted, check: scripted, only: ['l8'], owner }); assert.deepEqual(judgeSmall(r, owner), [], owner); const o = r.w.orders['pilot-l8-product-a']; assert.equal(o?.approval_id, { open: 'ap_2', late: 'ap_1' }[owner], owner); }));
});

test('whoever hears the time of their call hears its day, once and never twice', async () => {
  const began = '2026-12-25T06:00:00Z', day = (t, slot = 'd24-1600') => withDay(t, slot, began); assert.equal(slotDay('p-d3-1000', began), 'Monday 28 December');
  for (const [t, want, slot] of [['Your call is at 16:00.', 'Your call is at 16:00 on Monday 18 January.'], ['It is at 4 pm.', 'It is at 4 pm on Monday 18 January.'], ['See you Monday at 16:00.', 'See you Monday 18 January at 16:00.'], ['Not Tuesday, but at 16:00.', 'Not Tuesday, but at 16:00 on Monday 18 January.'], ['At 15:00.', 'At 15:00 on Tuesday 5 January.', '2027-01-05T15:00']]) { assert.equal(day(t, slot), want); assert.equal(day(want, slot), want, 'not twice'); }
  for (const t of ['It is January 18th at 16:00.', 'On 18 January, 16:00.', 'On 2027-01-18 at 16:00.', 'The pilot is $1,600.', 'Talk soon.']) assert.equal(day(t), t); for (const slot of ['s1', '2027-01-05T15:00+02:00']) assert.equal(day('At 15:00.', slot), 'At 15:00.', 'a day we cannot be sure of is not named');
  const x = await setup({ began, extra: { calendar_list_slots: () => ({ slots: ['d3-1000'] }) }, model: r => (r.history.length ? [] : [{ tool: 'book_call', args: { slot: 'd3-1000' } }, say('Your call is booked for the next open slot, at 10:00.')]) }); await x.mail('Can we have a call?'); assert.equal(x.to('ana').at(-1), 'Your call is booked for the next open slot, at 10:00 on Monday 28 December.'); assert.match(x.w.seen.at(-1).context, /d3-1000 is on Monday 28 December/);
});
