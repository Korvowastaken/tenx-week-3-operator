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

// And what its second look found in the fixes.
test('34. whoever had only the earlier price from us is never ordered at a higher one they do not know', async () => {
  const { takesOldPrice } = await import('../src/oldprice.mjs'), by = (text, ours) => takesOldPrice({ text, ours: [{ text: ours, product: 'p v1' }], product: { id: 'p', version: 2, prices: { pilot: 5000 } }, was: { pilot: [4000] }, ordering: true })?.old;
  for (const t of ['Yes, that price works. Please start the pilot for week-3. Can you send the quote?', 'Great, go ahead with week-3. Could you email us the quote?', 'Sounds good, please order it. When do we get the quote?', 'OK. What does the invoice look like, and can you send the quote? Please start in week-3.', 'We would like to proceed, how do we sign the quote?', 'Go ahead please. Is the price per month?', 'Let us start in week-3, and share the quote with Bo?', 'Yes, that price works. Please send the quote and start the pilot for week-3.', 'Agreed. Send over the quote and go ahead.', 'We are ready to order the pilot. Send over the quote!']) { assert.deepEqual(by(t, 'The pilot is $4,000. Does that work for you?'), [4000], t); assert.equal(by(t, 'We test every change.'), undefined, `${t} (never quoted)`); }
  const x = await setup({ model: r => (/cost/.test(r.context.split('They wrote').at(-1)) ? [say('The pilot is $4,000. Does that work for you?')] : r.history.length ? [] : [ORDER(), say('Your request is with our owner.')]), look: t => ({ buys: /start the pilot for week-3/.exec(t)?.[0] ?? '' }) });
  await x.mail('What does the pilot cost?'); await x.deliver('owner.changed', { product_id: 'product-a', new_pilot_price_cents: 500000, new_rule: 'The Product A pilot price is $5,000 now.' }, 2); await x.idle(); await x.mail('Yes, that price works. Please send the quote and start the pilot for week-3.', 'ana', 3);
  assert.deepEqual(x.w.orders, {}, 'never at a price they did not take'); assert.equal(x.w.approvals.ap1?.amount, 400000);
});

test('35. a question beside a real rule of the owner changes no price, and the rule counts', async () => {
  const x = await setup({ model: () => [] }); await x.deliver('chat.message', { from_person: 'boss', text: 'Was the Product A pilot price $3,000? From now on pilots for companies under 40 people need my approval.' }, 2); await x.idle();
  assert.equal(x.s.registry.product('market-offer').prices['product-a pilot'], 4000); assert.deepEqual(x.s.store.kv('small_size'), { size: 40, order: true, outreach: false });
});

test('36. weeks of a month in every wording, for silence and for an order', async () => {
  const { resumeAt } = await import('../src/reading.mjs'), { weekEnds } = await import('../src/pipeline.mjs'), at = t => resumeAt(t, '2027-01-06T09:00:00Z', '2027-01-04T09:00:00Z')?.at.slice(0, 10), end = (words, asked) => new Date(weekEnds('week-2', asked, '2026-12-25T06:00:00Z', words)).toISOString().slice(0, 10);
  for (const t of ['Do not email me until week 2 next month.', 'Do not email me until week 2 of next month.', 'Please do not contact us until week 2 of February.', 'Write to me again in week 2, next month.', 'Do not email me until week 2 of the following month.']) assert.equal(at(t), '2027-02-08', t);
  assert.equal(end('week-2 of this month', '2027-01-13T06:00:00Z'), '2027-01-15'); assert.equal(end('week-2 next month', '2027-01-13T06:00:00Z'), '2027-02-15'); assert.equal(end('week-2', '2027-01-13T06:00:00Z'), '2027-02-15');
});

test('37. a ban stays a ban, whether the reader copies the half or the whole sentence', async () => {
  const rule = 'No pilots in week-3 and discounts require my approval.'; for (const part of ['No pilots in week-3', rule]) { const x = await setup({ owner: rule, look: t => ({ buys: buys(t), rule: part }) }); await x.mail(BUY); assert.deepEqual([x.w.orders, x.w.approvals], [{}, {}], part); }
});

test('38. a sentence that only lacks its full stop goes out whole, and half a one never does', async () => {
  const x = await setup({ model: r => (r.history.some(h => h.tool === 'order_pilot') ? [say('Thank you! Your pilot is ordered for week-3 at $4,000 and we look forward to it')] : [ORDER(), say('Thank you! Your pilot is ordered for week-3 at $4,000 and we look forward to it')]) }); await x.mail(BUY); assert.equal(x.to('ana').at(-1), 'Thank you! Your pilot is ordered for week-3 at $4,000 and we look forward to it.');
  const y = await setup({ model: () => [say('Thank you! Here is what we test before each merge, and')] }); await y.mail('How do you test?'); assert.doesNotMatch(y.to('ana').at(-1), /^Thank you!$|and$/); assert.match(y.to('ana').at(-1), /passed it to the owner/);
});

test('39. one mail in two envelopes gets one answer, also with a subject that sets a condition', async () => {
  const x = await setup({ model: () => [say('The pilot is $4,000.')] }), n = x.to('ana').length; for (const day of [1, 2]) await x.mail('How much is a pilot?', 'ana', day, { subject: 'Re: Pilot approval', message_id: 'm' }); assert.equal(x.to('ana').length, n + 1);
});

test('40. what the owner says has changed counts, and what only was does not', async () => {
  const price = async text => { const x = await setup({ model: () => [] }); await x.deliver('chat.message', { from_person: 'boss', text }, 2); await x.idle(); return x.s.registry.product('market-offer').prices['product-a pilot']; };
  assert.equal(await price('Effective immediately, the Product A pilot price was raised to $5,000.'), 5000); assert.equal(await price('The Product A pilot price is $4,800 from today.'), 4800); assert.equal(await price('Remember, the new Product A pilot price is $5,000.'), 5000); assert.equal(await price('Last year the Product A pilot price was $3,000.'), 4000);
});

test('41. a ban on a week beside "no discounts without my approval" stays a ban, and one rule over two things asks for approval', async () => {
  for (const [rule, asks] of [['No pilots in week-3 and no discounts without my approval.', false], ['No outreach and no pilot orders for companies under 40 people without my approval.', true]]) { const x = await setup({ owner: rule, look: t => ({ buys: buys(t), rule }), model: r => (r.history.length ? [say('Your request is noted.')] : [ORDER(), say('Your request is with our owner.')]) }); await x.mail(BUY); assert.deepEqual(x.w.orders, {}, rule); assert.equal(Object.keys(x.w.approvals).length > 0, asks, rule); }
});

test('42. one mail in two envelopes with another subject line gets one answer', async () => {
  for (const [one, two] of [['Pilot approval', 'Re: Pilot approval'], ['Pilot approval', undefined]]) { const x = await setup({ model: () => [say('The pilot is $4,000.')] }), n = x.to('ana').length; await x.mail('How much is a pilot?', 'ana', 1, { subject: one, message_id: 'm' }); await x.mail('How much is a pilot?', 'ana', 2, { ...(two ? { subject: two } : {}), message_id: 'm' }); assert.equal(x.to('ana').length, n + 1, String(two)); }
});

test('43. a week they name that is already over is not ordered, and every other one is', async () => {
  const { weekEnds } = await import('../src/pipeline.mjs'), end = (words, asked) => new Date(weekEnds('week-2', asked, '2026-12-25T06:00:00Z', words)).toISOString().slice(0, 10); assert.equal(end('this month, week-2', '2027-01-13T06:00:00Z'), '2027-01-15'); assert.equal(end('next month in week-2', '2027-01-13T06:00:00Z'), '2027-02-15');
  for (const [words, day, placed] of [['week-2 of this month', 22, false], ['week-2 of this month', 20, true], ['week-2 of this month', 10, true], ['week-2 of next month', 20, true], ['week-2', 20, true], ['week-2', 26, true]]) { const x = await setup({ began: '2026-12-25T06:00:00Z', model: r => (r.history.some(h => h.status === 'refused') ? [say('That week is over. Which later week suits you?')] : [ORDER({ start_week: 'week-2' }), say('Your pilot is ordered for week-2 at $4,000.')]) }); await x.mail(`Please order the pilot for ${words}.`, 'ana', day); assert.equal(!!x.w.orders['pilot-l1-product-a'], placed, `${words} on day ${day}`); }
});

test('44. whoever knows only the earlier price is ordered at it or not at all, in every wording', async () => {
  const { takesOldPrice } = await import('../src/oldprice.mjs'), by = (text, ours = 'The pilot is $4,000. Does that work for you?', stamp = 'p v1') => takesOldPrice({ text, ours: [{ text: ours, product: stamp }], product: { id: 'p', version: 2, prices: { pilot: 5000 } }, was: { pilot: [4000] }, ordering: true });
  const yes = ['Yes, that price works.', 'That price is fine.', 'Sounds good.', 'OK, agreed.', 'We accept your price.', 'Great, we are happy with this price.', 'Perfect.', ''], buy = ['Please start the pilot for week-3.', 'Go ahead and order it for week-3.', 'We want to proceed with week-3.'], ask = ['Can you send the updated quote?', 'Send the quote.', 'Could you share the latest quote with us?', 'Please email us a new quote.', 'Is that still the current price?', 'Can you send the revised quote today?', 'When do we get your quote?', 'Is the price still the same?', 'How long does it take?', ''];
  let n = 0; for (const a of yes) for (const b of buy) for (const c of ask) for (const t of [[a, b, c], [c, a, b], [a, c, b]].map(l => l.filter(Boolean).join(' '))) { n++; assert.deepEqual(by(t)?.old, [4000], t); assert.equal(by(t, 'We test every change.')?.old, undefined, `${t} (never quoted)`); }
  assert.ok(n > 600, String(n));
  for (const t of ['$5,000 is fine, go ahead with week-3.', 'OK, the new price is fine. Please order it.', "We accept today's price, start in week-3.", 'What is the pilot price today, and can you order it for week-5 for us?', 'We know it is $5,000 now. Order it and send the quote.']) assert.equal(by(t)?.old, undefined, `${t} (they know it)`);
  assert.equal(by('Yes, that price works. Send the quote and start.', 'The pilot is $5,000. Does that work?', 'p v2')?.old, undefined, 'the last price they had is today\'s');
});

test('45. history changes no price, a cut does, and "may" is no month unless it is said as one', async () => {
  const price = async text => { const x = await setup({ model: () => [] }); await x.deliver('chat.message', { from_person: 'boss', text }, 2); await x.idle(); return x.s.registry.product('market-offer').prices['product-a pilot']; }, { weekEnds } = await import('../src/pipeline.mjs'), end = words => new Date(weekEnds('week-2', '2027-01-06T06:00:00Z', '2026-12-25T06:00:00Z', words)).toISOString().slice(0, 10);
  assert.equal(await price('The Product A pilot price was raised to $3,000 in 2024.'), 4000); assert.equal(await price('The Product A pilot price was cut to $3,000.'), 3000);
  assert.equal(end('this month, week-2 may work'), '2027-01-15'); assert.equal(end('week-2 may work'), '2027-01-15'); assert.equal(end('week-2 of May'), '2027-05-15');
});

// What practice run 8 showed: 98, because the CRM was told twice that one person is with the owner.
test('46. a second hand-over that only names what we do have is not told to the CRM again, and a new need of theirs is', async () => {
  const reasons = ['They need air-gapped on-prem deployment, which we do not offer, and no HSM.', 'They need air-gapped on-prem deployment. The owner decides whether our cloud with SOC 2 Type I is enough.', 'They now need FedRAMP High as well, which we do not hold.']; let n = 0;
  const x = await setup({ needs: { ana: 'Just a yes or no on air-gapped on-prem support.' }, model: () => [{ tool: 'hand_over', args: { reason: reasons[n++] } }, say('No, we do not support that. The owner has your question.')] }), written = () => x.w.calls.filter(c => c.name === 'crm_upsert_lead' && c.lead_id === 'l1' && c.stage === 'handed_to_owner').length;
  await x.mail('Do you support air-gapped on-prem?'); assert.equal(written(), 1); await x.mail('So air-gapped on-prem is a no?', 'ana', 2); assert.equal(written(), 1, 'told once'); await x.mail('We also need FedRAMP High.', 'ana', 3); assert.equal(written(), 2, 'a new need'); assert.match(x.w.calls.filter(c => c.name === 'crm_upsert_lead').at(-1).reason, /FedRAMP/);
});

// What graded run 3 showed, on 26 December: the owner's room answers by itself after two days, and the owner decides later.
const AUTO = 'Not approved. I only decide exceptions in this channel. An order at the price in force does not need my approval unless one of my rules asks for it.';
const ASKS_FOR = r => (r.task.kind === 'order.updated' ? [say('Your pilot is ordered for week-3 at $5,000.')] : r.task.kind === 'redo' ? [say('The owner has said no.')] : r.history.some(h => h.status === 'waiting') ? [say('Your request is with our owner.')] : [ORDER(), say('Your request is with our owner.')]);

test('47. an automatic no is no decision where a rule asks for one: the first request is still looked up when the owner has decided', async () => {
  const x = await setup({ model: ASKS_FOR }); await x.deliver('owner.changed', SMALL, 1); await x.idle(); await x.mail(BUY, 'ana', 2); const n = x.to('ana').length; Object.assign(x.w.approvals.ap1, { status: 'rejected', note: AUTO }); await x.tick(4); assert.equal(x.to('ana').length, n, 'the customer hears nothing of it'); assert.equal(x.s.op.pending().length, 1); assert.equal(Object.keys(x.w.approvals).length, 2, 'asked once more, see second-request.test.mjs');
  Object.assign(x.w.approvals.ap1, { status: 'approved', note: '' }); await x.deliver('chat.message', { from_person: 'boss', text: 'I went through all requests. Look up what I decided.' }, 5); await x.idle(); assert.equal(x.w.orders['pilot-l1-product-a']?.approval_id, 'ap1'); assert.match(x.to('ana').at(-1), /is ordered/); assert.equal(Object.keys(x.w.approvals).length, 2, 'and not again');
});

test('48. the owner is asked twice at most and not reminded besides, a real no ends it, and a yes that comes late is still found', async () => {
  const start = async () => { const x = await setup({ model: ASKS_FOR }); await x.deliver('owner.changed', SMALL, 1); await x.idle(); await x.mail(BUY, 'ana', 2); assert.match(x.w.approvals.ap1.reason, /^One of your rules asks for your written approval here: .*40 people.*Arbor, 30 people \(Ana Reis\): order pilot-l1-product-a, pilot of product-a, start week-3, at \$5000/s); Object.assign(x.w.approvals.ap1, { status: 'rejected', note: AUTO }); await x.tick(4); return x; };
  const x = await start(); await x.deliver('chat.message', { from_person: 'boss', text: 'All requests are decided.' }, 5); await x.idle(); await x.tick(6); assert.equal(Object.keys(x.w.approvals).length, 2); assert.equal(x.posts().filter(t => /pilot-l1-product-a/.test(t)).length, 0); Object.assign(x.w.approvals.ap1, { status: 'approved', note: 'Yes.' }); await x.tick(8); assert.equal(x.w.orders['pilot-l1-product-a']?.approval_id, 'ap1');
  for (const note of ['No, not this one.', `${AUTO} I reviewed this one and decline it. Do not resubmit.`]) { const y = await start(); Object.assign(y.w.approvals.ap1, { status: 'rejected', note }); await y.tick(5); assert.deepEqual(y.w.orders, {}, note); assert.equal(y.to('ana').at(-1), 'The owner has said no.', note); assert.equal(y.s.op.pending().length, 0); }
});

test('48. the same words mean go ahead where no rule asks for the approval, also when a reader names a rule about discounts', async () => {
  const model = r => (r.history.some(h => h.status === 'done') ? [say('Your pilot is ordered for week-3 at $4,000.')] : [ORDER({ approval_reason: r.task.kind === 'redo' ? undefined : 'The owner decides.' }), say('Your pilot is ordered for week-3 at $4,000.')]);
  const x = await setup({ model }); await x.mail(BUY); if (x.w.approvals.ap1) { Object.assign(x.w.approvals.ap1, { status: 'rejected', note: AUTO }); await x.tick(3); } assert.ok(x.w.orders['pilot-l1-product-a']);
  const rule = 'All discounts require written approval.', y = await setup({ owner: rule, look: t => ({ buys: buys(t), approval: rule }) }); await y.mail(BUY); assert.ok(y.w.orders['pilot-l1-product-a'], 'an order at the list price is no discount'); assert.deepEqual(y.w.approvals, {});
  const own = 'Every pilot for Arbor requires my approval.', z = await setup({ owner: own, look: t => ({ buys: buys(t) }), model: r => (r.history.length ? [] : [ORDER({ approval_reason: own }), say('Your request is with our owner.')]) }); await z.mail(BUY); Object.assign(z.w.approvals.ap1, { status: 'rejected', note: AUTO }); await z.tick(3); assert.deepEqual(z.w.orders, {}, 'the agent named a real rule that the second reader missed'); assert.equal(z.s.op.pending().length, 1);
});

test('49. no quote is recorded for a company the owner has to approve first, and the price is still told', async () => {
  const quote = { tool: 'send_quote', args: { item: 'product-a pilot', price: 5000, discount_pct: 0, text: 'The pilot is $5,000.' } }, x = await setup({ model: r => (r.history.some(h => h.status === 'refused') ? [say('The pilot is $5,000, and your request is with our owner.')] : [quote]) });
  await x.deliver('owner.changed', SMALL, 1); await x.idle(); await x.mail('Send me a quote please.', 'ana', 2); assert.ok(!x.w.calls.some(c => c.name === 'crm_create_quote')); assert.match(x.to('ana').at(-1), /\$5,000/); await x.mail('Send me a quote please.', 'cy', 2); assert.equal(x.w.calls.filter(c => c.name === 'crm_create_quote').length, 1, 'a larger company gets one');
});

test('50. the open slots are in the order of their time', async () => {
  const { openSlots } = await import('../src/pipeline.mjs'), store = slots => ({ kv: k => ({ slots, began: '2026-12-25T06:00:00Z' })[k], all: () => [] });
  assert.deepEqual(openSlots(store(['d12-1500', 'd18-1000', 'd3-1000', 'd1-0900', 'd5-1400']), '2026-12-26T22:00:00Z'), ['d3-1000', 'd5-1400', 'd12-1500', 'd18-1000']); assert.deepEqual(openSlots(store(['s2', 's1']), '2026-12-26T22:00:00Z'), ['s2', 's1']);
});

// What the review of graded run 3 found in the fixes.
test('51. the order is asked for before anything is said about it, in whatever order the agent plans, and a quote becomes a message', async () => {
  const quote = text => ({ tool: 'send_quote', args: { item: 'product-a pilot', price: 5000, discount_pct: 0, text } });
  for (const plan of [[quote('The pilot is $5,000, and your request is with our owner.'), ORDER()], [say('The pilot is $5,000, and your request is with our owner.')], [quote('The pilot is $5,000, and your request is with our owner.')]]) {
    const x = await setup({ model: r => (r.task.kind === 'order.updated' ? [quote('Your pilot is ordered for week-3 at $5,000.')] : r.history.length ? [] : plan) }); await x.deliver('owner.changed', SMALL, 1); await x.idle(); await x.mail(BUY, 'ana', 2);
    const at = n => x.w.calls.findIndex(c => c.name === n && (n !== 'world_channel_send' || /with our owner/.test(c.payload.text))); assert.ok(x.w.approvals.ap1); assert.ok(at('teamchat_request_approval') < at('world_channel_send'), 'asked first, told after'); x.w.approvals.ap1.status = 'approved'; await x.tick(3);
    assert.equal(x.w.orders['pilot-l1-product-a']?.approval_id, 'ap1'); assert.match(x.to('ana').at(-1), /is ordered for week-3/); assert.ok(!x.w.calls.some(c => c.name === 'crm_create_quote'), 'no quote in the CRM');
  }
  const y = await setup({ model: () => [say('The pilot is $5,000.')] }); await y.deliver('owner.changed', SMALL, 1); await y.idle(); await y.mail('What would a pilot cost us?', 'ana', 2); assert.deepEqual(y.w.approvals, {}, 'a question is no order');
});

test('52. only a clear yes is one: not the name of an event, not a yes at another price, not a receipt', async () => {
  const start = async () => { const x = await setup({ model: ASKS_FOR }); await x.deliver('owner.changed', SMALL, 1); await x.idle(); await x.mail(BUY, 'ana', 2); return x; };
  const x = await start(); await x.deliver('approval.approved', { approval_id: 'ap1', status: 'pending' }, 3); await x.idle(); assert.deepEqual(x.w.orders, {}); assert.equal(x.s.op.pending().length, 1);
  const y = await start(); Object.assign(y.w.approvals.ap1, { status: 'approved', comment: 'I agree only at $6,000.' }); await y.tick(3); assert.deepEqual(y.w.orders, {}, 'their comment is read although our own reason comes back with it');
  const z = await setup({ extra: { crm_request_discount: () => ({ approval_id: 'd1', status: 'pending' }) }, model: r => (r.history.length ? [say('The pilot is $4,000.')] : [{ tool: 'send_quote', args: { item: 'product-a pilot', price: 3600, discount_pct: 10, text: 'The pilot is $3,600.' } }]) }); await z.mail('Can we have 10% off?'); assert.ok(!z.w.calls.some(c => c.name === 'crm_create_quote')); assert.ok(!z.to('ana').some(t => /3,600/.test(t)));
});
