// The world's own tools, over MCP. Which tool sends mail or books a call is read from the world's tools/list, because each
// market names them its own way. config/world-map.json can name a tool and its fields outright, and that wins.
// A role with no tool throws when used, so the work goes to the owner instead of being marked done.
const ROLES = {
  send: /(^|_)(send|reply)(_|$).*|(mail|message|email|inbox|outreach)\w*_(send|reply|post)/i,
  book: /(book|schedule)_?\w*(call|meeting|slot)?|(calendar|call|meeting)\w*_(book|create|schedule)/i,
  order: /(submit|place|create|start)_(order|pilot)|(order|pilot|delivery)\w*_(submit|place|create|start)/i,
  ask: /request_approval|approval\w*_(request|create|submit)|ask_owner/i,
  tell: /(owner|teamchat|report)\w*_(notify|tell|post|report|update)|(notify|tell|report_to)_owner/i,
  // Read back what an earlier try did, for a tool that takes no key.
  sent: /(mail|message|email|inbox|outbox)\w*_(search|list|find|history|sent)|(search|list|find)_(sent|outbox|mails?|messages|emails)/i,
  booked: /calendar\w*_(list|search|events)|(list|search)_(calendar|calls|meetings|events)/i,
  find: /(list|search|find)_(prospects?|leads?|contacts?|people|companies)|(prospects?|leads?|crm|contacts?|market)\w*_(list|search|find)/i,
};
const SAME = {
  to: ['to', 'recipient', 'prospect_id', 'person_id', 'persona_id', 'contact_id', 'lead_id', 'prospect', 'who', 'attendee'], text: ['text', 'body', 'message', 'content', 'summary', 'reason', 'note', 'description'], subject: ['subject', 'title'],
  key: ['idempotency_key', 'request_key', 'key', 'request_id'], slot: ['slot', 'slot_id', 'start', 'starts_at', 'time', 'when', 'at'], order_id: ['order_id'], spec: ['spec', 'request_text', 'details'], amount: ['amount', 'price'], channel: ['channel'], query: ['query', 'q', 'search'],
};
/** What a failure means for the work. outage: the service is down, so try again for as long as it takes. undone: the action
 *  certainly did not happen. A 503 is not "undone": a service can do the work and lose the answer. */
const failure = (message, marks) => Object.assign(new Error(message), marks);
const byStatus = s => ({ outage: s >= 500 || s === 429 || s === 408, undone: s < 500 && s !== 408 });
const byText = t => { const outage = /time.?out|timed out|deadline exceeded|service.?unavailable|temporar(?:y|ily)|overload|rate.?limit|too many requests|internal.?error|outage|"(?:status|code)":\s*(?:5\d\d|429)\b/i.test(t); return { outage, undone: !outage || /rate.?limit|too many requests/i.test(t) }; };
const NEVER_LEFT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);
const unwrap = r => {
  let v = r?.structuredContent; if (v === undefined) { const t = r?.content?.find(c => c.type === 'text')?.text ?? ''; try { v = JSON.parse(t); } catch { v = { text: t }; } }
  const data = v?.data ?? v, inner = data?.response ?? data;
  const bad = r?.isError || v?.ok === false || data?.status === 'error' || (inner && typeof inner === 'object' && typeof inner.error === 'string' && inner.error);
  if (bad) throw failure(`world: ${JSON.stringify(v?.error ?? inner?.error ?? inner ?? 'error').slice(0, 200)}`, byText(JSON.stringify(v ?? r)));
  return inner;
};

export function worldClient({ url, token, fetchImpl = fetch, timeoutMs = 30000 }) {
  let session = null, protocol = null, n = 0, joining = null, lost_session = false;
  // When joining fails, the next call tries it first. Without a session no call would be taken.
  const rejoin = () => (lost_session ? (joining ??= hello().then(() => { lost_session = false; }).finally(() => { joining = null; })) : null);
  const hello = async () => { session = null; protocol = null; const r = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'operator-agent', version: '0.1.0' } }); protocol = r.protocolVersion; await rpc('notifications/initialized', {}, true); };
  async function rpc(method, params, note = false, limit = timeoutMs, again = false) {
    const joins = method === 'initialize' || method === 'notifications/initialized'; if (lost_session && !joins) await rejoin();
    const mine = session;
    const lost = e => { throw failure(`world ${method}: ${e.message}`, { outage: true, undone: NEVER_LEFT.has(e.cause?.code) }); };
    const r = await fetchImpl(url, { method: 'POST', signal: AbortSignal.timeout(limit), body: JSON.stringify({ jsonrpc: '2.0', method, params, ...(note ? {} : { id: ++n }) }),
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(session ? { 'mcp-session-id': session } : {}), ...(protocol ? { 'mcp-protocol-version': protocol } : {}) } }).catch(lost);
    // A server that was restarted no longer knows our session and has done nothing. We join again, once for all who wait, and ask again.
    if (r.status === 404 && mine && !again && !joins) { await r.text().catch(() => {}); if (session === mine) lost_session = true; await rejoin(); return rpc(method, params, note, limit, true); }
    session = r.headers.get('mcp-session-id') || session;
    if (!r.ok) throw failure(`world ${method}: HTTP ${r.status}`, byStatus(r.status));
    if (note) return null;
    const text = await r.text().catch(lost);
    const msg = (r.headers.get('content-type') || '').includes('event-stream') ? text.split('\n').filter(l => l.startsWith('data:')).map(l => { try { return JSON.parse(l.slice(5)); } catch { return null; } }).find(m => m && ('result' in m || 'error' in m)) : (() => { try { return JSON.parse(text); } catch { return null; } })(); // what nobody can read is a lost answer
    if (!msg || msg.error) throw failure(`world ${method}: ${String(msg?.error?.message ?? 'no answer').slice(0, 200)}`, msg ? byText(JSON.stringify(msg.error)) : { outage: true, undone: false });
    return msg.result;
  }
  return {
    async connect() { await hello(); return this; },
    async tools() { const all = []; let cursor; do { const r = await rpc('tools/list', cursor ? { cursor } : {}); all.push(...r.tools); cursor = r.nextCursor; } while (cursor); return all; },
    call: async (name, args, { limitMs } = {}) => unwrap(await rpc('tools/call', { name, arguments: args }, false, limitMs)),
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

/** Whether an answer holds a record about this person that passes the test. Sibling records are never mixed. */
function holds(node, who, test, about = false) {
  if (!node || typeof node !== 'object') return false;
  const kids = Object.values(node), own = kids.flatMap(v => (Array.isArray(v) ? v.filter(x => typeof x === 'string') : typeof v === 'string' ? [v] : []));
  about ||= own.some(v => v === who || v.includes(`<${who}>`));
  return (about && own.some(test)) || kids.some(v => (Array.isArray(v) ? v.some(x => holds(x, who, test, about)) : holds(v, who, test, about)));
}
const flat = t => String(t).replace(/\s+/g, ' ').trim(), when = t => Date.parse(/T\d\d:\d\d(:\d\d)?$/.test(t) ? `${t}Z` : t);

export function worldServices({ client, bound, log = () => {} }) {
  const use = async (role, ours) => { const b = bound[role]; if (!b) throw new Error(`this world has no tool to ${role}`); return client.call(b.tool.name, fill(b, ours)); };
  const takes = (role, field) => { const b = bound[role]; return !!b && !!(b.args[field] || SAME[field].some(k => k in (b.tool.inputSchema?.properties || {}))); };
  /** An earlier try has no known result. 'safe': sending again under the same key cannot repeat it. 'yes': the world shows it
   *  happened. 'unknown': anything else; a search that finds nothing proves nothing. look: ask the world even when it is safe. */
  async function earlier({ tool, to, text, slot }, { look = false } = {}) {
    const role = { book_call: 'book', submit_order: 'order' }[tool] ?? 'send', safe = takes(role, 'key') || (role === 'order' && takes(role, 'order_id'));
    if (safe && !look) return 'safe';
    const check = { send: 'sent', book: 'booked' }[role]; if (!bound[check]) return 'unknown';
    let args; try { args = fill(bound[check], { to, query: to }); } catch { return 'unknown'; }
    const same = role === 'send' ? v => flat(v).includes(flat(text)) : v => v === slot || (!Number.isNaN(when(slot)) && when(v) === when(slot));
    return holds({ found: await client.call(bound[check].tool.name, args) }, to, same) ? 'yes' : 'unknown';
  }
  return {
    earlier, takesOrders: !!bound.order,
    mail: { send: m => use('send', { to: m.to, text: m.text, subject: 'Your backlog', key: m.key }) },
    calendar: { book: b => use('book', { to: b.who, slot: b.slot, key: b.key }) },
    delivery: { submitOrder: o => use('order', { order_id: o.order_id, spec: o.spec, key: o.key }) },
    owner: { tell: async (text, id) => bound.tell && use('tell', { text, key: id }), ask: async a => bound.ask && use('ask', { text: `${a.agent} asks to ${a.tool} for ${a.prospect}: ${a.args.text ?? JSON.stringify(a.args)} (${a.why})${a.more ? `\n\n${a.more}` : ''}`, to: a.prospect, amount: a.args.price, key: `ask:${a.id}` }) },
    find: bound.find && (() => use('find', {})),
  };
}
