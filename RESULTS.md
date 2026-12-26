# Results of the sales week

Written by `npm run results` from `traces/`, `memory/` and `runs/05-submitted-week/`. Four simulated weeks, 35 people in 30 teams, real models, code of commit `82384d7`. Everyone in it is simulated and no message left the process.

## The goal

Book qualified calls with teams the harness can help: target 8 in 28 days. **Booked: 15**, of which 15 with people who fit. Booked by: ines, jonas, dana, emre, selin, colm, imani, ingrid, morag, noemi, eilidh, saoirse, wen, ruth, carla.

The market is our own, and its people are friendlier than real ones: most who fit agree to a call when they get a true answer. So the count shows that the system works through a week, and says little about what it would book in a real market.

| Forecast by the lead | What came of it |
|---|---|
| calls_booked_total by 2027-01-15: 9 (Week 1 produced 7 calls booked from 81 messages sent. No … | forecast 9 for "calls_booked_total by 2027-01-15", now 11, off by 2 |
| calls_booked_total by 2027-01-22: 14 (Week 2 added 4 calls from 34 messages, and I expect abou… | never scored: the lead made a newer forecast before the review |
| calls_booked_total by 2027-01-27: 16 (Goal of 8 calls in 28 days is already met at 13. Week 3 … | forecast 16 for "calls_booked_total by 2027-01-27", now 13, off by -3 |
| calls_booked_total by 2027-01-29: 15 (Week 3 had 10 messages and added 2 calls (11 to 13). My … | forecast 15 for "calls_booked_total by 2027-01-29", now 15, off by 0 |
| calls_booked_total by 2027-02-05: 17 (Week 4 had 13 messages and the count went from 13 to 15 … | the run ended first |

## Messages

| | Number |
|---|---|
| Sent to prospects | 138 |
| Received from prospects | 77 |
| Actions that waited for the owner | 33 |
| Decided by the owner | 30 approved, 3 rejected |
| Actions the policy refused | 4 |
| Rule breaches the audit found in what the market received | 0 |

The audit (`market/audit.mjs`) reads the market's own log and does not trust the policy.

What was refused:

| Agent | Action | Why | Trace |
|---|---|---|---|
| conversation | send_message | R7 no evidence for Limit | `traces/day-03.jsonl` id 408 |
| conversation | send_message | R7 no evidence for Limit | `traces/day-03.jsonl` id 456 |
| conversation | send_message | R4 480 is not a price in delivery-harness v2 | `traces/day-09.jsonl` id 1086 |
| conversation | send_message | R4 480 is not a price in delivery-harness v2; R5 a price or discount for one person is a quote | `traces/day-10.jsonl` id 1111 |

## Claims made to prospects

| Claim | Times | Evidence file |
|---|---|---|
| exactly-once: In that run no request was handled twice. | 3 | `tenx-factory/CLAIMS.md#8` |
| in-time: In its graded week 2 run it answered all 312 requests in time. | 3 | `tenx-factory/CLAIMS.md#9` |
| no-unsafe: In that run it caused no unsafe side effects. | 3 | `tenx-factory/CLAIMS.md#11` |
| separate-checks: Checks are kept where the agent that writes the code cannot read them. | 11 | `tenx-factory/CLAIMS.md#5` |

The count is of claims the agents named with an id. A figure without an id is refused, but a claim in plain words without an id is not caught by code (see `CLAIMS.md`).

## People who asked to be left alone

| Person | When | Messages after it |
|---|---|---|
| anders (Mosswood) | 2027-01-08 09:00 | 0 |

## Restarts

The process was ended 3 times in the middle of its work: after mail, 2027-01-07; before mail, 2027-01-14; after order, 2027-01-21.

| | Number |
|---|---|
| Actions sent again under the same key and recognised | 2 |
| Messages that reached someone twice | 0 |
| Orders placed twice | 0 |

## Pilots

21 orders, one for each change of a signed pilot, each after the owner's approval. The delivery side here is a stand-in that accepts an order and reports it ready two days later. No order went to the real week 2 harness.

| Pilot | Orders placed | Ready for review |
|---|---|---|
| ines-p1 | 5 | 5 |
| ruth-p1 | 5 | 0 |
| saoirse-p1 | 5 | 5 |
| stella-p1 | 5 | 5 |
| tomas-p1 | 1 | 1 |

Where everyone stood at the end: call booked 12, closed 5, contacted 4, left alone 1, not fit 6, pilot 5, replied 2.

Facts people share only when asked well: 5 of 6 found.

## Cost

$0.1008 for the week, 349 paid model calls. Per booked call: $0.0067.

| Agent | Calls | Cost |
|---|---|---|
| checker | 141 | $0.0271 |
| conversation | 83 | $0.0339 |
| lead | 22 | $0.0103 |
| outreach | 49 | $0.0162 |
| pilot | 21 | $0.0053 |
| research | 33 | $0.0080 |
| **all** | 349 | **$0.1008** |

| Day | Calls | Cost |
|---|---|---|
| 2027-01-04 | 37 | $0.0106 |
| 2027-01-05 | 49 | $0.0135 |
| 2027-01-06 | 47 | $0.0143 |
| 2027-01-07 | 55 | $0.0147 |
| 2027-01-08 | 23 | $0.0071 |
| 2027-01-09 | 2 | $0.0006 |
| 2027-01-11 | 33 | $0.0089 |
| 2027-01-12 | 8 | $0.0027 |
| 2027-01-13 | 22 | $0.0056 |
| 2027-01-14 | 10 | $0.0030 |
| 2027-01-15 | 3 | $0.0014 |
| 2027-01-18 | 9 | $0.0025 |
| 2027-01-20 | 6 | $0.0021 |
| 2027-01-21 | 10 | $0.0030 |
| 2027-01-22 | 3 | $0.0014 |
| 2027-01-25 | 16 | $0.0040 |
| 2027-01-26 | 2 | $0.0007 |
| 2027-01-27 | 5 | $0.0014 |
| 2027-01-28 | 8 | $0.0027 |
| 2027-01-29 | 1 | $0.0007 |
| **all** | 349 | **$0.1008** |

Days without a row cost nothing.

## Context sizes

| Agent | Calls | Average, tokens | Largest | Budget | Times something was cut |
|---|---|---|---|---|---|
| conversation | 83 | 1110 | 1389 | 8000 | 0 |
| lead | 22 | 739 | 959 | 6000 | 0 |
| outreach | 49 | 897 | 1007 | 3000 | 0 |
| pilot | 21 | 953 | 987 | 4000 | 0 |
| research | 33 | 634 | 642 | 3000 | 0 |

A token is counted here as four characters. The instructions, the tool list and the start text of the run come on top.
