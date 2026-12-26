// Memory in three scopes. An entry has a source and a time; a newer entry replaces an older one; an entry can be forgotten.
import { SCOPES } from './registry.mjs';
export function openMemory(store) {
  const now = (scope, subject, key) => store.get('SELECT * FROM memory WHERE scope=? AND subject=? AND key=? AND replaced_by IS NULL ORDER BY id DESC', scope, subject, key);
  return {
    now,
    write({ scope, subject, key, value, source, at }) {
      if (!SCOPES.includes(scope)) throw new Error(`unknown memory scope ${scope}`);
      if (!source) throw new Error('a memory entry needs a source');
      const old = now(scope, subject, key);
      if (old && !old.forgotten && old.value === String(value)) return old.id;
      const id = Number(store.run('INSERT INTO memory(scope,subject,key,value,source,at) VALUES(?,?,?,?,?,?)', scope, subject, key, String(value), source, at).lastInsertRowid);
      if (old) store.run('UPDATE memory SET replaced_by=? WHERE id=?', id, old.id);
      return id;
    },
    list: (scope, subject) => store.all('SELECT * FROM memory WHERE scope=? AND subject=? AND replaced_by IS NULL AND forgotten IS NULL ORDER BY id', scope, subject),
    /** Forget a person: values and message texts go. The opt-out stays, because it protects them. */
    forget(subject, at) {
      store.run("UPDATE memory SET value='', source='forgotten on request', forgotten=? WHERE scope='prospect' AND subject=? AND key NOT IN ('opted_out')", at, subject);
      store.run("UPDATE messages SET text='' WHERE prospect=?", subject);
      store.run("UPDATE events SET body='{}' WHERE prospect=?", subject);
      // Copies of their words in the working records go too. Keys and states stay, so nothing is sent again.
      const theirs = 'SELECT id FROM tasks WHERE prospect=?';
      store.run(`UPDATE checkpoints SET plan='[]' WHERE task IN (${theirs})`, subject);
      store.run(`UPDATE effects SET args='{}', result='{}' WHERE substr(key,1,instr(key||'#','#')-1) IN (${theirs}) OR key IN (SELECT id FROM approvals WHERE task IN (${theirs}))`, subject, subject);
      store.run(`UPDATE approvals SET args='{}', state=CASE WHEN state IN ('pending','sending') THEN 'void' ELSE state END WHERE task IN (${theirs})`, subject);
      store.run(`UPDATE traces SET detail='{}' WHERE task IN (${theirs})`, subject);
      store.run("UPDATE tasks SET state='cancelled' WHERE prospect=? AND state IN ('queued','waiting')", subject);
      // What a task was about goes, what it was for stays.
      store.run("UPDATE tasks SET note=NULL, input=json_object('trigger', json_extract(input,'$.trigger'), 'product', json_extract(input,'$.product'), 'call', json_extract(input,'$.call')) WHERE prospect=?", subject);
      store.run("UPDATE memory SET value='', forgotten=? WHERE scope='work' AND subject=? AND (key='stage_reason' OR key LIKE 'promise:%')", at, subject);
      for (const o of store.all("SELECT substr(k,12) id FROM kv WHERE k LIKE 'ordered_by:%' AND v=?", JSON.stringify(subject))) store.run("UPDATE effects SET args=json_remove(args,'$.request_text','$.approval_reason') WHERE tool='order_pilot' AND json_extract(args,'$.order_id')=?", o.id);
      for (const a of store.all(`SELECT id FROM approvals WHERE task IN (${theirs})`, subject)) { store.run("UPDATE approvals SET reason='' WHERE id=?", a.id); for (const k of ['theirs', 'second']) { const n = store.kv(`${k}:${a.id}`); if (n) store.kv(`said:${n}`, ''); } }
      // Answers of the two checkers are only kept to save a second reading, and they quote people. They are read again when they are needed.
      store.run("DELETE FROM kv WHERE k LIKE 'order_check:%' OR k LIKE 'check:%'");
      store.kv('unread', (store.kv('unread') ?? []).filter(u => u.who !== subject));
      for (const c of store.all("SELECT k, v FROM kv WHERE k LIKE 'crm:%'")) { const v = JSON.parse(c.v); if (!v || (v.by !== subject && !v.each?.[subject])) continue; if (v.by === subject) v.reason = ''; if (v.each?.[subject]) Object.assign(v.each[subject], { reason: '', more: [] }); store.kv(c.k, v); }
    },
    optedOut: subject => now('prospect', subject, 'opted_out')?.value === 'yes',
  };
}
