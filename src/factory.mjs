// The owner's real delivery harness (week 2), over Factory contract v1: submit_order, then order_status until it is done.
// A real build costs the owner's own model usage, so it is off unless it is set up, there is a limit on how many orders may
// be placed, and only one is built at a time. The first change of a pilot makes the product; the next ones change it.
import crypto from 'node:crypto';
import { worldClient } from './frontdoor/world.mjs';
import { sign } from './frontdoor/auth.mjs';

const OVER = new Set(['live', 'failed']);

export function factoryClient({ url, secret, fetchImpl = fetch }) {
  const signed = (to, init) => { const id = crypto.randomUUID(), t = Math.floor(Date.now() / 1000); return fetchImpl(to, { ...init, headers: { ...init.headers, 'webhook-id': id, 'webhook-timestamp': String(t), 'webhook-signature': `v1,${sign(secret, id, t, init.body)}` } }); };
  let link = null; const open = () => (link ??= worldClient({ url, token: null, fetchImpl: signed }).connect().catch(e => { link = null; throw e; }));
  return { submit: async o => (await open()).call('submit_order', o), status: async order_id => (await open()).call('order_status', { order_id }) };
}

/** world: the client's systems, which the harness reads and builds against. news: called once when an order is live or has failed. */
export function openFactory({ store, client, world, run, maxOrders = 1, stopped = () => false, news = async () => {}, log = () => {} }) {
  const all = () => store.kv('factory') || [];
  const save = o => store.kv('factory', all().map(x => (x.order_id === o.order_id ? o : x)));
  const no = why => { throw Object.assign(new Error(why), { undone: true }); };
  let busy = null;

  function submit({ order_id, spec, client_name }) {
    const list = all(); if (list.some(o => o.order_id === order_id)) return { accepted: true, order_id };
    if (!world?.mcp_url) no('the delivery harness needs access to the client\'s systems, and none is set up');
    if (list.length >= maxOrders) no(`the limit of ${maxOrders} real build${maxOrders === 1 ? '' : 's'} is reached`);
    store.kv('factory', [...list, { order_id, pilot: order_id.replace(/-[^-]+$/, ''), spec, client_name, state: 'waiting', product_id: null, told: false }]);
    step(); return { accepted: true, order_id };
  }

  async function next() {
    for (const o of all().filter(o => OVER.has(o.state) && !o.told)) { await news(o); save({ ...o, told: true }); }
    // After a failed build the rest of that pilot does not start by itself: it would spend more on something a person must look at.
    const stuck = new Set(all().filter(o => o.state === 'failed').map(o => o.pilot)), o = all().find(o => !OVER.has(o.state) && !stuck.has(o.pilot));
    if (!o) return;
    if (o.state === 'waiting') {
      if (stopped()) return;
      const product_id = all().find(x => x.pilot === o.pilot && x.state === 'live')?.product_id ?? null;
      // The same order_id is one order for the harness, so sending it again after a lost answer is safe.
      const r = await client.submit({ order_id: o.order_id, run_id: run, kind: product_id ? 'change' : 'new_product', product_id, client_name: o.client_name, request_text: o.spec, world });
      log('factory', { order: o.order_id, accepted: r.accepted, message: r.message });
      save({ ...o, state: r.accepted ? 'queued' : 'failed', product_id: r.product_id ?? product_id, note: r.message ?? '' });
    } else {
      const r = await client.status(o.order_id); if (r.state === o.state) return;
      log('factory', { order: o.order_id, state: r.state, note: r.note }); save({ ...o, state: r.state, note: r.note ?? '', release: r.release ?? '' });
    }
    if (all().some(x => OVER.has(x.state) && !x.told)) await next();
  }
  /** One look at the harness. Two at once would place or tell the same thing twice. A failure is tried again at the next look. */
  const step = () => (busy ??= next().catch(e => log('factory', { error: String(e?.message || e) })).finally(() => { busy = null; }));
  return { submit, step, orders: all };
}
