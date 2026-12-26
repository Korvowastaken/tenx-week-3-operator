// The live viewer sees a run while it is being written, and lets go when it ends.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startViewer } from '../viewer/server.mjs';
import { sessionNames, typeOf } from '../viewer/names.mjs';
import { openStore } from '../src/store.mjs';
import { openRegistry } from '../src/registry.mjs';
import { createOperator } from '../src/operator.mjs';
const wait = ms => new Promise(ok => setTimeout(ok, ms));
test('a session is found, updates while an agent works, and is read only', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'view-')), dir = path.join(home, 'sessions', 'market-run-1'); fs.mkdirSync(dir, { recursive: true });
  const store = openStore(path.join(dir, 'operator.db')), at = '2027-02-01T09:00:00.000Z'; let release; const thinking = new Promise(ok => { release = ok; });
  const op = createOperator({ store, registry: openRegistry(path.join(import.meta.dirname, '..', 'registry')), clock: () => at, services: { mail: { send: async () => ({}) } }, model: async () => { await thinking; return { reason: 'Answer plainly.', actions: [{ tool: 'send_message', args: { text: 'Hello', template: 'answer' } }] }; } });
  const v = await startViewer({ port: 0, home, recorded: path.join(home, 'none'), every: 40 }); t.after(() => { v.close(); v.closeAllConnections(); store.close(); });
  const url = `http://127.0.0.1:${v.address().port}`, get = async () => (await fetch(`${url}/api/run?id=session-market-run-1`)).json(), stop = new AbortController(), heard = []; t.after(() => stop.abort());
  fetch(`${url}/events`, { signal: stop.signal }).then(async r => { for await (const c of r.body) heard.push(Buffer.from(c).toString()); }).catch(() => {});
  assert.equal((await get()).events.length, 0);
  // Ids and fields the way another market might write them.
  op.receive({ id: 'evt_9f', type: 'reply', prospect: 'per_77', text: 'What does it cost?', facts: { display_name: 'Noor Haddad', organization: 'Blue Kite' }, product: 'delivery-harness' }); const work = op.drain(1); await wait(150);
  let r = await get(); assert.deepEqual(r.now.running.map(x => [x.agent, x.name]), [['conversation', 'Noor']]);
  release(); await work; await wait(150); r = await get();
  assert.deepEqual(r.events.map(e => e.title), ['Noor wrote', 'Conversation agent answered']); assert.equal(r.events[1].reason, 'Answer plainly.'); assert.equal(r.customers[0].company, 'Blue Kite'); assert.equal(r.now.running.length, 0);
  assert.ok(heard.join('').split('event: changed').length > 2, 'the page is told of each change');
  assert.equal((await fetch(`${url}/`, { method: 'POST' })).status, 405); assert.equal((await fetch(`${url}/api/run?id=../../etc`)).status, 404);
});

test('Sim Hours sessions are named by what they are and in the order they were started', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'names-')), add = (id, start, minute) => { const d = path.join(home, 'sessions', id), f = path.join(d, 'session.json'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(f, JSON.stringify(start)); fs.utimesSync(f, new Date(2027, 0, 1, 9, minute), new Date(2027, 0, 1, 9, minute)); };
  add('zz', { brief: 'Rehearse the tools.', goal: { measure: 'Practice pass.' } }, 1); add('aa', { brief: 'Rehearse the tools.' }, 5); add('bb', { brief: 'Sell for four weeks. Practice makes perfect.', goal: { measure: 'End states.' } }, 3); add('check-1', {}, 2);
  assert.deepEqual(Object.fromEntries(sessionNames(home)), { zz: 'Practice run 1', bb: 'Graded run 1', aa: 'Practice run 2' });
  fs.writeFileSync(path.join(home, 'run-kinds.json'), '{"aa":"graded"}'); assert.equal(sessionNames(home).get('aa'), 'Graded run 2');
});

test('each run says how long it took, one that plays has no end yet, and only new lines are read', async () => {
  const { times } = await import('../viewer/names.mjs'), home = fs.mkdtempSync(path.join(os.tmpdir(), 'took-')), f = path.join(home, 'frontdoor.jsonl'), at = m => new Date(Date.parse('2026-12-25T10:00:00Z') + m * 60000).toISOString(), now = Date.parse(at(200)), put = (m, tool, args) => fs.appendFileSync(f, `${JSON.stringify({ at: at(m), event: 'call', tool, args })}\n`);
  assert.equal(times(home, now).size, 0); put(0, 'start_session', { run_id: 'a' }); put(3, 'deliver', { event_id: 'e1' }); assert.deepEqual(times(home, now).get('a'), { from: at(0), to: null });
  put(4, 'start_session', { run_id: 'check-run_id' }); put(5, 'stop', { stop_id: 'check-stop_id' }); assert.equal(times(home, now).get('a').to, null, 'a contract check ends nothing'); put(60, 'stop', { stop_id: 's' }); put(61, 'stop', { stop_id: 's' }); assert.deepEqual(times(home, now).get('a'), { from: at(0), to: at(60) });
  put(70, 'start_session', { run_id: 'b' }); put(75, 'deliver', { event_id: 'e2' }); put(90, 'start_session', { run_id: 'c' }); assert.deepEqual(times(home, now).get('b'), { from: at(70), to: at(75) }); assert.equal(times(home, now).get('c').to, null); assert.equal(times(home, Date.parse(at(90 + 9 * 60))).get('c').to, at(90)); assert.deepEqual(times(path.join(home, 'nothing'), now), new Map());
});

test('each run says whether it is graded, practice or local, so the page can show one kind', async t => {
  assert.deepEqual(['Graded run 6', 'Practice run 12', 'Local run 2: after fixes', 'Finished: practice, 2026-12-23', 'Rehearsal 3', undefined].map(typeOf), ['graded', 'practice', 'local', 'local', 'local', 'local']);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kinds-')), recorded = path.join(home, 'recorded'), add = (id, brief) => { const d = path.join(home, 'sessions', id); fs.mkdirSync(d, { recursive: true }); openStore(path.join(d, 'operator.db')).close(); fs.writeFileSync(path.join(d, 'session.json'), JSON.stringify({ brief })); };
  add('a', 'Sell for four weeks.'); add('b', 'Rehearse the tools.'); add('rehearsal-1', ''); fs.mkdirSync(path.join(recorded, '01-first'), { recursive: true }); fs.writeFileSync(path.join(recorded, '01-first', 'summary.json'), '{}');
  const v = await startViewer({ port: 0, home, recorded, every: 40 }), stop = new AbortController(); t.after(() => { stop.abort(); v.close(); v.closeAllConnections(); });
  const r = await fetch(`http://127.0.0.1:${v.address().port}/events`, { signal: stop.signal }), first = Buffer.from((await r.body.getReader().read()).value).toString(), list = JSON.parse(/^data: (.*)$/m.exec(first)[1]);
  assert.deepEqual(Object.fromEntries(list.map(x => [x.name, x.type])), { 'Graded run 1': 'graded', 'Practice run 1': 'practice', 'Rehearsal 1': 'local', 'Local run 1: first': 'local' });
});
