// What the owner needs beside a request to decide on it: what the person said, what stands behind the text, and what a no does.
const short = (t, n) => { const s = String(t).replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n)}…` : s; };

/** @param approval a row of the approvals table, with or without its prospect */
export function explain({ store, registry, approval }) {
  const task = store.get('SELECT prospect, kind, input FROM tasks WHERE id=?', approval.task), who = task?.prospect, input = JSON.parse(task?.input ?? '{}'), args = JSON.parse(approval.args);
  const said = store.all("SELECT text, at FROM messages WHERE prospect=? AND direction='in' AND kind!='auto' ORDER BY at DESC, rowid DESC LIMIT 2", who ?? '').reverse();
  let product = null; try { product = input.product ? registry.product(input.product) : null; } catch { /* the entry is gone or not valid; say so below */ }
  const lines = [said.length ? `They wrote: ${said.map(m => `"${short(m.text, 400)}" (${m.at.slice(0, 10)})`).join(' then ')}` : 'They have not written yet.'];
  if (approval.tool !== 'submit_order') {
    const claims = (args.claims ?? []).map(id => product?.evidence.find(e => e.id === id) ?? { claim: id, file: 'not in the product entry' });
    const list = product && args.item && product.prices[args.item];
    lines.push(`Behind it: ${[...(list ? [`the live price ${args.item} is ${product.currency} ${list}${args.discount_pct ? `, and this gives ${args.discount_pct}% off` : ''}`] : []), ...claims.map(c => `${short(c.claim, 160)} [${c.file}]`)].join('; ') || 'it names no evidence'}.`);
  } else lines.push(`Behind it: pilot ${args.pilot} is ${store.get("SELECT value FROM memory WHERE scope='work' AND subject=? AND key='pilot' AND replaced_by IS NULL", who ?? '')?.value === 'signed' ? 'signed' : 'not signed'}. This is change ${args.change}.`);
  lines.push(approval.tool === 'submit_order' ? `If you say no: this change is not ordered. ${task?.kind === 'redo' ? 'It is not asked again.' : 'With a reason, the agent looks at it once more.'}`
    : `If you say no: this is not sent. ${task?.kind === 'redo' ? `It was already written twice, so ${who} gets no answer unless you write.` : `With a reason, the agent writes it again once. Without one, ${who} gets no answer to this.`}`);
  return lines.join('\n');
}
