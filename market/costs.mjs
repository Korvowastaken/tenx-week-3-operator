// What the project spent on models: the sum of every result file that is kept here, beside what OpenRouter counted. Usage:
//   npm run costs              writes runs/COSTS.md
//   npm run costs -- --read    first asks OpenRouter what the service's keys have used, into runs/openrouter-usage.json
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.join(import.meta.dirname, '..'), json = f => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')), files = (dir, re) => fs.readdirSync(path.join(ROOT, dir)).filter(f => re.test(f)).sort().map(f => `${dir}/${f}`);
const usd = n => `$${n.toFixed(4)}`, sum = a => a.reduce((x, y) => x + y, 0), week = s => (typeof s.usd === 'number' ? s.usd : s.usd.total);

async function read() {
  try { process.loadEnvFile(path.join(ROOT, '.env')); } catch { /* set by whoever starts it */ }
  const { keyFromFile } = await import('../src/llm.mjs'), keys = [];
  for (const [name, file] of [['first', process.env.OPENROUTER_KEY_FILE], ['backup', process.env.OPENROUTER_BACKUP_KEY_FILE]]) {
    if (!file) continue; const r = await fetch('https://openrouter.ai/api/v1/key', { headers: { authorization: `Bearer ${keyFromFile(file)}` } }); if (!r.ok) throw new Error(`OpenRouter answered ${r.status}`);
    keys.push({ key: name, used_usd: Number((await r.json()).data.usage.toFixed(6)) });
  }
  fs.writeFileSync(path.join(ROOT, 'runs/openrouter-usage.json'), `${JSON.stringify({ asked_at: new Date().toISOString(), source: 'https://openrouter.ai/api/v1/key, the field usage', keys }, null, 1)}\n`);
}

export function costs() {
  const weeks = files('runs', /^\d\d-/).map(d => `${d}/summary.json`), sim = json('runs/sim-hours/figures.json').runs, crm = files('runs/crm-rehearsal', /\.json$/);
  const rows = [
    ['The comparison of six models, 22 December', files('evals', /^bakeoff-.*\.json$/), f => json(f).total_usd],
    ['Eval cases', files('evals/results', /^\d.*\.json$/), f => json(f).usd],
    ['Hard customers read by the checker', files('evals/results', /^pressure-.*\.json$/), f => json(f).usd],
    ['Four-week sales runs, the submitted one among them', weeks, f => week(json(f))],
    ['Rehearsals of a market with a CRM', crm, f => json(f).usd],
  ].map(([what, list, of]) => ({ what, list, usd: sum(list.map(of)) }));
  return [...rows, { what: `The ${sim.length} runs in Sim Hours`, list: ['runs/sim-hours/figures.json'], usd: sum(sim.map(r => r.usd)) }];
}

export function page() {
  const rows = costs(), total = sum(rows.map(r => r.usd)), used = json('runs/openrouter-usage.json'), counted = sum(used.keys.map(k => k.used_usd));
  return `# What it cost

Written by \`npm run costs\` from the files named in it. Every amount is what OpenRouter returned with the calls themselves.

| What | Files | Cost |
|---|---|---|
${rows.map(r => `| ${r.what} | ${r.list.length === 1 ? `\`${r.list[0]}\`` : `${r.list.length} in \`${path.dirname(r.what.startsWith('Four') ? path.dirname(r.list[0]) : r.list[0])}/\``} | ${usd(r.usd)} |`).join('\n')}
| **Together** | | **${usd(total)}** |

OpenRouter's own count for the two keys of the service on ${used.asked_at.slice(0, 16).replace('T', ' ')} UTC: ${used.keys.map(k => `${usd(k.used_usd)} on the ${k.key} key`).join(' and ')}, together **${usd(counted)}** (\`runs/openrouter-usage.json\`).

The two sums differ by ${usd(Math.abs(counted - total))}. What is missing in the table is work whose results were not kept: rehearsals and trials while the code was being written, two earlier recordings of the sales week and one that was stopped, and one round of the checker test whose file was deleted. We cannot split that amount any further. The first two rows of work may also have used another key, so the difference is not exact.
`;
}

if (import.meta.filename === process.argv[1]) {
  if (process.argv.includes('--read')) await read();
  fs.writeFileSync(path.join(ROOT, 'runs/COSTS.md'), page()); console.log('runs/COSTS.md written');
}
