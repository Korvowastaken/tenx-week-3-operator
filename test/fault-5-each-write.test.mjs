// Every write there is, with its answer lost, never arrived, and the process dead on either side of the call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FAULTS, ORDER, broken, say, seller, setup, until, wait } from './fault-5.world.mjs';

test('every write that is lost or cut off is made once in the end, under the same key, and the CRM shows what happened', async () => {
  const cases = [['crm_submit_delivery_order', 'Please order the pilot for week-3.', 'pilot_ordered'], ['crm_upsert_lead', 'Please order the pilot for week-3.', 'pilot_ordered'], ['calendar_book_call', 'Can we have a call?', 'call_booked'], ['crm_create_quote', 'What does it cost?', 'proposal_sent'],
    ['world_channel_send', 'What does it cost?', 'proposal_sent'], ['teamchat_post', 'We need FedRAMP High.', 'handed_to_owner'], ['crm_record_opt_out', 'unsubscribe', 'opted_out']];
  await Promise.all(cases.flatMap(([tool, text, stage]) => (/order|book|send/.test(tool) ? FAULTS : ['lost', 'die after']).map(async fault => {
    const x = await setup({ model: seller }), what = `${tool}, ${fault}`; await broken(x, tool, fault, text);
    assert.equal(x.w.stages.l1, stage, what); // When the calendar is down they hear at once that the call is not booked yet, and get its time later.
    assert.equal(x.sent().filter(t => tool !== 'calendar_book_call' || !/^Thank you for your message\. I have passed it/.test(t)).length, stage === 'opted_out' ? 0 : 1, `${what}: ${x.sent()}`); assert.ok(!x.w.twice, what);
    for (const n of ['crm_submit_delivery_order', 'calendar_book_call', 'crm_create_quote', 'crm_record_opt_out']) { assert.equal(x.did(n).length, { crm_submit_delivery_order: 'pilot_ordered', calendar_book_call: 'call_booked', crm_create_quote: 'proposal_sent', crm_record_opt_out: 'opted_out' }[n] === stage ? 1 : 0, `${what}: ${n}`); assert.ok(new Set(x.tries(n).map(c => JSON.stringify(c))).size <= 1, `${what}: every try of ${n} is the same`); }
    assert.equal(x.did('teamchat_post').filter(c => /Hand-over/.test(c.text)).length, tool === 'teamchat_post' ? 1 : 0, what);
  })));
});

test('a request for approval and the exception it allows survive every fault, and the order is placed once', async () => {
  const model = (r, last) => (r.task.kind === 'order.updated' ? [say('Your pilot is ordered at $4,000.')] : r.history.length ? [say('The owner decides on it.')] : /cost/.test(last) ? [say('The pilot is $4,000.')] : [ORDER()]);
  await Promise.all(['teamchat_request_approval', 'crm_submit_delivery_order'].flatMap(tool => (tool === 'crm_submit_delivery_order' ? [...FAULTS, 'look-up down'] : ['lost', 'die before']).map(async fault => {
    const x = await setup({ model }), what = `${tool}, ${fault}`; await x.mail('What does it cost?'); await x.idle(); await x.change(450000); await x.done();
    const one = async act => { const life = x.w.life; x.w.fault[tool] = fault === 'look-up down' ? 'lost' : fault; if (fault === 'look-up down') x.w.fault.crm_get_delivery_order = 'down'; const p = act(); if (fault.startsWith('die')) { await x.dead(life); x.w.fault = {}; x.restart(); } else { await until(() => x.tries(tool).length > 0, what); await wait(80); x.w.fault = {}; } await p.catch(() => {}); await x.done(); };
    const order = () => x.mail('$4,000 works, please order the pilot.', 'ana', 3), yes = () => { x.w.approvals.ap1.status = 'approved'; return x.tick(4); };
    if (tool === 'teamchat_request_approval') { await one(order); await yes(); } else { await order(); await x.done(); await one(yes); }
    await x.tick(5); await x.done();
    assert.equal(Object.keys(x.w.approvals).length, 1, what); assert.equal(x.did('crm_submit_delivery_order').length, 1, what); assert.equal(x.w.orders['pilot-l1-product-a'].price_cents, 400000, what); assert.equal(x.w.orders['pilot-l1-product-a'].approval_id, 'ap1', what);
    assert.equal(x.w.stages.l1, 'pilot_ordered', what); assert.equal(x.sent().filter(t => /is ordered/.test(t)).length, 1, `${what}: ${x.sent()}`);
  })));
});
