// The second OpenRouter key takes over in the same request when the first has no credit left.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openRouterModel } from '../src/llm.mjs';

const REQ = { tier: 'mid', task: { kind: 'reply' }, tools: {}, context: 'x', system: 'y', history: [] }, answer = (status, body) => ({ ok: status < 400, status, json: async () => body });
const GOOD = () => answer(200, { choices: [{ message: { content: '{"reason":"ok","actions":[]}' } }] }), no = (status, message) => () => answer(status, { error: { message } });
function setup(byKey, more = {}) {
  const used = [], switched = [], model = openRouterModel({ models: { mid: 'a' }, key: 'one', backup: 'two', onSwitch: w => switched.push(w), ...more, fetchImpl: async (_, o) => { const k = o.headers.authorization.slice(7); used.push(k); return byKey[k](); } });
  return { used, switched, ask: () => model(REQ) };
}

test('a key with no credit is replaced at once, in the same request, and stays replaced', async () => {
  for (const [status, message] of [[402, 'Insufficient credits'], [403, 'Key limit exceeded (weekly limit)'], [401, 'User not found.']]) {
    const x = setup({ one: no(status, message), two: GOOD }); assert.equal((await x.ask()).reason, 'ok', message); await x.ask(); assert.deepEqual(x.used, ['one', 'two', 'two']); assert.equal(x.switched.length, 1);
  }
});

test('several requests at the same moment switch once and all get their answer', async () => {
  const x = setup({ one: no(402, 'Insufficient credits'), two: GOOD }); assert.deepEqual((await Promise.all([x.ask(), x.ask(), x.ask()])).map(r => r.reason), ['ok', 'ok', 'ok']); assert.equal(x.switched.length, 1);
});

test('an outage or a refused text does not switch, and the first key is tried again later', async () => {
  for (const [status, message] of [[503, 'overloaded'], [429, 'slow down'], [403, 'Your input was flagged']]) { const x = setup({ one: no(status, message), two: GOOD }); await assert.rejects(x.ask()); assert.deepEqual(x.used, ['one'], message); }
  let empty = true; const x = setup({ one: () => (empty ? no(402, 'Insufficient credits')() : GOOD()), two: GOOD }, { retryKeyMs: 20 }); await x.ask(); empty = false; await new Promise(ok => setTimeout(ok, 30)); await x.ask(); assert.deepEqual(x.used, ['one', 'two', 'one']);
});

test('without a backup, or with both empty, the error is the one we know', async () => {
  await assert.rejects(setup({ one: no(402, 'Insufficient credits') }, { backup: null }).ask(), e => e.status === 402 && !e.outage); await assert.rejects(setup({ one: no(402, 'Insufficient credits'), two: no(402, 'Insufficient credits') }).ask(), e => e.status === 402);
});

test('when the second key is empty too, the first is tried again, and used if it was topped up', async () => {
  let one = no(402, 'Insufficient credits'), two = GOOD; const x = setup({ one: () => one(), two: () => two() }); await x.ask(); one = GOOD; two = no(402, 'Insufficient credits');
  assert.equal((await x.ask()).reason, 'ok'); await x.ask(); assert.deepEqual(x.used, ['one', 'two', 'two', 'one', 'one']); assert.match(x.switched.at(-1), /^back to the first key/);
});
