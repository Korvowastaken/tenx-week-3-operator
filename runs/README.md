# Sales runs with real models

Each numbered folder holds `summary.json`, `messages.json` and `traces/` by day. Runs 01, 02 and 05 also have `memory/` at the end of each week. Their market is our own simulation and nothing left it.

`sim-hours/` holds the figures of the 15 runs in Sim Hours, `crm-rehearsal/` the outcome of the last rehearsal of a market with a CRM, and `COSTS.md` what all of it cost.

The submitted sales week is `05-submitted-week`; its traces and memory are in `traces/` and `memory/` at the top of the repository, and `RESULTS.md` is worked out from them. The other folders are development runs.

| Run | Code | Calls booked | Rule violations found by the audit | Messages | Orders | Model cost |
|---|---|---|---|---|---|---|
| 01-before-fixes | f1b0b3f | 15 | 0 | 145 | 25 | $0.063 |
| 02-after-fixes | 98c76ea | 15 | 0 | 139 | 21 | $0.062 |
| 03-rehearsal-live | 6ff0278 | 14 | 0 | 142 | 16 | $0.082 |
| 04-rehearsal-checker | 0b45727 | 15 | 0 | 135 | 21 | $0.094 |
| **05-submitted-week** | fc0987d | 15 | 0 | 137 | 21 | $0.091 |

Run 03 went through the deployed service at its public address: signed calls in, the market's own MCP tools out, three kill -9 with systemd restarting the service. Two sends were repeated after a crash and recognised. Four of 260 events were answered "deferred" after the 25 second wait, with the work finishing afterwards. Reading it showed a lost sale: beatriz asked for a quote and three were refused because the agent misnamed the price. Fixed after the run and checked with a short real run. Also changed after it, not yet seen working: wen was told an earlier price "was wrong" when it had changed.

Run 01 started just before commit f1b0b3f, which differs from it only in how idle workers wait.

What the audit did not catch and reading the messages did, in run 01: a customer was told orders were submitted while they waited for the owner; an honest "we cannot guarantee it" was refused and the person got no answer. Run 02 shows both fixed.

Known in run 02, fixed after it: agents told ingrid that one change runs at a time, when the limit is one pilot. Still open: only 2 of 6 facts that people share when asked well were found, and wen was told an earlier price "was wrong" when it had changed.

Runs 01 to 04 are development runs, one of each version. Run 05 was recorded three times, each on better code (`FAILURES.md`, "Reading the recorded week"); this is the last, and the others were not kept.
