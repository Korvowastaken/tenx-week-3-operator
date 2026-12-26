# What it cost

Written by `npm run costs` from the files named in it. Every amount is what OpenRouter returned with the calls themselves.

| What | Files | Cost |
|---|---|---|
| The comparison of six models, 22 December | 6 in `evals/` | $0.1185 |
| Eval cases | 17 in `evals/results/` | $2.4222 |
| Hard customers read by the checker | 8 in `evals/results/` | $0.0979 |
| Four-week sales runs, the submitted one among them | 5 in `runs/` | $0.3922 |
| Rehearsals of a market with a CRM | 2 in `runs/crm-rehearsal/` | $0.2024 |
| The 16 runs in Sim Hours | `runs/sim-hours/figures.json` | $0.3538 |
| **Together** | | **$3.5870** |

OpenRouter's own count for the two keys of the service on 2026-12-26 11:40 UTC: $3.2649 on the first key and $2.8261 on the backup key, together **$6.0910** (`runs/openrouter-usage.json`).

The two sums differ by $2.5040. What is missing in the table is work whose results were not kept: rehearsals and trials while the code was being written, two earlier recordings of the sales week and one that was stopped, and one round of the checker test whose file was deleted. We cannot split that amount any further. The first two rows of work may also have used another key, so the difference is not exact.
