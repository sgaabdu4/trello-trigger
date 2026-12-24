# Full types for the server, the page and the tests

Status: Complete

## Outcome + scope

Every file passes the strict type check with no recorded finding left. Data that comes from outside is first read as an object with unknown fields. Non-goals: the look of the page, new features and package versions.
Journeys: N/A — no taps, typed fields, screens or messages change.

## Sources + coverage

Sources: N/A — the request to repair the recorded type findings is the only source.
Deliverables: None

## Repository context

Owners: `src/untrusted.mjs` (new) reads outside data and thrown values; `types/internal.d.ts` holds the shared types; `src/`, `worker/`, `scripts/`, `public/` and `test/` use them.
Same cause: N/A — missing types, no wrong behaviour.
Single source: The message of a thrown value was read in 13 places in the same way; `errorText` in `src/untrusted.mjs` now holds it. The free port of a test server was read in two places; `listen` in `test/helpers.mjs` holds it.

## Decisions + authorization

Blockers: None
Handoff: Approval
Authority: The owner asked on 2026-12-24 for all repairs in the projects. A merge here deploys nothing.

- A request body that is not an object is read as empty, so it gets the normal refusal and not a server error.
- A coordinator without a prompt is refused before anything is sent; the log names the reason. An SMTP setup without a sender, recipient or port is refused with a clear message.

## Acceptance + steps

- [x] Logic: outside data gives fields only for objects, and any thrown value gives a readable message → `test/untrusted.test.mjs::asRecord gives fields only for objects` and `test/untrusted.test.mjs::errorText reads a message, or the thrown value itself` pass.
- [x] Logic: empty thread entries are dropped and a run without a prompt or an SMTP setup without a sender is refused → `test/untrusted.test.mjs::the T3 client drops empty thread entries and refuses a run without a prompt` and `test/untrusted.test.mjs::an SMTP setup without a sender is refused before anything is sent` pass.
- [x] Logic: sign-in, access rules and the page work as before → `test/server.test.mjs::Cloudflare Access verifier enforces RS256 JWT signature, aud, iss, exp, and email allowlist`, `test/worker.test.mjs::Cloudflare Worker enforces OTP login, signed cookies, CSRF, /internal block, and POST forwarding` and `test/ui.test.mjs::public/app.js hydrates boot state, renders cards across phases, and handles owner Manage toggle` pass.
- [x] Logic: no type finding is left → N/A — no behaviour test can prove a type; `tsc --noEmit` reports nothing and `hard-eng.debt.json` holds no types line.

## Baseline + execution

Result: Passed
Evidence: On `origin/main` 40c40fd, `tsc --noEmit` reported 346 findings, all recorded as old, and `node --test test/*.test.mjs` passed 18 of 18.
Execution: One builder; a separate reviewer that did not write the change.

## Risks + recovery

Risk: reading outside data in a new way could refuse something that worked. The sign-in, Worker, server and page tests cover these paths. Recovery: revert the merge commit.

## ux_reference

N/A — unchanged: ![Before](.hard-eng/browser/before-768.png) ![After](.hard-eng/browser/after-768.png) — the board list with two example boards, equal bytes at 390, 768 and 1280 px

## Verification

Result: Passed
Evidence: `tsc --noEmit` reports nothing, 23 of 23 tests pass on Node and Bun 1.4.3, and `python3 .hooks/hard-eng.py check --full --base origin/main` passes. The record of old findings fell from 552 to 241 lines. A separate reviewer sent 11 kinds of request bodies to the old and the new server: only an empty JSON value differs, as named above.
E2E: N/A — no journey changes; the page test drives the real `public/app.js`.
Real service: N/A — no outside service is called by the tests.
AI calls: N/A — none.
Retro: The review found that an email failure without a message lost its text; a test now holds it.

Delivery target: Merge
Delivery: Pending — pull request to `main`; the merge deploys nothing.
