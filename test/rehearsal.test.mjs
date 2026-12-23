// The front door as a real process, a market behind MCP, and a kill -9 on day 4.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rehearse } from '../market/rehearsal.mjs';
test('five days through the front door keep the rules, through a killed process', async () => {
  const { summary: s, market } = await rehearse({ out: fs.mkdtempSync(path.join(os.tmpdir(), 'reh-')), days: 5, scripted: true });
  assert.deepEqual(s.violations, []); assert.equal(s.restarts.length, 1); assert.equal(s.repeats_absorbed, 1); assert.deepEqual(s.errors, []);
  assert.ok(s.messages > 20); assert.ok(s.calls_booked >= 1); assert.equal(new Set(market.log.mail.map(m => m.key)).size, market.log.mail.length);
});
