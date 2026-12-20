# Add GitHub Actions Hard Eng CI Workflows

Status: Complete

## Outcome + scope

Add the generated Hard Eng GitHub Actions workflows (`.github/workflows/hard-eng.yml` and `.github/workflows/pr-text.yml`), enable `actionlint`, `zizmor`, and `shipping.pre_push_checks: "ci"` in `hard-eng.gates.json`, and pay down at least 10% of recorded pre-install type debt (`hard-eng.debt.json`: `<= 624` findings from `693`, actual `552`) by adding JSDoc types to `src/config.mjs`, `src/discover.mjs`, `src/t3.mjs`, `src/otp.mjs`, `scripts/setup.mjs`, and `worker/index.mjs`, plus tighten the reload inspection test in `test/worker.test.mjs`. Non-goals: no runtime behavior or UI changes.
Journeys: N/A — CI workflows and static JSDoc types only; no user-facing screen or flow changes.

## Sources + coverage

Sources: user approval in this session ("yes okay" to install Hard Eng gates and CI in `trello-trigger`), read in full.
Reviewer: N/A — single short user request.
Deliverables: None

- Hard Eng CI workflows: In scope — `actionlint` and `zizmor` gates pass against `.github/workflows/hard-eng.yml` and `.github/workflows/pr-text.yml`
- Type debt burn-down: In scope — JSDoc type annotations shrink `hard-eng.debt.json` by at least 10% (`<= 624` recorded findings) while all 18 unit/Worker/UI tests and performance budget pass

## Repository context

Owners: `.github/workflows/hard-eng.yml` and `.github/workflows/pr-text.yml` (Hard Eng GitHub Actions workflows); `hard-eng.gates.json` (`pre_push_checks: "ci"`, `actionlint`, `zizmor`); `src/config.mjs`, `src/discover.mjs`, `src/t3.mjs`, `src/otp.mjs`, `src/server.mjs`, `scripts/setup.mjs`, `worker/index.mjs`, `types/internal.d.ts`, `test/worker.test.mjs` (JSDoc type debt burn-down and reload inspection assertion); `hard-eng.debt.json` (shrink-only debt record).
Same cause: N/A — CI workflow enablement and static type debt paydown, not a bug fix.
Single source: Workflow files come directly from Hard Eng's generated template (`setup.sh`), and shared Worker/service/CLI types live in `types/internal.d.ts`.

## Decisions + authorization

Blockers: None
Handoff: Approval
Authority: Autonomous — user approved configuring Hard Eng gates and GitHub Actions CI in `trello-trigger`.

## Acceptance + steps

- [x] Logic: `actionlint` and `zizmor` gates pass against `.github/workflows/hard-eng.yml` and `.github/workflows/pr-text.yml` → N/A — verified by `python3 .hooks/hard-eng.py check --full --plan-stage Complete`
- [x] Logic: JSDoc type annotations shrink `hard-eng.debt.json` by at least 10% (`<= 624` recorded findings) while all 18 unit/Worker/UI tests and performance budget pass → `test/worker.test.mjs::Cloudflare Worker enforces OTP login, signed cookies, CSRF, /internal block, and POST forwarding`, `test/discover.test.mjs::discoverBoards finds trello.json repos, detects logos, copies safely, and writes 0600 targets.json`
- [x] Logic: reload test waits for startup state event and asserts `reloaded-board` inspection without calling `pollAll()` manually → `test/worker.test.mjs::register-target.mjs registers and removes targets and src/index.mjs starts/reloads cleanly`

## Baseline + execution

Result: Passed
Evidence: On `origin/main` (`bca2d9b`), `python3 .hooks/hard-eng.py check --full` passed with 693 recorded debt items, and `node --test test/*.test.mjs` passed 18/18.
Execution: Commit plan first, add Hard Eng CI workflows and `actionlint`/`zizmor`/`pre_push_checks: "ci"`, add JSDoc types across `src/config.mjs`, `src/discover.mjs`, `src/t3.mjs`, `src/otp.mjs`, `scripts/setup.mjs`, and `worker/index.mjs`, tighten `test/worker.test.mjs` reload inspection assertion, re-run `adopt`, verify `check --full`, pass challenge review, open PR, wait for green GitHub Actions CI, and merge.

## Risks + recovery

Adding JSDoc types makes zero runtime behavior changes and is verified by all 18 tests on both Node and Bun. Recovery: revert the PR merge commit on `main`.

## ux_reference

N/A — no UI files (`public/**` or `worker/login-assets.mjs`) are modified.

## Verification

Result: Passed
Evidence: `python3 .hooks/hard-eng.py adopt` reduced `hard-eng.debt.json` from 693 to 552 findings (20.3% reduction, beating the 624 limit; type debt dropped from 451 to 310 with zero new findings); `actionlint`, `zizmor`, `shellcheck`, `format-lint`, `focused-tests`, `typing-style`, `tests` (18/18), `performance`, `freshness`, `vulnerabilities`, `secrets-files`, `secrets-history`, and `node --test test/*.test.mjs` (18/18) all passed; verified with `python3 .hooks/hard-eng.py check --full --plan-stage Complete --base origin/main`.
E2E: N/A — no screen or runtime behavior changed.
Real service: N/A — no external network service called by tests.
AI calls: N/A — no AI or paid-media calls in `trello-trigger`.
Retro: None — CI workflow onboarding and type debt paydown.

Delivery target: PR
Delivery: Pending — open PR and verify GitHub Actions `hard-eng` and `pr-text` pass green.
