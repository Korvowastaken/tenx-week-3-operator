// The model behind every agent, through OpenRouter. The key is read from a file and never logged. Each call reports its
// cost from OpenRouter's own usage figures, and the executor counts it against the daily limits.
import fs from 'node:fs';
import path from 'node:path';
export const modelConfig = () => { const c = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'config', 'models.json'), 'utf8')); return { models: c.tiers, fallback: c.fallback }; };

const GUIDE = `Answer with one JSON object and nothing else: {"reason": "<one sentence>", "actions": [{"tool": "<tool>", "args": {...}}]}.
Use only the tools listed, with only their fields. Use no tool at all if nothing should be done.
send_message: text, template (one of the approved templates; "answer" for a reply), claims (the ids of every product claim the text makes; [] if none).
send_quote: a price for one team: item (a price name from the offer), price (number), discount_pct (0 unless the owner allowed one), text.
book_call: slot, as a date and time such as 2027-01-05T15:00. remember: key, value (a fact the person told us). promise: id, text (something we said we would do). set_stage: stage (found, fit, not fit, contacted, replied, call booked, pilot, closed, left alone).
assign_task: agent (outreach), kind (first-message or followup), prospect, product. Assign only work shown as DUE, one task per prospect.
forecast: measure, value (a number), by (a date), why. report_to_owner: text. report: one string for each of its fields, empty when there is nothing to report.
leave_alone: no fields; this person is never written to again. submit_order: pilot, change (a number), spec.
Never write a price, number or fact about the product that the offer does not give.`;

export function keyFromFile(file = process.env.OPENROUTER_KEY_FILE) {
  if (!file) throw new Error('OPENROUTER_KEY_FILE is not set');
  return fs.readFileSync(file, 'utf8').trim();
}

export function openRouterModel({ models, key = keyFromFile(), fallback = null, fetchImpl = fetch, timeoutMs = 25000 }) {
  /** One try with the tier's model, then one with the fallback. After that the executor's own retries take over. */
  return async function model(req) {
    const id = models[req.tier] || models.mid;
    try { return await ask(id, req); } catch (e) { if (!fallback || fallback === id) throw e; return { ...await ask(fallback, req), instead_of: `${id}: ${String(e.message).slice(0, 120)}` }; }
  };
  async function ask(id, req) {
    const user = [`Task: ${req.task.kind}${req.task.prospect ? ` for ${req.task.prospect}` : ''}.`, ...(req.task.note ? [`Note: ${req.task.note}`] : []), `Tools and their fields: ${JSON.stringify(req.tools)}`,
      req.history?.length ? `Results of your earlier actions on this task (fix anything refused): ${JSON.stringify(req.history).slice(0, 3000)}` : '', '', req.context].join('\n');
    const body = { model: id, max_tokens: Math.max(2000, req.max_tokens || 0), temperature: 0.2, usage: { include: true }, reasoning: { effort: 'low' }, response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: `${req.system}\n\n${GUIDE}` }, { role: 'user', content: user }] };
    const r = await fetchImpl('https://openrouter.ai/api/v1/chat/completions', { method: 'POST', signal: AbortSignal.timeout(timeoutMs),
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'x-title': 'operator-agent' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(`model ${id}: ${r.status} ${String(j.error?.message || '').slice(0, 200)}`);
    const text = j.choices?.[0]?.message?.content || '';
    let out = {}; try { out = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); } catch { out = { reason: `unreadable answer (${j.choices?.[0]?.finish_reason}): ${text.slice(0, 80)}`, actions: [] }; }
    return { actions: Array.isArray(out.actions) ? out.actions : [], reason: String(out.reason || '').slice(0, 300), model: j.model || id,
      usd: Number(j.usage?.cost ?? 0), tokens: { in: j.usage?.prompt_tokens, out: j.usage?.completion_tokens } };
  }
}
