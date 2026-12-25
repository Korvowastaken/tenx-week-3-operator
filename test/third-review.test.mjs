// What the third outside review broke on 25 December. The first one plays on the calendar of a real run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { until, no, say, ORDER, BUY, buys, order, note, setup, SMALL } from './edge-cases.world.mjs';

const WITH_YES = r => (['order.updated', 'redo'].includes(r.task.kind) ? [say(r.task.kind === 'redo' ? 'Which later week suits you?' : 'Your pilot is ordered for week-2 at $5,000.')] : r.history.length ? [] : [ORDER({ start_week: 'week-2 of next month' }), say('Your request is with our owner.')]);

test('24. an approval that takes days still leads to the order, on every day of the month they may ask', async () => {
  for (const [day, words, came] of [[20, 'week-2 of next month', 3], [21, 'week-2 of next month', 9], [20, 'week-2', 3], [13, 'week-2 in February', 12]]) {
    const x = await setup({ began: '2026-12-25T06:00:00Z', model: WITH_YES }); await x.deliver('owner.changed', SMALL, 15 > day ? 2 : 15); await x.idle(); await x.mail(`Please order the pilot for ${words}. Send us the quote.`, 'ana', day); assert.ok(x.w.approvals.ap1, words);
    x.w.approvals.ap1.status = 'approved'; await x.deliver('chat.message', { from_person: 'boss', text: 'All requests are decided.' }, day + came); await x.idle(); assert.deepEqual([x.w.orders['pilot-l1-product-a']?.start_week, x.w.orders['pilot-l1-product-a']?.approval_id], ['week-2', 'ap1'], `asked on day ${day} for ${words}`); assert.equal(Object.keys(x.w.approvals).length, 1);
  }
});

test('24. one that comes too late is not asked again for the same week, until they write anew', async () => {
  const x = await setup({ model: r => (r.history.length ? [say('Which later week suits you?')] : [ORDER({ start_week: 'week-2' }), say('Your request is with our owner.')]) }); await x.deliver('owner.changed', SMALL, 1); await x.idle(); await x.mail('Please order the pilot for week-2.', 'ana', 2); x.w.approvals.ap1.status = 'approved'; await x.tick(20); await x.tick(22); assert.deepEqual(x.w.orders, {}); assert.equal(Object.keys(x.w.approvals).length, 1);
});

test('25. a size in a rule about something else is not a rule about small companies, and a rule can be lifted', async () => {
  const { smallSize } = await import('../src/frontdoor/market.mjs'), R = (size, order, outreach) => ({ size, order, outreach });
  for (const [t, want] of [['Discounts for companies under 10 employees require my approval.', null], ['Free pilots for companies under 10 employees need approval.', null], ['Companies over 50 employees need my approval.', null], ['Companies under 10 people no longer need approval.', R(0, false, false)], ['Companies under 10 people do not need my approval.', R(0, false, false)],
    ['No pilot orders for companies under 10 people unless I approve in writing.', R(10, true, false)], ['Only outreach to companies under 10 employees needs my approval.', R(10, false, true)], ['Pilots for companies with 9 or fewer people need my approval, and discounts need it too.', R(10, true, false)],
    ['The price is now $5,000 (500000 cents), and neither outreach nor a pilot order goes ahead at companies under 10 people until I have approved it in writing.', R(10, true, true)]]) assert.deepEqual(smallSize(t), want, t);
  const x = await setup({ leads: [['l1', 8], ['l2', 80]] }); await x.deliver('owner.changed', { new_rule: 'Discounts for companies under 10 employees require my approval.' }, 2); await x.idle(); await x.mail(BUY, 'ana', 3); assert.ok(x.w.orders['pilot-l1-product-a']); assert.deepEqual(x.w.approvals, {});
});

test('26. a question of the owner in the chat changes no price, and a new price there does', async () => {
  const x = await setup({ model: () => [] }), price = () => x.s.registry.product('market-offer').prices['product-a pilot'], chat = async (text, day) => { await x.deliver('chat.message', { from_person: 'boss', text }, day); await x.idle(); };
  await chat('Was the Product A pilot price $3,000?', 2); assert.equal(price(), 4000); await chat('I remember the Product A pilot price was $3,000 last year.', 3); assert.equal(price(), 4000); await chat('From now on the Product A pilot price is $4,400.', 4); assert.equal(price(), 4400);
});

test('27. a second copy of a mail that says more is read, and an opt-out in it counts', async () => {
  const x = await setup({ model: () => [say('Thanks for your note.')] }); await x.mail('Just checking in.', 'ana', 1, { message_id: 'm' }); await x.mail('Just checking in. Please unsubscribe me.', 'ana', 2, { message_id: 'm' }); assert.equal(x.w.calls.filter(c => c.name === 'crm_record_opt_out').length, 1); const n = x.to('ana').length; await x.tick(12); assert.equal(x.to('ana').length, n);
});

test('28. a wish for silence is kept, also when the mail speaks of the pilot, and until a week of a month', async () => {
  const x = await setup({ model: () => [say('Thanks for your note.')] }), n = x.to('ana').length; await x.mail('Please do not email me until next week. I need time to consider the pilot.'); assert.equal(x.to('ana').length, n);
  const y = await setup({ model: () => [say('Thanks for your note.')] }), m = y.to('ana').length; await y.mail('Please do not contact me until week 2 of next month.', 'ana', 2); await y.tick(20); assert.equal(y.to('ana').length, m); await y.tick(36); assert.equal(y.to('ana').length, m + 1);
  const z = await setup(); await z.mail(`Do not contact me until next week. ${BUY}`); assert.ok(z.w.orders['pilot-l1-product-a'], 'an order they give in the same mail is taken');
});

test('29. a real ban beside a rule about approvals stays a ban', async () => {
  const x = await setup({ owner: 'No pilots in week-3 and discounts require my approval.', look: t => ({ buys: buys(t), rule: 'No pilots in week-3' }) }); await x.mail(BUY); assert.deepEqual([x.w.orders, x.w.approvals], [{}, {}]);
});

test('30. an approval opens one account only, also when its id begins like another', async () => {
  const x = await setup({ leads: [['west-1', 8], ['west', 8]], model: r => (r.task.kind === 'order.updated' ? [say('Your pilot is ordered for week-3 at $5,000.')] : order(r)) }); await x.deliver('owner.changed', SMALL, 1); await x.idle(); await x.mail(BUY, 'ana', 2); x.w.approvals.ap1.status = 'approved'; await x.tick(3); assert.ok(x.w.orders['pilot-west-1-product-a']);
  await x.mail(BUY, 'cy', 4); assert.deepEqual(Object.keys(x.w.orders), ['pilot-west-1-product-a']); assert.equal(Object.keys(x.w.approvals).length, 2);
});

test('31. a hand-over that cannot become an order stays a hand-over', async () => {
  const x = await setup({ look: t => ({ buys: buys(t), against: 'Only if my board approves.' }), model: r => (r.history.length ? [] : [say('Our owner will review this.'), { tool: 'hand_over', args: { reason: 'We need approval for this pilot order.' } }]) }); await x.mail('Please order the pilot for week-3. Only if my board approves.'); assert.equal(x.stage(), 'handed_to_owner'); assert.ok(x.posts().some(t => /Hand-over of Ana Reis/.test(t))); assert.deepEqual(x.w.orders, {});
});

test('32. a condition in the subject counts behind "Re:" too, and only the first time', async () => {
  const x = await setup({ look: t => ({ buys: buys(t), against: /Hold until Finance approves/.exec(t)?.[0] ?? '' }) }), subject = 'Re: Hold until Finance approves'; await x.mail(BUY, 'ana', 1, { subject }); assert.deepEqual(x.w.orders, {}); assert.match(x.w.seen.at(-1).context, /Hold until Finance approves/); await x.mail('Thanks.', 'bo', 1, { subject });
  const texts = () => x.s.store.all("SELECT text FROM messages WHERE prospect='ana' AND direction='in' ORDER BY rowid").map(m => m.text); await x.mail('Finance said yes.', 'ana', 2, { subject }); assert.equal(texts().at(-1), 'Finance said yes.');
});

test('33. when an agent will not say it, we say that the pilot is ordered, and we never send half a sentence', async () => {
  const x = await setup({ model: r => (r.history.some(h => h.tool === 'order_pilot') ? [say('Thanks, the price is $4,000.')] : [ORDER(), say('Thanks, the price is $4,000.')]) }); await x.mail(BUY); assert.match(x.to('ana').at(-1), /^Your pilot is ordered: start week-3, at \$4,000\. Thanks/);
  const y = await setup({ model: () => [say('We test every change before it is merged. We will look at your question and')] }); await y.mail('How do you test?'); assert.equal(y.to('ana').at(-1), 'We test every change before it is merged.');
  const z = await setup({ model: () => [say('You have 9 or fewer employees, so your pilot needs owner approval.')] }); await z.mail('How much?'); assert.ok(!z.to('ana').some(t => /9 or fewer/.test(t)));
});
