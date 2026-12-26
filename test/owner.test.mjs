import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../src/store.mjs';
import { openMemory } from '../src/memory.mjs';
const ROOT = path.join(import.meta.dirname, '..');

test('the owner can have a person forgotten: their words go, the opt-out and everyone else stay', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-')), dir = path.join(home, 'sessions', 'run-1'), secret = path.join(home, 'secret'), at = '2026-12-01T09:00:00.000Z';
  fs.mkdirSync(dir, { recursive: true }); fs.cpSync(path.join(ROOT, 'registry'), path.join(dir, 'registry'), { recursive: true }); fs.writeFileSync(secret, 'x');
  const desk = openStore(path.join(home, 'desk.db')); desk.kv('current', 'run-1'); desk.close();
  const file = path.join(dir, 'operator.db'), store = openStore(file), m = openMemory(store);
  for (const [who, budget] of [['ines', '2000'], ['tomas', '900']]) { m.write({ scope: 'prospect', subject: who, key: 'budget', value: budget, source: 'reply', at }); store.run("INSERT INTO messages VALUES(?,?,'in','reply',?,NULL,?)", `m-${who}`, who, `I have ${budget}`, at); }
  m.write({ scope: 'prospect', subject: 'ines', key: 'opted_out', value: 'yes', source: 'reply', at }); store.close();
  const run = (...a) => spawnSync(process.execPath, ['--no-warnings', path.join(ROOT, 'src/owner.mjs'), ...a], { encoding: 'utf8', env: { ...process.env, OPERATOR_HOME: home, OPERATOR_SECRET_FILE: secret } });
  assert.notEqual(run('forget', 'nobody').status, 0); assert.notEqual(run('forget').status, 0);
  assert.match(run('forget', 'ines').stdout, /ines is forgotten/);
  const after = openStore(file), left = openMemory(after);
  assert.equal(left.optedOut('ines'), true); assert.deepEqual(left.list('prospect', 'ines').map(e => e.key), ['opted_out']); assert.equal(after.get("SELECT text FROM messages WHERE id='m-ines'").text, '');
  assert.equal(left.now('prospect', 'tomas', 'budget').value, '900'); assert.equal(after.get("SELECT text FROM messages WHERE id='m-tomas'").text, 'I have 900'); after.close();
});
