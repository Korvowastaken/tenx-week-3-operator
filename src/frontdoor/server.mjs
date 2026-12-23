// The front door: an MCP server over Streamable HTTP, stateless, answering in JSON. It knows the protocol and the signature;
// what each tool does belongs to the desk (sessions.mjs).
import http from 'node:http';
import { verify } from './auth.mjs';

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const read = (req, limit = 2 ** 21) => new Promise((ok, no) => { const c = []; let n = 0; req.on('data', d => { n += d.length; if (n > limit) { no(new Error('body too large')); req.destroy(); } else c.push(d); }); req.on('end', () => ok(Buffer.concat(c))); req.on('error', no); });

export function startServer({ desk, secrets, port = 8790, host = '127.0.0.1', log = () => {} }) {
  const server = http.createServer(async (req, res) => {
    const send = (code, body) => res.writeHead(code, { 'content-type': 'application/json' }).end(body === undefined ? undefined : JSON.stringify(body));
    const pathname = new URL(req.url, 'http://x').pathname.replace(/^\/operator(?=\/)/, '');
    if (req.method === 'GET' && pathname === '/healthz') return send(200, { ok: true });
    if (pathname !== '/mcp') return send(404, { error: 'not found' });
    if (req.method !== 'POST') return res.writeHead(405, { allow: 'POST' }).end();
    let raw, msg;
    try { raw = await read(req); } catch { return send(413, { error: 'too large' }); }
    const v = verify({ headers: req.headers, raw, secrets: secrets() });
    if (!v.ok) { log('refused', { why: v.why }); return send(401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: `unauthorized: ${v.why}` } }); }
    try { msg = JSON.parse(raw); } catch { return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); }
    const reply = result => send(200, { jsonrpc: '2.0', id: msg.id, result });
    const fail = (code, message) => send(200, { jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
    if (msg.id === undefined) return res.writeHead(202).end();
    if (msg.method === 'initialize') return reply({ protocolVersion: PROTOCOLS.includes(msg.params?.protocolVersion) ? msg.params.protocolVersion : PROTOCOLS[0], capabilities: { tools: {} }, serverInfo: { name: 'operator-agent', version: desk.version } });
    if (msg.method === 'ping') return reply({});
    if (msg.method === 'tools/list') return reply({ tools: desk.tools });
    if (msg.method !== 'tools/call') return fail(-32601, 'unknown method');
    const { name, arguments: args = {} } = msg.params || {};
    if (!desk.tools.some(t => t.name === name)) return fail(-32602, `unknown tool ${name}`);
    const t0 = Date.now();
    try {
      const out = await desk.call(name, args, v.id);
      log('call', { tool: name, message: v.id, args, out, ms: Date.now() - t0 });
      reply({ content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out, isError: false });
    } catch (e) {
      log('error', { tool: name, message: v.id, args, error: String(e?.message || e) });
      reply({ content: [{ type: 'text', text: String(e?.message || e) }], isError: true });
    }
  });
  return new Promise(ok => server.listen(port, host, () => ok(server)));
}
