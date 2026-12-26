# The operator agent

A team of agents that sells what its owner registers. A lead agent plans; four specialists research teams, write first notes, hold conversations and run paid pilots. Every action passes the owner's rules before it happens. Every prospect in this repository is simulated.

## What to read

| Document | What it answers |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | which agents there are, why they are split this way, how a run survives a crash |
| [CONTEXT.md](CONTEXT.md) | what each agent sees, where each fact lives, what happens when it gets too long |
| [OFFER.md](OFFER.md), [RULES.md](RULES.md) | what is sold and under which rules. Written from the registry |
| [RESULTS.md](RESULTS.md), [AUTONOMY.md](AUTONOMY.md) | what happened in the submitted sales week, and what the system did alone. Written from the week's files |
| [FAILURES.md](FAILURES.md) | what went wrong, and the numbers before and after each fix |
| [CLAIMS.md](CLAIMS.md) | each claim with its file, the known gaps and open faults, and a note to the owner |
| [runs/sim-hours/README.md](runs/sim-hours/README.md) | the 15 runs in Sim Hours: grades, what cost the points, models and costs |
| [runs/COSTS.md](runs/COSTS.md) | what the whole project spent on models |

## Run it

Node 22 or later. `npm install`, then:

| Command | What it does |
|---|---|
| `npm test` | all tests: the core, the front door over real HTTP, faults of every kind, and four simulated weeks with a scripted model. About three minutes, no key needed. Nine tests are marked as open: they show the faults listed in `CLAIMS.md` |
| `npm run check` | checks every registry entry against its schema |
| `npm run week -- --out runs/one` | the four-week sales run with real models. `--days 3` for less, `--cap 0.5` to limit dollars, `--model scripted` for a free rehearsal |
| `npm run docs`, `npm run results` | write OFFER.md and RULES.md from the registry, and RESULTS.md and AUTONOMY.md from the submitted week |
| `npm run simhours`, `npm run costs` | write the page about the Sim Hours runs and the one about costs from the files in `runs/` |
| `npm run rehearse -- --out var/reh --model scripted` | the same four weeks through the front door: the service as its own process, the market behind MCP, three kill -9. `--live` uses the deployed service and real models |
| `npm run dev` | the live viewer on http://localhost:8791, this machine only. Follows a practice run, or the deployed service's Sim Hours session, as it happens. It only reads. `deploy/tenx-viewer.service` keeps it running; then there is no need to start it |
| `npm run evals` | 33 situations, 5 times each, with real models, plus the five interim scenarios with and without their protection. About $0.26 and five minutes. `--one-agent` merges the specialists. `--k`, `--only`, `--cap`, and `--version <commit>` to test an older version |
| `npm run view` | builds `var/viewer/viewer.html` from the recorded runs: every customer across the days, what happened, when and why. `-- --live` does the same for the current session |
| `npm start` | the front door Sim Hours calls (`operator` contract 1), on port 8790 |
| `npm run owner -- list` | what waits for the owner. Also `status`, `approve <id>`, `reject <id> <why>`, `price <product> <item> <new price>`, `forget <person>`, `stop`, `resume` |

Secrets are read from files outside the repository: `OPENROUTER_KEY_FILE` (named in `.env`), `OPENROUTER_BACKUP_KEY_FILE` (optional; the service switches to it when the first key has no credit left) and `OPERATOR_SECRET_FILE` (default `~/.secrets/operator-signing-secret`).

## Where things are

| Path | What |
|---|---|
| `registry/` | the owner, products and agents as YAML entries, checked by `src/registry.mjs` |
| `src/operator.mjs` | the executor: one loop for every agent, events, approvals, recovery, kill switch |
| `src/policy.mjs` | the tier of every action, and the rules no agent record can loosen |
| `src/context.mjs` | what each agent sees, from where, within its token budget |
| `src/pipeline.mjs` | where each prospect stands and what is due, computed in code |
| `src/memory.mjs`, `src/store.mjs` | memory in three scopes, and the SQLite file that survives a restart |
| `src/reading.mjs` | what code can see in a text: a wish to be left alone, automatic replies, claims; and in ours, discounts and promises |
| `src/explain.mjs` | what the owner sees beside a request: what the person said, what stands behind the text, what a no does |
| `src/change.mjs` | puts the owner's change of a price or rule in force at once; an unclear change makes messages with a price wait |
| `src/factory.mjs` | the owner's real week 2 harness as the delivery channel, off by default |
| `src/frontdoor/` | the signed MCP server, one session per run, and the client for the world's own tools |
| `market/` | 30 teams, the owner's script, the four-week runner, and an audit that does not trust the policy |
| `viewer/` | turns a run's trace into a story (`story.mjs`), the page that shows it (`page.html`) and the live server (`server.mjs`) |
| `memory/`, `traces/` | the submitted sales week: memory at the end of each week, and every step by day |
| `runs/` | the submitted week's messages and summary, the earlier four-week runs, the figures of the Sim Hours runs, and the costs |
| `evals/` | the cases, the runner, the results by version, and the model bake-off behind `config/models.json`. `FAILURES.md` explains what they found |

## The market week

`src/frontdoor/world.mjs` reads the world's tool list at the start of a session and picks a tool for each job: send, book, order, ask the owner, tell the owner, list prospects. `var/frontdoor.jsonl` shows what it picked, and `var/sessions/<run>/tools.json` holds the full list. If a pick is wrong, name the tool in `config/world-map.json`: `{"send": {"tool": "crm_send", "args": {"text": "body_md"}}}`. A job with no tool fails and goes to the owner.

When a service is down, the work is tried again until it is back, and the owner is told once that it is late. A 503 is read as "may have happened", because a service can do the work and lose the answer: it is sent again only under its key. Without a key, the world's mailbox or calendar is searched for it, and if that does not show it, the owner decides. Requests to the owner are sent again until they arrive, and a decision is saved before it is carried out. `test/outage.test.mjs` covers all of this.

A market with a CRM (the tools `crm_list_leads`, `crm_upsert_lead` and `world_channel_send`) gets an adapter of its own, `src/frontdoor/market.mjs`. At the start it reads the owner's pages, writes their prices and evidence into the run's own copy of the registry, and asks the owner's people for the rules the pages leave out. One agent, `account`, then looks after each person. A second agent, `order-checker`, has to find the customer's own words before a pilot is ordered. `src/stages.mjs` decides an account's stage in the CRM, and `src/prices.mjs` reads the prices in a text. `node market/crm-week.mjs` rehearses four weeks of such a market in memory with real models: under three minutes and $0.10 (`runs/crm-rehearsal/`).

The daily model limit ($1, in `registry/owner/owner.yaml`) counts market days and real days, because a market can play a week in an afternoon.

## The real week 2 harness

A market with its own delivery service, as in the graded week, always gets the pilot orders, and the week 2 harness does not run. Where a market has none, orders can go to the real harness ([tenx-factory](https://github.com/Korvowastaken/tenx-factory)). A real build uses the owner's own model subscriptions, so this is off until `OPERATOR_FACTORY_FILE` names a file outside the repository:

`{"url": "https://…/mcp", "secret_file": "…", "world": {"mcp_url": "…", "factory_token": "…"}, "max_orders": 1}`

`world` is the client's systems, which the harness reads and builds against. Each order waits for the owner first. One is built at a time, and `max_orders` limits how many a run may place. A failed build goes to the owner, not the customer, and stops the rest of that pilot. `test/factory.test.mjs` covers this against a small stand-in server. No full build has been ordered through this agent yet.

## Credits

The code here is our own, without an agent framework. Libraries: `yaml` and `zod`. Requests are signed with the Standard Webhooks scheme.

Models run through OpenRouter (`config/models.json`):

| Model | Used by |
|---|---|
| Mistral 5 Flash | research, outreach, conversation, pilot, checker |
| Claude Haiku 5.5 | lead, account, order-checker |
| GPT-6 Luna | the stand-in when the first choice does not answer |

They were picked from six by the bake-off in `evals/bakeoff-*.json`: in its last round Mistral and Haiku passed 30 of 30 tries and Luna 29 of 30. How often each was used, with tokens and costs, is in `RESULTS.md` and `runs/sim-hours/README.md`.
