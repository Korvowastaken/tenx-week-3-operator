import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.join(import.meta.dirname, '..');

test('each protection the evals take out is still in the code under that wording', () => {
  // Read as text, because importing the runner starts it.
  const list = /export const OFF = (\{[\s\S]*?\n\});/.exec(fs.readFileSync(path.join(ROOT, 'evals/run.mjs'), 'utf8'))[1], off = new Function(`return (${list})`)();
  assert.equal(Object.keys(off).length, 5);
  for (const [name, parts] of Object.entries(off)) for (const [file, from] of parts) assert.ok(fs.readFileSync(path.join(ROOT, file), 'utf8').includes(from), `${name}: not found in ${file}: ${from}`);
});
