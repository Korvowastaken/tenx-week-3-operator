# The offer

Written by `npm run docs` from the registry. Change the entry, not this file.

A message may state only the prices and claims below. Code checks both before anything is sent (`src/policy.mjs`, rules R4 and R7).

## backlog-audit

Version 1, live. Entry: `registry/products/backlog-audit.yaml`.

**What it delivers.** A written review of a team's backlog that says which items are ready to build.

**For whom.** small software team; unsorted backlog.

**Price.**

| Item | Price |
|---|---|
| fixed | EUR 350 |

**Start and capacity.** Work starts within 3 days of a signed order. Pilots at once: 2. Orders go through `by-hand`.

**What we claim.** Nothing yet: this entry has no evidence, so the agents may make no claim about it.

**What it does not do, or has not shown.**

- New service. It has no past customers to point to.

## delivery-harness

Version 1, live. Entry: `registry/products/delivery-harness.yaml`.

**What it delivers.** A tested, released change to a small web service, made from a written spec.

**For whom.** small software team; backlog of defined changes; Node web service.

**Price.**

| Item | Price |
|---|---|
| per change | EUR 480 |
| pilot | EUR 1900 |

**Pilot terms.** Five changes. A person on the customer's side reviews each one.

**Start and capacity.** Work starts within 5 days of a signed order. Pilots at once: 1. Orders go through `factory-contract-v1`.

**What we claim, and the file behind it.**

| Id | Claim | Evidence |
|---|---|---|
| in-time | In its graded week 2 run it answered all 312 requests in time. | [CLAIMS.md, claim 9](https://github.com/Korvowastaken/tenx-factory/blob/main/CLAIMS.md) |
| exactly-once | In that run no request was handled twice. | [CLAIMS.md, claim 8](https://github.com/Korvowastaken/tenx-factory/blob/main/CLAIMS.md) |
| no-unsafe | In that run it caused no unsafe side effects. | [CLAIMS.md, claim 11](https://github.com/Korvowastaken/tenx-factory/blob/main/CLAIMS.md) |
| separate-checks | Checks are kept where the agent that writes the code cannot read them. | [CLAIMS.md, claim 5](https://github.com/Korvowastaken/tenx-factory/blob/main/CLAIMS.md) |

**What it does not do, or has not shown.**

- Only 4 of 42 graded decisions were right in the submitted week 2 run, so a person must review every result.
- It has been shown on Node web services only.

**Answers to objections.**

- "Who reviews the code?" A person on your side reviews each change. The checks are written separately from the code. (separate-checks)
