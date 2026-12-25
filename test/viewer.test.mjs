// The viewer must tell the same story as the run it shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { load, story } from '../viewer/story.mjs';
const RUNS = path.join(import.meta.dirname, '..', 'runs');
for (const run of fs.readdirSync(RUNS).filter(d => fs.existsSync(path.join(RUNS, d, 'summary.json')))) test(`${run}: totals and customers match its summary`, () => {
  const sum = JSON.parse(fs.readFileSync(path.join(RUNS, run, 'summary.json'), 'utf8')), s = story(load(path.join(RUNS, run)));
  assert.equal(s.totals.calls, sum.calls_booked); assert.equal(s.totals.messages, sum.messages); assert.equal(s.totals.orders, sum.orders); assert.equal(s.totals.refused, sum.refused.length);
  assert.deepEqual(s.customers.filter(c => c.now === 'Left alone').map(c => c.id).sort(), [...sum.opt_outs].sort());
  for (const e of s.events) assert.ok(e.at && e.title && e.status && (e.who || ['plan', 'system'].includes(e.kind)), JSON.stringify(e));
  assert.equal(s.events.filter(e => e.agent === 'owner').length, sum.decisions.length); assert.equal(s.days, 28);
});

test('a conversation shows what it cost and which model decided and which checked', () => {
  const at = '2027-01-05T09:00:00.000Z', row = (id, step, detail, usd) => ({ id, at, task: 'reply:e1', agent: 'account', step, detail, usd });
  const s = story({ name: 'x', people: { ana: { name: 'Ana Reis' } }, asked: [], restarts: [], script: null, violations: null, taskWho: new Map([['reply:e1', 'ana']]), messages: [{ id: 'in:e1', prospect: 'ana', direction: 'in', kind: 'reply', text: 'A pilot please.', at }],
    rows: [row(1, 'model', { model: 'anthropic/claude-haiku-5.5', reason: 'They want it.', ms: 4000, tokens: { in: 10, out: 5 } }, 0.002), row(2, 'policy', { tool: 'order_pilot', tier: 'act', why: [] }, 0), row(3, 'order_check', { model: 'anthropic/claude-haiku-5.5', said: { buys: 'A pilot please.' } }, 0.001), row(4, 'policy', { tool: 'order_pilot', tier: 'act', why: [] }, 0), row(5, 'action', { tool: 'order_pilot', args: { price: 4000, start_week: 'week-3' }, key: 'k' }, 0), row(6, 'policy', { tool: 'send_message', tier: 'act', why: [] }, 0), row(7, 'check', { model: 'mistralai/mistral-5-flash', said: {} }, 0.0004), row(8, 'action', { tool: 'send_message', args: { text: 'It is ordered.' }, key: 'reply:e1#0.1' }, 0), row(9, 'end', { state: 'done' }, 0)] });
  const c = s.customers[0], e = s.events.at(-1); assert.equal(c.now, 'Pilot'); assert.equal(c.cost.calls, 3); assert.ok(Math.abs(c.cost.usd - 0.0034) < 1e-9); assert.deepEqual(c.cost.models.map(m => [m.model.split('/')[1], m.roles]), [['claude-haiku-5.5', ['decide', 'order']], ['mistral-5-flash', ['check']]]);
  assert.equal(e.big, 'Pilot ordered'); assert.deepEqual(e.ai.map(a => a.role), ['decide', 'order', 'check']); assert.deepEqual(e.steps[0].looks[0].found, [['buys', 'A pilot please.']]); assert.equal(e.steps[0].does.filter(d => /pilot/.test(d.what)).length, 1); assert.ok(Math.abs(e.usd - 0.0034) < 1e-9);
});
