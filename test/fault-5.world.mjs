// The fake market behind fault-5*.test.mjs: it keeps its promise on keys, loses answers, goes down, and lets the process die.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDesk } from '../src/frontdoor/sessions.mjs';
import { marketServices } from '../src/frontdoor/market.mjs';

export const wait = ms => new Promise(ok => setTimeout(ok, ms)), until = async (f, what = 'it') => { for (let i = 0; i < 600; i++) { if (await f()) return; await wait(10); } assert.fail(`${what} did not happen`); };
const PAGE = 'PRODUCTS:\n  - product-a: Verified Change Delivery (spec in). Pilot price: $4,000 (400000 cents).';
export const no = e => Object.assign(new Error(`world: "${e}"`), { outage: false, undone: true }), lost = () => Object.assign(new Error('world: timed out'), { outage: true, undone: false });
export const say = (text, tool = 'send_message', more = {}) => ({ tool, args: { text, template: 'answer', claims: [], ...more } }), QUOTE = p => say(`The pilot is $${p}.`, 'send_quote', { item: 'product-a pilot', price: p });
export const ORDER = (more = {}) => ({ tool: 'order_pilot', args: { product_id: 'product-a', start_week: 'week-3', request_text: 'A pilot.', ...more } }), BOOK = slot => ({ tool: 'book_call', args: { slot } });

/** One account with two people. w.fault[tool] is 'lost' (done, no answer), 'down' (not done, no answer), 'die before' or 'die after'
 *  (the process ends there), or an error to throw. The world keeps its promise: a repeat of a key changes nothing. */
export async function setup({ model = () => [] } = {}) {
  const w = { tries: [], did: [], keys: new Map(), slots: ['s1', 's2'], bookings: {}, orders: {}, approvals: {}, stages: {}, fault: {}, life: 0 };
  const people = [['ana', 'Ana Reis · CTO, Arbor'], ['bo', 'Bo Lind · Engineer, Arbor'], ['boss', 'Mara Lee · Owner, Us']];
  const tools = {
    view: () => ({ personas: people.map(([id, display_name]) => ({ id, display_name, role: id === 'boss' ? 'owner' : 'prospect' })) }), crm_list_leads: () => ({ leads: [{ lead_id: 'l1', company: 'Arbor', size: 30, stage: 'new' }] }),
    world_channel_list: () => ({ channels: people.map(([id]) => (id === 'boss' ? { id: 'b', owner: 'person:boss', kind: 'comms/slack', mode: 'group', handle: '#approvals' } : { id: `${id}_email`, owner: `person:${id}`, kind: 'comms/email', mode: 'direct' })).concat({ id: 'ana_in', owner: 'person:ana', kind: 'social/linkedin', mode: 'direct' }) }),
    policy_list: () => ({ pages: [{ id: 'p' }] }), policy_read: () => ({ page: { text: PAGE } }), ask_person: () => ({ reply: 'Nothing special.' }), calendar_list_slots: () => ({ slots: w.slots }), calendar_list_bookings: () => ({ bookings: w.bookings }),
    calendar_book_call: a => { if (!w.slots.includes(a.slot)) throw no('slot_unavailable'); w.slots = w.slots.filter(s => s !== a.slot); w.bookings[`bk${Object.keys(w.bookings).length}`] = { lead_id: a.lead_id, slot: a.slot }; return { ok: true }; },
    crm_get_delivery_order: a => { if (!w.orders[a.order_id]) throw no('order_unknown'); return w.orders[a.order_id]; }, crm_submit_delivery_order: a => { if (w.orders[a.order_id]) w.twice = true; w.orders[a.order_id] = a; return { ok: true }; },
    crm_upsert_lead: a => { w.stages[a.lead_id] = a.stage; return { ok: true }; }, crm_apply_owner_policy: a => { w.min = a.min_price_cents; return { ok: true }; },
    teamchat_request_approval: a => { const approval_id = `ap${Object.keys(w.approvals).length + 1}`; w.approvals[approval_id] = { ...a, status: 'pending' }; return { approval_id }; }, teamchat_get_approval: a => ({ approval: w.approvals[a.approval_id] }),
  };
  const never = () => new Promise(() => {});
  // A process that has died takes no more work. Here it lives on in ours, so its claims on tasks are cut.
  const die = () => { w.life++; const { store } = desk.session('r'), { get } = store; store.get = (sql, ...a) => (/RETURNING/.test(sql) ? undefined : get(sql, ...a)); };
  const client = life => ({ async call(name, a = {}) {
    if (life !== w.life) return never(); await wait(1); const f = typeof w.fault[name] === 'function' ? w.fault[name](a) : w.fault[name]; w.tries.push({ name, ...a });
    if (f === 'down') throw lost(); if (f === 'die before') { die(); return never(); } if (f instanceof Error) throw f;
    const k = a.idempotency_key && `${name}:${a.idempotency_key}`; if (!w.keys.has(k)) { const r = tools[name]?.(a) ?? {}; if (!k) return r; w.keys.set(k, r); w.did.push({ name, ...a }); }
    if (f === 'lost') throw lost(); if (f === 'done, but it says no') throw no('order_exists'); if (f === 'die after') { die(); return never(); } return w.keys.get(k);
  } });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fault5-')), boot = () => createDesk({ home, sync: 'OFF', registryRoot: path.join(import.meta.dirname, '..', 'registry'), waitMs: 300, retryMs: 20, connect: async ({ stopped }) => marketServices({ client: client(w.life), stopped, pauseMs: 1 }),
    model: async r => ({ actions: r.agent === 'lead' || r.task.kind === 'first-message' ? [] : await model(r, last(r)) }) });
  const last = r => r.context.split('They wrote').at(-1);
  let desk = boot(), n = 0; const deliver = (kind, payload, day = 1) => desk.call('deliver', { event_id: `e${++n}`, kind, payload, virtual_now: new Date(Date.UTC(2027, 0, 4 + day, 9)).toISOString() }), mail = (body, who = 'ana', day = 1, more = {}) => deliver('mail.received', { body, from_person: who, lead_id: 'l1', ...more }, day);
  await desk.call('start_session', { run_id: 'r', virtual_now: '2027-01-04T09:00:00Z', world: { mcp_url: 'x' } });
  const s = () => desk.session('r'), status = async () => (await desk.call('status')).state, idle = () => until(async () => (await status()) === 'idle', 'idle');
  /** Everything that can still happen has happened. What waits in real time is not waited for. */
  const done = () => until(async () => { const open = () => s().op.stalled() || s().store.get("SELECT 1 FROM tasks WHERE state IN ('queued','running') AND due<=? AND coalesce(note,'') NOT LIKE 'hold:%'", s().store.kv('clock')); if ((await status()) !== 'idle') return false; if (open()) { s().op.retry(); s().work(); return false; } await wait(30); return (await status()) === 'idle' && !open(); }, 'an end');
  await until(() => s().store.kv('market_read')); await idle();
  const did = name => w.did.filter(c => c.name === name), tries = name => w.tries.filter(c => c.name === name);
  return { w, s, deliver, mail, idle, done, did, tries, sent: (who = 'ana') => did('world_channel_send').filter(c => c.channel_id === `${who}_email`).map(c => c.payload.text), restart: () => { die(); desk = boot(); }, dead: life => until(() => w.life > life, 'the crash'),
    tick: (day = 3) => deliver('tick', {}, day), change: (cents, day = 2) => deliver('owner.changed', { new_pilot_price_cents: cents, product_id: 'product-a' }, day) };
}
/** One fault on one tool while they write, then the service is back, or a new process starts on the same home. */
export async function broken(x, tool, fault, text) {
  const life = x.w.life; x.w.fault[tool] = fault; const sent = x.mail(text);
  if (String(fault).startsWith('die')) { await x.dead(life); x.w.fault = {}; x.restart(); } else { await until(() => x.tries(tool).length > 0, `a try of ${tool}`); await wait(80); x.w.fault = {}; }
  await sent.catch(() => {}); await x.done(); await x.tick(); await x.done();
}
export const FAULTS = ['lost', 'down', 'die before', 'die after'];
export const seller = (r, last) => (r.history.length ? [] : /order/.test(last) ? [ORDER(), say('Your pilot is ordered at $4,000.')] : /call/.test(last) ? [BOOK('s1'), say('Your call is booked.')] : /cost/.test(last) ? [QUOTE(4000)] : /FedRAMP/.test(last) ? [{ tool: 'hand_over', args: { reason: 'They need FedRAMP High.' } }, say('We do not have that. The owner will look at it.')] : [say('Hello.')]);

