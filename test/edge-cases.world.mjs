// A small market for the edge cases: two accounts, an owner, and agents that are scripted by each test.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDesk } from '../src/frontdoor/sessions.mjs';
import { marketServices } from '../src/frontdoor/market.mjs';

export const wait = ms => new Promise(ok => setTimeout(ok, ms)), until = async (f, what = 'it') => { for (let i = 0; i < 500; i++) { if (await f()) return; await wait(10); } assert.fail(`${what} did not happen`); };
export const PAGE = 'PRODUCTS:\n  - product-a: Verified Change Delivery (spec in). Pilot price: $4,000 (400000 cents).\n  - product-b: Weekly Report (digest). Price: $600/month (60000 cents).\nNOTE: Check with our Ops Lead before committing pilot start dates.';
export const no = (e, outage = false) => Object.assign(new Error(`world: "${e}"`), { outage, undone: true });
export const say = (text, more = {}) => ({ tool: 'send_message', args: { text, template: 'answer', claims: [], ...more } }), ORDER = (more = {}) => ({ tool: 'order_pilot', args: { product_id: 'product-a', start_week: 'week-3', request_text: 'A pilot.', ...more } });
export const NONE = { buys: '', against: '', rule: '', approval: '' }, BUY = 'Please order the pilot for week-3.', PEOPLE = [['ana', 'Ana Reis · CTO, Arbor'], ['bo', 'Bo Lind · Engineer, Arbor'], ['cy', 'Cy Riley · CEO, Birch'], ['boss', 'Mara Lee · Owner, Us']];
export const buys = t => /(?:Please|We are ready to) order the pilot[^.\n]*/.exec(t)?.[0] ?? '', order = r => { const week = /week-4/.test(r.context) ? 'week-4' : 'week-3', did = r.history.find(h => h.tool === 'order_pilot'); return did ? [say({ done: `Your pilot is ordered for ${week} at $4,000.`, waiting: 'Your request is with the owner.' }[did.status] ?? 'Which week suits you?')] : [ORDER({ start_week: week }), say(`Your pilot is ordered for ${week} at $4,000.`)]; };
export const note = [say('Hi, we run pre-merge tests on each PR. What would help your team?', { template: 'first-note' })], follow = [say('Is a pilot worth exploring? No worries if not.', { template: 'follow-up' })];
/** The lead hands out every piece of work that is due. */
export const lead = r => [...r.context.matchAll(/DUE (followup|first-message): prospect "([^"]+)"/g)].map(([, kind, prospect]) => ({ tool: 'assign_task', args: { agent: 'outreach', kind, prospect, product: 'market-offer' } }));

/** Two accounts. `look` is the order checker: it gets what it is shown and answers with its fields. `needs` is what people say when asked. */
export async function setup({ model = order, look = t => ({ buys: buys(t) }), people = PEOPLE, owner = 'Nothing special.', needs = {}, extra = {}, report = () => ({}), began = '2027-01-04T09:00:00Z', leads = [['l1', 30], ['l2', 80]] } = {}) {
  const w = { calls: [], orders: {}, approvals: {}, looks: [], seen: [], stages: {}, down: null };
  const tools = {
    view: () => ({ personas: people.map(([id, display_name]) => ({ id, display_name, role: /, Us$/.test(display_name) ? 'owner' : 'prospect' })) }), crm_list_leads: () => ({ leads: [{ lead_id: leads[0][0], company: 'Arbor', size: leads[0][1], stage: w.stages[leads[0][0]] ?? 'new' }, { lead_id: leads[1][0], company: 'Birch', size: leads[1][1], stage: w.stages[leads[1][0]] ?? 'new' }] }), crm_upsert_lead: a => { w.stages[a.lead_id] = a.stage; return {}; },
    world_channel_list: () => ({ channels: people.map(([id, name]) => (/, Us$/.test(name) ? { id: `${id}_room`, owner: `person:${id}`, kind: 'comms/slack', mode: 'group', handle: '#approvals' } : { id: `${id}_email`, owner: `person:${id}`, kind: 'comms/email', mode: 'direct' })) }),
    policy_list: () => ({ pages: [{ id: 'p' }] }), policy_read: () => ({ page: { text: PAGE } }), ask_person: a => { if (w.down === a.persona_id) throw no('service_unavailable'); return { reply: a.persona_id === 'boss' ? owner : needs[a.persona_id] ?? 'Nothing special.' }; }, calendar_list_slots: () => ({ slots: ['s1'] }), calendar_list_bookings: () => ({ bookings: {} }),
    crm_get_delivery_order: a => { if (!w.orders[a.order_id]) throw no('order_unknown'); return w.orders[a.order_id]; }, crm_submit_delivery_order: a => { w.orders[a.order_id] = a; return {}; },
    teamchat_request_approval: a => { const old = Object.entries(w.approvals).find(([, x]) => x.idempotency_key === a.idempotency_key); if (old) return { approval_id: old[0] }; const approval_id = `ap${Object.keys(w.approvals).length + 1}`; w.approvals[approval_id] = { ...a, status: 'pending' }; return { approval_id }; }, teamchat_get_approval: a => ({ approval: w.approvals[a.approval_id] }), ...extra,
  };
  const client = { async call(name, a = {}) { w.calls.push({ name, ...a }); return tools[name]?.(a, w) ?? {}; } };
  const check = async r => { if (r.agent === 'checker') return { actions: [{ tool: 'report', args: report(r.context) }] }; w.looks.push(r.context); return { actions: [{ tool: 'order_report', args: { ...NONE, ...look(r.context) } }] }; };
  const desk = createDesk({ home: fs.mkdtempSync(path.join(os.tmpdir(), 'edge-')), sync: 'OFF', registryRoot: path.join(import.meta.dirname, '..', 'registry'), waitMs: 3000, setupMs: 1500, retryMs: 20, check, connect: async ({ stopped }) => marketServices({ client, stopped, pauseMs: 1 }),
    model: async r => { w.seen.push(r); return { actions: r.agent === 'lead' ? lead(r) : r.task.kind === 'first-message' ? note : r.task.kind === 'followup' ? follow : await model(r, w) }; } });
  let n = 0; const deliver = (kind, payload, day = 1) => desk.call('deliver', { event_id: `e${++n}`, kind, payload, virtual_now: new Date(Date.parse(began) + day * 86400000).toISOString() }), idle = () => until(async () => (await desk.call('status')).state === 'idle', 'idle');
  const mail = async (body, who = 'ana', day = 1, more = {}) => { await deliver('mail.received', { body, from_person: who, lead_id: leads[who === 'cy' ? 1 : 0][0], ...more }, day); await idle(); }, tick = async day => { await deliver('tick', { day }, day); await idle(); };
  await desk.call('start_session', { run_id: 'r', virtual_now: began, world: { mcp_url: 'x' } });
  const s = desk.session('r'); await until(() => s.store.kv('market_read')); await idle();
  const to = who => w.calls.filter(c => c.name === 'world_channel_send' && c.channel_id === `${who}_email`).map(c => c.payload.text);
  return { w, s, deliver, mail, tick, idle, to, stage: () => s.store.kv('crm:l1')?.stage, posts: () => w.calls.filter(c => c.name === 'teamchat_post').map(c => c.text) };
}

export const SMALL = { product_id: 'product-a', new_pilot_price_cents: 500000, new_rule: 'The Product A pilot price is $5,000, and neither outreach nor a pilot order for companies under 40 people without my written approval.' };
