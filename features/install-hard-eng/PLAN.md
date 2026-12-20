# Install Hard Eng Gates and CI

Status: Complete

## Outcome + scope

Install Hard Eng into `trello-trigger`, configure `hard-eng.gates.json` (shipping policy, Bun LCOV/JUnit test coverage gate + native Node test coverage verification, per-route performance test, security/secret/lint/type/dead-code gates), add `PRODUCT.md`, `DESIGN.md`, `UI-LIBRARY.md`, `types/internal.d.ts`, and `biome.json`, add tests covering the Worker, service worker, CLI registration, and UI hydration so line coverage clears 70% with zero runtime dependencies, and adopt pre-install findings under `HE-DEBT-SHRINK-ONLY`. Non-goals: no change to live UI appearance or runtime architecture.
Journeys: N/A — engineering harness and test setup; no user-facing screen or message flow changes.

## Sources + coverage

Sources: user request in this session ("yes okay" to install Hard Eng into `trello-trigger`), read in full.
Reviewer: N/A — single short user request.
Deliverables: None

- DESIGN.md initial tokens: Proposal — create `DESIGN.md` with YAML front matter tokens matching existing `public/ui/tokens.css`; yes — user, this session ("yes okay")

## Repository context

Owners: `hard-eng.gates.json` (gate and shipping configuration); `biome.json`, `.fallowrc.json`, `tsconfig.json`, `types/internal.d.ts` (linter, dead-code, and typecheck configs/types); `PRODUCT.md`, `DESIGN.md`, `UI-LIBRARY.md`, `public/ui/tokens.css` (product/design docs and CSS tokens); `test/helpers.mjs`, `test/worker.test.mjs`, `test/ui.test.mjs`, `test/performance/server.perf.test.mjs` (unit, UI, and performance tests).
Same cause: N/A — initial Hard Eng onboarding rather than a bug fix.
Single source: CSS custom property tokens live in `public/ui/tokens.css` and are loaded before `public/styles.css`; searched `public/` for duplicate `:root` blocks and removed the old copy from `public/styles.css`.

## Decisions + authorization

Blockers: None
Handoff: Approval
Authority: Autonomous — user approved installing Hard Eng and configuring gates/CI in `trello-trigger` in this session.

## Acceptance + steps

- [x] Logic: unit suite with LCOV + JUnit reports covers all production files above the 70% line-coverage minimum → `test/worker.test.mjs::Cloudflare Worker enforces OTP login, signed cookies, CSRF, /internal block, and POST forwarding`, `test/ui.test.mjs::public/app.js hydrates boot state, renders cards across phases, and handles owner Manage toggle`
- [x] Logic: performance suite verifies SSR index and `/api/status` p95 latency stays under 50ms → `test/performance/server.perf.test.mjs::SSR index and /api/status meet p95 latency budget under 50ms`
- [x] Logic: `format-lint`, `focused-tests`, `typing-style`, `lockfile`, `freshness`, `vulnerabilities`, `shellcheck`, `secrets-files`, `secrets-history`, and adopted pre-install debt pass `python3 .hooks/hard-eng.py check --full` → N/A — verified directly by running `python3 .hooks/hard-eng.py check --full`

## Baseline + execution

Result: Passed
Evidence: On `origin/main` (`256261e`), `npm test` passed (`14 passed`, 0 failures) prior to Hard Eng installation.
Execution: Configure gates, add missing tests and token file, format with Biome, run `python3 .hooks/hard-eng.py adopt` for pre-install findings, verify `check --full`, push to `main`, and rerun Hard Eng setup to generate `.github/workflows/hard-eng.yml`.

## Risks + recovery

Extracting `public/ui/tokens.css` requires serving `/ui/tokens.css` in `src/server.mjs` and linking it in `public/index.html`; verified in tests and on the host deployment. Recovery: revert the onboarding commits on `main`.

## ux_reference

N/A — unchanged: ![Before](.hard-eng/browser/before-1280.png) ![After](.hard-eng/browser/after-1280.png) — dashboard / idle state

## Verification

Result: Passed
Evidence: `python3 .hooks/hard-eng.py adopt` passed all mandatory gates (`lockfile`, `shellcheck`, `format-lint`, `focused-tests`, `typing-style`, `tests` via `bun run test:coverage` — 18 passed with >71% line coverage, `performance` via `bun run test:performance` — per-route p95 < 50ms, `freshness`, `vulnerabilities`, `secrets-files`, `secrets-history`) and recorded 693 strictly pre-install findings in `hard-eng.debt.json` (zero findings from `DESIGN.md`, `types/internal.d.ts`, `test/helpers.mjs`, or any new test file); native Node coverage (`node --test --experimental-test-coverage test/*.test.mjs`) passed 18/18 with 77.76% line coverage; before/after browser captures at 390px, 768px, and 1280px are byte-for-byte identical; verified with `python3 .hooks/hard-eng.py check --full --plan-stage Complete --base origin/main`.
E2E: N/A — no screen behavior changed; unit, Worker, UI hydration, performance tests, and equal before/after captures verify all routes and assets.
Real service: N/A — no external network service called by tests or Hard Eng setup.
AI calls: N/A — no AI or paid-media calls in `trello-trigger`.
Retro: None — initial Hard Eng install with no escaped bug; adding `@types/node` as a dev-only dependency created a valid `bun.lock` for freshness/OSV while keeping runtime dependencies at zero.

Delivery target: PR
Delivery: Pending — push to `main` and confirm GitHub Actions workflow passes.
