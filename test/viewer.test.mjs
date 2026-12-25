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

test('every message of ours is shown, on the day it went out, also beside a request to the owner', () => {
  const day = d => `2027-01-0${d}T09:00:00.000Z`, row = (id, d, step, detail, task = 'reply:e1') => ({ id, at: day(d), task, agent: 'account', step, detail, usd: 0.001 }), model = reason => ({ model: 'anthropic/claude-haiku-5.5', reason });
  const s = story({ name: 'x', people: { ana: { name: 'Ana Reis' } }, asked: [], restarts: [], script: null, violations: null, taskWho: new Map([['reply:e1', 'ana'], ['redo:o', 'ana']]), answers: [{ who: 'ana', text: 'We want a pilot.', at: day(5) }], messages: [{ id: 'in:e1', prospect: 'ana', direction: 'in', kind: 'reply', text: 'A call and a pilot please.', at: day(5) }],
    rows: [row(1, 5, 'model', model('Both.')), row(2, 5, 'policy', { tool: 'book_call', tier: 'act' }), row(3, 5, 'action', { tool: 'book_call', args: { slot: 's1' } }), row(4, 5, 'policy', { tool: 'order_pilot', tier: 'wait', why: ['a rule'] }), row(5, 5, 'policy', { tool: 'send_message', tier: 'act' }), row(6, 5, 'action', { tool: 'send_message', args: { text: 'Your call is booked.' } }), row(7, 5, 'end', { state: 'waiting' }), row(8, 7, 'decision', { id: 'o', state: 'rejected', reason: 'No need to ask.' }),
      row(9, 7, 'model', model('Order it.'), 'redo:o'), row(10, 7, 'policy', { tool: 'order_pilot', tier: 'act' }, 'redo:o'), row(11, 7, 'action', { tool: 'order_pilot', args: { price: 4000, start_week: 'week-2' } }, 'redo:o'), { ...row(12, 8, 'owner_changed', { said: ['pilot from $4000 to $4500'] }), task: null }, row(13, 8, 'model', model('Tell them.'), 'redo:o'), row(14, 8, 'policy', { tool: 'send_message', tier: 'act' }, 'redo:o'), row(15, 8, 'action', { tool: 'send_message', args: { text: 'Your pilot is ordered.' } }, 'redo:o')] });
  assert.deepEqual(s.events.map(e => [e.at.slice(8, 10), e.kind, e.text || e.title]), [['05', 'in', 'A call and a pilot please.'], ['05', 'owner', 'Account agent asked to send 1 order'], ['05', 'call', 'Your call is booked.'], ['05', 'answer', 'We want a pilot.'], ['07', 'owner', 'The owner turned down an order'], ['07', 'note', 'Account agent ordered the pilot'], ['08', 'system', 'In force at once: pilot from $4000 to $4500.'], ['08', 'out', 'Your pilot is ordered.']]);
  assert.ok(Math.abs(s.events.reduce((n, e) => n + (e.usd || 0), 0) - 0.003) < 1e-9, 'nothing is counted twice'); assert.equal(new Set(s.events.map(e => e.k)).size, s.events.length);
});

test('the log of a run holds every message that came in, word for word, and each step once', async () => {
  const { inbox } = await import('../viewer/inbox.mjs'), at = d => `2027-01-0${d}T09:00:00.000Z`, row = (id, d, step, detail, task = 'reply:e1') => ({ id, at: at(d), task, agent: 'account', step, detail });
  const call = (event_id, d, body) => ({ tool: 'deliver', at: '2026-12-26T06:00:00Z', ms: 900, args: { event_id, kind: 'mail.received', virtual_now: at(d), payload: { from_person: 'ana', body } }, out: { status: 'handled', summary: 'worked on' } });
  const run = { name: 'r', people: { ana: { name: 'Ana Reis' } }, taskWho: new Map([['reply:e1', 'ana'], ['reply:e2', 'ana']]), answers: [{ who: 'ana', text: 'Speed.', at: at(5) }], messages: [{ direction: 'in' }, { direction: 'in' }, { direction: 'out' }], rows: [row(1, 5, 'model', { model: 'm', reason: 'She asks.' }), row(2, 5, 'action', { tool: 'send_message', args: { text: 'It is\n$4,000.' } }), row(3, 7, 'decision', { state: 'rejected', reason: 'No.' }), row(4, 7, 'policy', { tool: 'order_pilot', tier: 'never', why: ['R9 no'] }, 'reply:e2')] };
  const t = inbox(run, [{ tool: 'start_session', at: '', args: { virtual_now: at(4) }, out: {} }, call('e1', 5, 'How much?\nThanks'), call('e1', 6, 'How much?\nThanks'), call('e2', 7, 'Then order it.')]);
  assert.match(t, /> How much\?\n> Thanks/); assert.match(t, /> Then order it\./); assert.match(t, /The same event again/); assert.equal(t.split('She asks.').length, 2); assert.equal(t.split('> $4,000.').length, 2); assert.ok(t.indexOf('The owner decided') > t.indexOf('Then order it.')); assert.match(t, /our rules stopped order_pilot/); assert.match(t, /\*\*Ana Reis\*\* \(day 2\): Speed\./);
});
