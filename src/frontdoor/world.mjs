// The world's own tools, over MCP. Which tool sends mail or books a call is read from the world's tools/list, because each
// market names them its own way. config/world-map.json can name a tool and its fields outright, and that wins.
// A role with no tool throws when used, so the work goes to the owner instead of being marked done.
const ROLES = {
  send: /(^|_)(send|reply)(_|$).*|(mail|message|email|inbox|outreach)\w*_(send|reply|post)/i,
  book: /(book|schedule)_?\w*(call|meeting|slot)?|(calendar|call|meeting)\w*_(book|create|schedule)/i,
  order: /(submit|place|create|start)_(order|pilot)|(order|pilot|delivery)\w*_(submit|place|create|start)/i,
  ask: /request_approval|approval\w*_(request|create|submit)|ask_owner/i,
  tell: /(owner|teamchat|report)\w*_(notify|tell|post|report|update)|(notify|tell|report_to)_owner/i,
  find: /(list|search|find)_(prospects?|leads?|contacts?|people|companies)|(prospects?|leads?|crm|contacts?|market)\w*_(list|search|find)/i,
};
const SAME = {
  to: ['to', 'recipient', 'prospect_id', 'person_id', 'persona_id', 'contact_id', 'lead_id', 'prospect', 'who', 'attendee'], text: ['text', 'body', 'message', 'content', 'summary', 'reason', 'note', 'description'], subject: ['subject', 'title'],
  key: ['idempotency_key', 'request_key', 'key', 'request_id'], slot: ['slot', 'slot_id', 'start', 'starts_at', 'time', 'when', 'at'], order_id: ['order_id'], spec: ['spec', 'request_text', 'details'], amount: ['amount', 'price'], channel: ['channel'],
};
const unwrap = r => {
  let v = r?.structuredContent; if (v === undefined) { const t = r?.content?.find(c => c.type === 'text')?.text ?? ''; try { v = JSON.parse(t); } catch { v = { text: t }; } }
  const data = v?.data ?? v, inner = data?.response ?? data;
  const bad = r?.isError || v?.ok === false || data?.status === 'error' || (inner && typeof inner === 'object' && typeof inner.error === 'string' && inner.error);
  if (bad) throw new Error(`world: ${JSON.stringify(v?.error ?? inner?.error ?? inner ?? 'error').slice(0, 200)}`);
  return inner;
};

export function worldClient({ url, token, fetchImpl = fetch, timeoutMs = 30000 }) {
  let session = null, protocol = null, n = 0;
  async function rpc(method, params, note = false) {
    const r = await fetchImpl(url, { method: 'POST', signal: AbortSignal.timeout(timeoutMs), body: JSON.stringify({ jsonrpc: '2.0', method, params, ...(note ? {} : { id: ++n }) }),
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(session ? { 'mcp-session-id': session } : {}), ...(protocol ? { 'mcp-protocol-version': protocol } : {}) } });
    session = r.headers.get('mcp-session-id') || session;
    if (!r.ok) throw new Error(`world ${method}: HTTP ${r.status}`);
    if (note) return null;
    const text = await r.text();
    const msg = (r.headers.get('content-type') || '').includes('event-stream') ? text.split('\n').filter(l => l.startsWith('data:')).map(l => { try { return JSON.parse(l.slice(5)); } catch { return null; } }).find(m => m && ('result' in m || 'error' in m)) : JSON.parse(text);
    if (!msg || msg.error) throw new Error(`world ${method}: ${String(msg?.error?.message ?? 'no answer').slice(0, 200)}`);
    return msg.result;
  }
  return {
    async connect() { const r = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'operator-agent', version: '0.1.0' } }); protocol = r.protocolVersion; await rpc('notifications/initialized', {}, true); return this; },
    async tools() { const all = []; let cursor; do { const r = await rpc('tools/list', cursor ? { cursor } : {}); all.push(...r.tools); cursor = r.nextCursor; } while (cursor); return all; },
    call: async (name, args) => unwrap(await rpc('tools/call', { name, arguments: args })),
  };
}

export function bind(tools, map = {}) {
  const out = {};
  for (const [role, pattern] of Object.entries(ROLES)) {
    const forced = map[role]; const tool = forced ? tools.find(t => t.name === forced.tool) : tools.find(t => pattern.test(t.name));
    if (forced && !tool) throw new Error(`world-map: this world has no tool ${forced.tool}`);
    if (tool) out[role] = { tool, args: forced?.args || {}, fixed: forced?.fixed || {} };
  }
  return out;
}
/** Our fields in the world's names. A field the tool requires and we cannot fill is an error, never a guess. */
export function fill({ tool, args, fixed }, ours) {
  const props = tool.inputSchema?.properties || {}, out = { ...fixed };
  for (const [mine, value] of Object.entries(ours)) {
    if (value == null) continue;
    const theirs = args[mine] ?? (SAME[mine] || [mine]).find(k => k in props && !(k in out));
    if (theirs) out[theirs] = ['integer', 'number'].includes(props[theirs]?.type) ? Number(value) : value;
  }
  const missing = (tool.inputSchema?.required || []).filter(k => !(k in out));
  if (missing.length) throw new Error(`${tool.name} needs ${missing.join(', ')}`);
  return out;
}

export function worldServices({ client, bound, log = () => {} }) {
  const use = async (role, ours) => { const b = bound[role]; if (!b) throw new Error(`this world has no tool to ${role}`); return client.call(b.tool.name, fill(b, ours)); };
  const soft = async (role, ours) => { if (!bound[role]) return; try { return await use(role, ours); } catch (e) { log('owner_channel', { role, error: e.message }); } };
  return {
    mail: { send: m => use('send', { to: m.to, text: m.text, subject: 'Your backlog', key: m.key }) },
    calendar: { book: b => use('book', { to: b.who, slot: b.slot, key: b.key }) },
    delivery: { submitOrder: o => use('order', { order_id: o.order_id, spec: o.spec, key: o.key }) },
    owner: { tell: text => soft('tell', { text, key: `tell:${text.slice(0, 80)}` }), ask: a => soft('ask', { text: `${a.agent} asks to ${a.tool} for ${a.prospect}: ${a.args.text ?? JSON.stringify(a.args)} (${a.why})`, to: a.prospect, amount: a.args.price, key: `ask:${a.id}` }) },
    find: bound.find && (() => use('find', {})),
  };
}
