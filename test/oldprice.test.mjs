// A customer accepts a price that was right when we gave it and has changed since.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/store.mjs';
import { openRegistry } from '../src/registry.mjs';
import { createOperator } from '../src/operator.mjs';
import { checkAction } from '../src/policy.mjs';
import { takesOldPrice } from '../src/oldprice.mjs';

const P = 'delivery-harness', product = { id: P, version: 2, prices: { per_change: 900, pilot: 1900 } }, v1 = text => ({ text, product: `${P} v1` }), v2 = text => ({ text, product: `${P} v2` });
const old = (text, ...ours) => takesOldPrice({ text, ours, product })?.old ?? null, Q = v1('It is EUR 480 per accepted change.');

test('taking an old price is seen by its number or by a yes to it', () => {
  for (const t of ['480 works for us', 'OK, EUR 480 it is', 'Yes, go ahead', "Let's start", 'Deal!', 'we accept €480.']) assert.deepEqual(old(t, Q), [480], t);
  assert.deepEqual(takesOldPrice({ text: '4k works', ours: [v1('The pilot is $4,000.')], product: { ...product, prices: { pilot: 4500 } } }).old, [4000]);
});

test('no false alarm: another question, a no, a price they know has changed, or one that did not change', () => {
  for (const t of ['How do you test?', "That's not going to work, sorry", 'So it went from 480 to 900?', '900 is fine', 'OK, no discount then. What is the pilot price today, and can you order it for week-5?', 'OK, the new price is fine']) assert.equal(old(t, Q), null, t);
  assert.equal(old('Yes, go ahead', Q, v2('It is EUR 900 now.')), null, 'they said yes to the new price');
  assert.equal(old('Yes, go ahead', v1('The pilot is EUR 1900.')), null); assert.equal(old('480 works'), null, 'we never said it');
  assert.equal(old('456 works', v2('EUR 456 per change')), null, 'a discount given at the price in force');
});

test('asking us to send the quote is no wish for an earlier price, and neither is a price nobody ever gave them', () => {
  const was = { pilot: [1700] }, by = (text, ...ours) => takesOldPrice({ text, ours, product, was, ordering: true })?.old ?? null, note = v1('We test every change.'), told = v1('The pilot is EUR 1700.');
  for (const t of ["We are ready to order the pilot. Email us the quote so that we can begin!", 'Can you send the quote and get us going?', 'Please email us your quote, we want to start in week 2.', 'The quote is fine, go ahead.']) assert.equal(by(t, note), null, t);
  for (const t of ['The quote is fine, go ahead.', 'We accept your quote, please order.', 'Go ahead at the price you quoted.']) assert.deepEqual(by(t, told), [1700], t);
  assert.deepEqual(by('EUR 1700 works, go ahead.', note), [1700], 'a number they name still counts');
});

test('the owner is asked once, the agent is warned, and nothing is ordered on it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reg-')); fs.cpSync(path.join(import.meta.dirname, '..', 'registry'), dir, { recursive: true });
  const store = openStore(':memory:'), told = [], sent = [], asked = []; let reply = 'It is EUR 480 per accepted change.';
  const op = createOperator({ store, registry: openRegistry(dir), clock: () => '2026-12-01T09:00:00.000Z', model: async r => { asked.push(r); return { actions: [{ tool: 'send_message', args: { text: reply, template: 'answer' } }] }; },
    services: { mail: { send: async m => { sent.push(m); return { ok: true }; } }, owner: { tell: t => { told.push(t); } } } });
  let n = 0; const says = async text => { op.receive({ id: `r${++n}`, type: 'reply', prospect: 'ines', text, product: P }); await op.tick(); };
  await says('What does it cost?');
  const f = path.join(dir, 'products/delivery-harness.yaml'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('per_change: 480', 'per_change: 900').replace('version: 1', 'version: 2'));
  reply = 'The price has changed since. The owner has your message and decides.'; await says('480 works, go ahead'); await says('480 is good for us');
  const about = told.filter(t => /still hold/.test(t)); assert.equal(about.length, 1); assert.match(about[0], /EUR 480.*per_change EUR 900.*480 works/s);
  assert.match(asked.at(-1).task.note, /Do not say that either price is agreed/); assert.equal(sent.length, 3, 'the customer is still answered');
  const task = JSON.parse(store.get("SELECT input FROM tasks WHERE id='reply:r3'").input); assert.deepEqual(task.old_price, [480]);
  const v = checkAction({ action: { tool: 'order_pilot', args: { product_id: P, price: 900, order_id: 'o1', key: 'k1' } }, record: { id: 'account', tools: { order_pilot: 'wait' } }, task: { prospect: 'ines', kind: 'reply', input: task }, owner: {}, product: null, memory: op.memory, store, now: '2026-12-01T09:00:00.000Z' });
  assert.equal(v.tier, 'never'); assert.ok(v.why.some(w => /earlier price/.test(w)));
});
