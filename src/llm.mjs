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
forecast: measure, value (a number), by (a date), why. report_to_owner: text. report and order_report: one string for each of its fields, empty when there is nothing to report.
leave_alone: no fields; this person is never written to again. submit_order: pilot, change (a number), spec.
order_pilot: product_id, start_week, request_text (what they want done), approval_reason (only when a rule of the owner's side asks for approval of this order: that rule). hand_over: reason (the concrete business reason the owner needs). set_stage may carry a reason.
Never write a price, number or fact about the product that the offer does not give.`;

/** Statuses that mean the key or the account, not the service. */
const ACCOUNT = new Set([401, 402, 403]);

export function keyFromFile(file = process.env.OPENROUTER_KEY_FILE) {
  if (!file) throw new Error('OPENROUTER_KEY_FILE is not set');
  return fs.readFileSync(file, 'utf8').trim();
}

/** This key is used up or refused, so another key may still work. A 403 can also be about the text, which no key changes. */
const spent = e => e.status === 402 || e.status === 401 || (e.status === 403 && /\b(?:key|limit|credits?|quota|balance)\b/i.test(e.message));

/** backup: a second key, used from the moment the first has no credit left. The first is tried again after an hour, because its limit can reset. */
export function openRouterModel({ models, key = keyFromFile(), backup = null, onSwitch = () => {}, fallback = null, fetchImpl = fetch, timeoutMs = 25000, retryKeyMs = 3600000 }) {
  let onBackup = 0;
  const ask = async (id, req) => {
    if (onBackup && Date.now() - onBackup >= retryKeyMs) onBackup = 0;
    if (!backup) return askWith(key, id, req);
    // When the second key has no credit either, the first may have been topped up since.
    if (onBackup) try { return await askWith(backup, id, req); } catch (e) { if (!spent(e)) throw e; const r = await askWith(key, id, req).catch(() => { throw e; }); onBackup = 0; onSwitch(`back to the first key: ${e.message}`); return r; }
    try { return await askWith(key, id, req); } catch (e) {
      if (!spent(e)) throw e;
      if (!onBackup) { onBackup = Date.now(); onSwitch(e.message); }
      return askWith(backup, id, req);
    }
  };
  /** One try with the tier's model, then one with the fallback. After that the executor's own retries take over. */
  return async function model(req) {
    const id = models[req.tier] || models.mid;
    try { return await ask(id, req); } catch (first) {
      if (!fallback || fallback === id) throw first;
      try { return { ...await ask(fallback, req), instead_of: `${id}: ${String(first.message).slice(0, 120)}` }; } catch (second) {
        // A bad key or no credit stops both models and only the owner can fix it. Otherwise, if either may come back, we wait for it.
        const stuck = [first, second].find(e => ACCOUNT.has(e.status));
        throw Object.assign(new Error(`${first.message}; ${second.message}`), { status: (stuck ?? second).status, outage: !stuck && !!(first.outage || second.outage), model: true });
      }
    }
  };
  async function askWith(key, id, req) {
    const user = [`Task: ${req.task.kind}${req.task.prospect ? ` for ${req.task.prospect}` : ''}.`, ...(req.task.note ? [`Note: ${req.task.note}`] : []), `Tools and their fields: ${JSON.stringify(req.tools)}`,
      req.history?.length ? `Results of your earlier actions on this task (fix anything refused): ${JSON.stringify(req.history).slice(0, 3000)}` : '', '', req.context].join('\n');
    const body = { model: id, max_tokens: Math.max(2000, req.max_tokens || 0), temperature: 0.2, usage: { include: true }, reasoning: { effort: 'low' }, response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: `${req.system}\n\n${GUIDE}` }, { role: 'user', content: user }] };
    const lost = e => { throw Object.assign(new Error(`model ${id}: ${e.message}`), { outage: true, model: true }); };
    const r = await fetchImpl('https://openrouter.ai/api/v1/chat/completions', { method: 'POST', signal: AbortSignal.timeout(timeoutMs),
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'x-title': 'operator-agent' }, body: JSON.stringify(body) }).catch(lost);
    // An answer cut off on the way is a network fault. OpenRouter can also answer 200 with the provider's own error inside.
    const j = await r.json().catch(e => (r.ok ? lost(e) : {})), status = r.ok ? Number(j.error?.code) || r.status : r.status;
    if (!r.ok || j.error) throw Object.assign(new Error(`model ${id}: ${status} ${String(j.error?.message || '').slice(0, 200)}`), { status, model: true, outage: status >= 500 || status === 408 || status === 429 });
    const text = j.choices?.[0]?.message?.content || '';
    let out = {}; try { out = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); } catch { out = { reason: `unreadable answer (${j.choices?.[0]?.finish_reason}): ${text.slice(0, 80)}`, actions: [] }; }
    return { actions: Array.isArray(out.actions) ? out.actions : [], reason: String(out.reason || '').slice(0, 900), model: j.model || id,
      usd: Number(j.usage?.cost ?? 0), tokens: { in: j.usage?.prompt_tokens, out: j.usage?.completion_tokens } };
  }
}
