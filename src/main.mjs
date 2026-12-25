// Start the operator agent: the front door on PORT, sessions under var/.
import fs from 'node:fs';
import path from 'node:path';
import { startServer } from './frontdoor/server.mjs';
import { createDesk } from './frontdoor/sessions.mjs';
import { worldClient, bind, worldServices } from './frontdoor/world.mjs';
import { isMarket, marketServices } from './frontdoor/market.mjs';
import { factoryClient } from './factory.mjs';
import { keyFromFile, openRouterModel, modelConfig } from './llm.mjs';

const ROOT = path.join(import.meta.dirname, '..');
try { process.loadEnvFile(path.join(ROOT, '.env')); } catch { /* the environment may already hold it */ }
const home = path.resolve(process.env.OPERATOR_HOME || path.join(ROOT, 'var')); fs.mkdirSync(home, { recursive: true, mode: 0o700 });
const hide = (k, v) => (/token|secret|authorization|password|_key$/i.test(k) && typeof v === 'string' && k !== 'idempotency_key' ? '[hidden]' : v);
export const log = (event, d = {}) => fs.appendFileSync(path.join(home, 'frontdoor.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), event, ...d }, hide)}\n`, { mode: 0o600 });
const secretFile = process.env.OPERATOR_SECRET_FILE || path.join(process.env.HOME, '.secrets', 'operator-signing-secret');
const secrets = () => { try { return fs.readFileSync(secretFile, 'utf8').split('\n').map(s => s.trim()).filter(Boolean); } catch { return []; } };

async function connect({ world, dir, stopped }) {
  if (!world?.mcp_url) throw new Error('the session has no world address');
  const name = ['operator_token', 'agent_token', 'app_token', 'token', ...Object.keys(world).filter(k => /token/i.test(k))].find(k => typeof world[k] === 'string');
  const client = await worldClient({ url: world.mcp_url, token: name && world[name], timeoutMs: 100000 }).connect();
  const tools = await client.tools(); fs.writeFileSync(path.join(dir, 'tools.json'), JSON.stringify(tools, null, 1));
  if (isMarket(tools)) { log('world', { market: true, tools: tools.length }); return marketServices({ client, stopped }); }
  const file = path.join(ROOT, 'config', 'world-map.json'), bound = bind(tools, fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {});
  log('world', { tools: tools.map(t => t.name), bound: Object.fromEntries(Object.entries(bound).map(([k, b]) => [k, b.tool.name])) });
  return worldServices({ client, bound, log });
}
// The backup key is for the service alone, so that rehearsals and evals cannot use it up.
const backupKey = () => { try { return process.env.OPENROUTER_BACKUP_KEY_FILE ? keyFromFile(process.env.OPENROUTER_BACKUP_KEY_FILE) || null : null; } catch (e) { log('key', { error: 'the backup key could not be read' }); return null; } };
// The scripted model is for rehearsals that cost nothing.
const model = process.env.OPERATOR_MODEL === 'scripted' ? (await import('../market/scripted.mjs')).scripted : openRouterModel({ ...modelConfig(), backup: backupKey(), onSwitch: why => log('key', { now: /^back to/.test(why) ? 'first' : 'backup', why }) });
// The owner's real delivery harness: off unless OPERATOR_FACTORY_FILE names a file { url, secret_file, world, max_orders }.
const ownHarness = file => { if (!file) return null; const f = JSON.parse(fs.readFileSync(file, 'utf8')); return { client: factoryClient({ url: f.url, secret: fs.readFileSync(f.secret_file, 'utf8').split('\n')[0].trim() }), world: f.world, maxOrders: f.max_orders ?? 1 }; };
const factory = ownHarness(process.env.OPERATOR_FACTORY_FILE);
const desk = createDesk({ factory, check: process.env.OPERATOR_MODEL === 'scripted' ? null : model, home, registryRoot: path.join(ROOT, 'registry'), model, sync: process.env.OPERATOR_SYNC || 'FULL', connect, log });
const server = await startServer({ desk, secrets, port: Number(process.env.PORT ?? 8790), log });
log('started', { backup_key: !!backupKey(), port: server.address().port, own_harness: !!factory, pid: process.pid });
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { server.close(); setTimeout(() => process.exit(0), 200); });
