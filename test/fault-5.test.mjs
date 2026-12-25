// Lost answers. For every write: the world did it and the answer was lost, it never arrived, the look-up fails too, the
// process dies on either side of the call, and the price, the slot or the customer's mind changes before the next try.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { BOOK, FAULTS, ORDER, QUOTE, no, say, seller, setup, until, wait } from './fault-5.world.mjs';
import { worldClient } from '../src/frontdoor/world.mjs';

test('an answer that may have arrived before the price changed is followed by one at the new price, not by silence', async () => {
  await Promise.all(['world_channel_send', 'crm_create_quote'].flatMap(tool => (tool === 'crm_create_quote' ? ['down', 'die after'] : FAULTS).map(fault => [tool, fault])).map(async ([tool, fault]) => {
    const x = await setup({ model: r => [QUOTE(/pilot: USD 4500/.test(r.context) ? 4500 : 4000)] }), life = x.w.life; x.w.fault[tool] = fault; const m = x.mail('What does it cost?');
    if (fault.startsWith('die')) { await x.dead(life); await m; x.w.fault = {}; const f = path.join(x.s().dir, 'registry/products/market-offer.yaml'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/pilot: 4000/, 'pilot: 4500').replace(/^version: 1$/m, 'version: 2')); x.restart(); }
    else { await until(() => x.tries(tool).length > 0); await m; await x.change(450000); x.w.fault = {}; }
    await x.done(); await x.tick(); await x.done(); const sent = x.sent(), what = `${tool}, ${fault}: ${sent}`;
    assert.equal(sent.at(-1), 'The pilot is $4500.', what); assert.equal(sent.length, tool === 'world_channel_send' && ['lost', 'die after'].includes(fault) ? 2 : 1, what); assert.equal(x.w.stages.l1, 'proposal_sent', what);
  }));
});

test('they answer to a message whose fate we do not know: the agent sees it, and the price in it counts as given', async () => {
  let seen = ''; const x = await setup({ model: (r, last) => { if (/works/.test(last)) { seen = r.context; return r.history.length ? [say('The owner decides on it.')] : [ORDER()]; } return [say('The pilot is $4,000.')]; } });
  x.w.fault.world_channel_send = 'lost'; await x.mail('What does it cost?'); x.w.fault.world_channel_send = a => (/4,000/.test(a.payload.text) ? 'down' : null); await x.change(450000); await x.mail('That works, please order it.', 'ana', 3); x.w.fault = {}; await x.done();
  assert.match(seen, /The pilot is \$4,000/); assert.deepEqual(x.w.orders, {}, 'not at a price they never agreed to'); assert.equal(x.w.approvals.ap1.amount, 400000);
});

test('a second order while the first is in doubt asks what became of the first', async () => {
  await Promise.all(['lost', 'down'].map(async fault => {
    const x = await setup({ model: (r, last) => (r.history.some(h => h.status === 'refused') ? [say('Your pilot is ordered at $4,000.')] : r.history.length ? [] : [ORDER(/week-5/.test(last) ? { start_week: 'week-5' } : {}), say(`Your pilot is ordered${/week-5/.test(last) ? ' for week-5' : ''}.`)]) });
    let held = true; x.w.fault.crm_submit_delivery_order = a => (held && a.start_week === 'week-3' ? fault : null); x.w.fault.crm_get_delivery_order = () => (held ? 'down' : null);
    await x.mail('Please order the pilot for week-3.'); await until(() => x.tries('crm_submit_delivery_order').length > 0);
    // Their next mail is worked on before the first order is tried again.
    x.s().store.run("UPDATE tasks SET note='late', due='2027-01-09T00:00:00.000Z' WHERE kind='reply'"); held = false; await x.mail('Make it week-5 please, order it.', 'ana', 2); await x.done(); await x.tick(6); await x.done();
    assert.equal(x.did('crm_submit_delivery_order').length, 1, fault); assert.equal(x.w.orders['pilot-l1-product-a'].start_week, fault === 'lost' ? 'week-3' : 'week-5'); assert.equal(x.w.stages.l1, 'pilot_ordered');
    if (fault === 'lost') assert.ok(!x.sent().some(t => /week-5/.test(t)), `not told a week that was not ordered: ${x.sent()}`);
  }));
});

test('a price change between two orders of one pilot never makes two', async () => {
  await Promise.all(['lost', 'down'].map(async fault => {
    const x = await setup({ model: (r, last) => (r.history.length ? [say('Thank you.')] : [ORDER()]) }); x.w.fault.crm_submit_delivery_order = a => (a.price_cents === 400000 ? fault : null); x.w.fault.crm_get_delivery_order = 'down';
    await x.mail('Please order the pilot for week-3.'); await until(() => x.tries('crm_submit_delivery_order').length > 0); x.s().store.run("UPDATE tasks SET note='late', due='2027-01-09T00:00:00.000Z' WHERE kind='reply'");
    await x.change(450000); delete x.w.fault.crm_get_delivery_order; await x.mail('Please order the pilot at $4,500.', 'bo', 3); await x.done(); await x.tick(6); await x.done();
    assert.ok(!x.w.twice); assert.deepEqual(x.did('crm_submit_delivery_order').map(c => c.price_cents), [fault === 'lost' ? 400000 : 450000]); assert.equal(x.w.stages.l1, 'pilot_ordered');
  }));
});

test('a call that was never booked, whose slot is gone now, does not block another one', async () => {
  const x = await setup({ model: r => (r.history.length ? [BOOK('s2'), say('Your call is booked.')] : [BOOK('s1'), say('Your call is booked.')]) }); x.w.fault.calendar_book_call = 'down';
  await x.mail('Can we have a call?'); await until(() => x.tries('calendar_book_call').length > 0); x.w.slots = ['s2']; x.w.bookings.other = { lead_id: 'l9', slot: 's1' }; x.w.fault = {}; await x.done(); await x.tick(); await x.done();
  assert.deepEqual(x.did('calendar_book_call').map(b => b.slot), ['s2']); assert.deepEqual(x.sent().filter(t => !/^Thank you for your message\. I have passed it/.test(t)), ['Your call is booked.']); assert.equal(x.w.stages.l1, 'call_booked');
});

test('they ask for another time while the first booking is in doubt: one call in the end, and the message is true', async () => {
  await Promise.all(['lost', 'down'].map(async fault => {
    const x = await setup({ model: (r, last) => (r.history.some(h => h.status === 'refused') ? [say('You already have a call.')] : r.history.length ? [] : [BOOK(/later/.test(last) ? 's2' : 's1'), say(`Your call is booked${/later/.test(last) ? ', the later one' : ''}.`)]) });
    x.w.fault.calendar_book_call = a => (a.slot === 's1' ? fault : null); await x.mail('Can we have a call?'); await until(() => x.tries('calendar_book_call').length > 0); x.s().store.run("UPDATE tasks SET note='late', due='2027-01-09T00:00:00.000Z' WHERE kind='reply'");
    await x.mail('The later call please.', 'ana', 2); await x.done(); x.w.fault = {}; await x.tick(6); await x.done();
    assert.deepEqual(x.did('calendar_book_call').map(b => b.slot), [fault === 'lost' ? 's1' : 's2'], fault); assert.equal(x.sent().some(t => /later one/.test(t)), fault === 'down', String(x.sent())); assert.equal(x.w.stages.l1, 'call_booked');
  }));
});

test('an opt-out while an order is in doubt: the CRM ends at what really happened, and nobody writes', async () => {
  await Promise.all([['lost', 'pilot_ordered'], ['down', 'opted_out'], ['die after', 'pilot_ordered'], ['die before', 'opted_out']].map(async ([fault, stage]) => {
    const x = await setup({ model: seller }), life = x.w.life; x.w.fault.crm_submit_delivery_order = fault; x.w.fault.crm_get_delivery_order = 'down'; const m = x.mail('Please order the pilot for week-3.');
    if (fault.startsWith('die')) { await x.dead(life); await m; x.w.fault = { crm_get_delivery_order: 'down' }; x.restart(); } else await until(() => x.tries('crm_submit_delivery_order').length > 0);
    await x.mail('unsubscribe'); x.w.fault = {}; await x.done(); await x.tick(); await x.done();
    assert.equal(x.w.stages.l1, stage, fault); assert.deepEqual(x.sent(), [], fault); assert.equal(x.did('crm_submit_delivery_order').length, stage === 'pilot_ordered' ? 1 : 0); assert.equal(x.did('crm_record_opt_out').length, 1);
  }));
});

test('a look-up that is refused, not only down, neither repeats the order nor leaves them without an answer', async () => {
  await Promise.all([['lost', null, 1], ['down', null, 1], ['lost', 450000, 1], ['down', 450000, 0]].map(async ([fault, cents, orders]) => {
    const x = await setup({ model: r => (r.history.length ? [say('The owner looks at your order.')] : [ORDER(), say('Your pilot is ordered.')]) }), what = `${fault}, ${cents}`; x.w.fault.crm_submit_delivery_order = fault; x.w.fault.crm_get_delivery_order = no('not_permitted');
    await x.mail('Please order the pilot for week-3.'); await until(() => x.tries('crm_submit_delivery_order').length > 0); if (cents) await x.change(cents); delete x.w.fault.crm_submit_delivery_order; await x.done(); for (const d of [3, 4, 5]) { await x.tick(d); await x.done(); }
    assert.equal(x.did('crm_submit_delivery_order').length, orders, what); assert.equal(x.sent().length, 1, `${what}: ${x.sent()}`); if (cents) assert.ok(x.did('teamchat_post').some(c => /pilot-l1-product-a/.test(c.text)), `${what}: the owner is told which order to check`);
  }));
});

test('the owner\'s first change, held up by an outage, does not undo the second one in the CRM', async () => {
  const x = await setup(); x.w.fault.crm_apply_owner_policy = a => (a.min_price_cents === 450000 ? 'down' : null); await x.change(450000); await x.change(500000, 3); x.w.fault = {}; await x.done(); await x.tick(4); await x.done(); assert.equal(x.w.min, 500000);
});

test('a step that was refused stays refused when the answer after it is tried again', async () => {
  let shut = true; const x = await setup({ model: r => (r.history.length ? [say('No slot is open just now. I will come back to you.')] : [BOOK('s1'), say('Your call is booked.')]) }); x.w.fault.calendar_book_call = () => (shut ? no('slot_unavailable') : null); x.w.fault.world_channel_send = 'lost';
  await x.mail('Can we have a call?'); await until(() => x.tries('world_channel_send').length > 0); shut = false; delete x.w.fault.world_channel_send; await x.done(); await x.tick(); await x.done();
  assert.deepEqual(x.sent(), ['No slot is open just now. I will come back to you.']); assert.deepEqual(x.w.bookings, {});
});

test('a try keeps to its channel, also when they write from another one meanwhile, and an answer nobody can read counts as lost', async () => {
  const x = await setup({ model: () => [say('Hello.')] }); x.w.fault.world_channel_send = a => (a.payload.text === 'Hello.' ? 'lost' : null); await x.mail('Hi, who are you?'); await until(() => x.tries('world_channel_send').length > 0);
  await x.mail('And do you test your work?', 'ana', 2, { channel_id: 'ana_in' }); x.w.fault = {}; await x.done(); const by = {}; for (const c of x.tries('world_channel_send')) (by[c.idempotency_key] ??= new Set()).add(c.channel_id);
  assert.deepEqual(Object.values(by).map(c => [...c].join()), ['ana_email', 'ana_in']); assert.equal(x.did('world_channel_send').length, 2);
  const c = worldClient({ url: 'http://x', fetchImpl: async () => new Response('<html>', { headers: { 'content-type': 'application/json' } }) }); await assert.rejects(c.call('a', {}), e => e.outage === true && !e.undone);
});

test('a no that is not true: an order the market has is not refused to them', async () => {
  const x = await setup({ model: seller }); x.w.fault.crm_submit_delivery_order = 'done, but it says no'; await x.mail('Please order the pilot for week-3.'); await x.done();
  assert.equal(x.did('crm_submit_delivery_order').length, 1); assert.deepEqual(x.sent(), ['Your pilot is ordered at $4,000.']); assert.equal(x.w.stages.l1, 'pilot_ordered');
});

test('a no while the booking or the order is in doubt: nothing is made after it, and the owner hears of an order that was', async () => {
  const model = (r, last) => (/changed our minds/.test(last) ? [{ tool: 'set_stage', args: { stage: 'closed', reason: 'They changed their minds.' } }, say('Thank you, understood.')] : r.history.some(h => /before they said no/.test(h.why)) ? [say('The owner looks at what had gone through before.')] : seller(r, last));
  await Promise.all([['calendar_book_call', 'Can we have a call?', 'down', 'declined'], ['calendar_book_call', 'Can we have a call?', 'lost', 'declined'], ['crm_submit_delivery_order', 'Please order the pilot for week-3.', 'down', 'declined'], ['crm_submit_delivery_order', 'Please order the pilot for week-3.', 'lost', 'pilot_ordered']].map(async ([tool, text, fault, stage]) => {
    const x = await setup({ model }), what = `${tool}, ${fault}`; x.w.fault[tool] = fault; x.w.fault.calendar_list_bookings = 'down'; x.w.fault.crm_get_delivery_order = 'down'; await x.mail(text); await until(() => x.tries(tool).length > 0);
    x.s().store.run("UPDATE tasks SET note='late', due='2027-01-09T00:00:00.000Z' WHERE state='queued'"); await x.mail('We changed our minds, no thanks.', 'ana', 2); x.w.fault = {}; await x.done(); await x.tick(6); await x.done();
    assert.equal(x.w.stages.l1, stage, what); assert.equal(x.did(tool).length, fault === 'lost' ? 1 : 0, what); assert.ok(!x.sent().some(t => /is (?:ordered|booked)/.test(t)), `${what}: ${x.sent()}`); assert.equal(x.did('teamchat_post').some(c => /already placed/.test(c.text)), stage === 'pilot_ordered', what);
  }));
});

test('a stop while an answer is in doubt holds the next try, and a resume makes it once', async () => {
  const x = await setup({ model: seller }); x.w.fault.crm_submit_delivery_order = 'down'; x.w.fault.crm_get_delivery_order = 'down'; await x.mail('Please order the pilot for week-3.'); await until(() => x.tries('crm_submit_delivery_order').length > 0);
  await x.s().op.kill(); await wait(50); x.w.fault = {}; const n = x.w.tries.length; await x.tick(); await wait(100); assert.equal(x.w.tries.length, n); await x.deliver('owner.resume', {}, 4); await x.done();
  assert.equal(x.did('crm_submit_delivery_order').length, 1); assert.equal(x.sent().length, 1); assert.equal(x.w.stages.l1, 'pilot_ordered');
});

test('two people of one account order at the same moment: one order, and both hear of it', async () => {
  const x = await setup({ model: seller }); await Promise.all([x.mail('Please order the pilot for week-3.'), x.mail('Please order the pilot for week-3.', 'bo')]); await x.done();
  assert.equal(x.tries('crm_submit_delivery_order').length, 1); assert.equal(x.sent().length, 1); assert.equal(x.sent('bo').length, 1);
});
