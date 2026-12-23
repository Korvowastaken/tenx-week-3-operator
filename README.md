# The operator agent

`npm test` runs it against fake services with a scripted model. `npm run check` validates the registries. Node 22 or later.

| Path | What |
|---|---|
| `registry/` | the owner, products and agents as YAML entries, checked against the schemas in `src/registry.mjs` |
| `src/operator.mjs` | the executor: one loop for every agent, events, approvals, recovery, kill switch |
| `src/policy.mjs` | the tier of every action, and the rules no agent record can loosen |
| `src/context.mjs` | what each agent sees, from where, within its token budget |
| `src/memory.mjs`, `src/store.mjs` | memory in three scopes, and the SQLite file that survives a restart |
| `test/core.test.mjs` | the five interim failures first, then crashes, claims, limits and forgetting |

Models: `config/models.json`, chosen by `evals/bakeoff.mjs` (results in `evals/`). The key is read from the file named by `OPENROUTER_KEY_FILE` in `.env`, which git ignores.

Not built yet: the Sim Hours front door, the 30-team market, the four-week sales run and the evals on repeated runs.
