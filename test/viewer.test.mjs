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
