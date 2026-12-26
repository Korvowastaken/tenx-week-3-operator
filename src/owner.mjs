// The owner's command line, for the session the service is running. It uses the same signed front door as Sim Hours.
//   npm run owner -- status | list | approve <id> | reject <id> <why> | price <product> <item> <new price> | forget <person> | stop | resume
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { openStore } from './store.mjs';
import { explain } from './explain.mjs';
import { openRegistry } from './registry.mjs';
import { sign } from './frontdoor/auth.mjs';
import { openMemory } from './memory.mjs';
const home = path.resolve(process.env.OPERATOR_HOME || path.join(import.meta.dirname, '..', 'var')), port = process.env.PORT || 8790;
const secret = fs.readFileSync(process.env.OPERATOR_SECRET_FILE || path.join(process.env.HOME, '.secrets', 'operator-signing-secret'), 'utf8').trim().split('\n')[0];
const [cmd = 'status', id, ...why] = process.argv.slice(2);
async function call(name, args = {}) {
  const raw = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }), mid = `owner-${crypto.randomUUID()}`, t = String(Math.floor(Date.now() / 1000));
  const r = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', body: raw, headers: { 'webhook-id': mid, 'webhook-timestamp': t, 'webhook-signature': `v1,${sign(secret, mid, t, raw)}` } });
  const j = await r.json(); if (!r.ok || j.result?.isError) throw new Error(j.error?.message ?? j.result.content[0].text); return j.result.structuredContent;
}
const event = (kind, payload = {}) => call('deliver', { event_id: `owner-${crypto.randomUUID()}`, kind, payload });
if (cmd === 'list' || cmd === 'forget') {
  const run = openStore(path.join(home, 'desk.db')).kv('current'); if (!run) { console.log('No session is open.'); process.exit(0); }
  const dir = path.join(home, 'sessions', run.replace(/[^\w.-]/g, '_')), store = openStore(path.join(dir, 'operator.db')), registry = openRegistry(path.join(dir, 'registry'));
  if (cmd === 'forget') {
    if (!id || !store.get('SELECT 1 FROM memory WHERE subject=? UNION SELECT 1 FROM messages WHERE prospect=?', id, id)) throw new Error(`forget needs the id of a person we know; ${id ?? 'none'} is not one`);
    openMemory(store).forget(id, new Date().toISOString()); console.log(`${id} is forgotten: what they said, our messages to them and every copy in the working records are empty. An opt-out stays. The raw call log, ${path.join(home, 'frontdoor.jsonl')}, is not changed by this.`); process.exit(0);
  }
  for (const a of store.all("SELECT a.*, t.prospect FROM approvals a JOIN tasks t ON t.id=a.task WHERE a.state='pending' ORDER BY a.at")) console.log(`${a.id}\n  ${a.agent} wants to ${a.tool} for ${a.prospect} because ${a.reason}\n  ${a.args}\n${explain({ store, registry, approval: a }).replace(/^/gm, '  ')}\n`);
} else if (cmd === 'approve' || cmd === 'reject') { if (!id) throw new Error(`${cmd} needs an id from: npm run owner -- list`); console.log(await event('approval.decided', { approval_id: id, decision: cmd === 'approve' ? 'approved' : 'rejected', note: why.join(' ') })); }
else if (cmd === 'price') console.log(await event('owner.changed', { product_id: id, item: why[0], to: Number(why[1]) }));
else if (cmd === 'stop') console.log(await call('stop', { stop_id: `owner-${Date.now()}`, reason: 'owner' }));
else if (cmd === 'resume') console.log(await event('owner.resume'));
else console.log(await call('status'));
