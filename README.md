# Board Check (`trello-trigger`)

> A tiny, zero-dependency, locked-down PWA for triggering on-demand [T3 Code](https://t3.codes) Trello coordinator runs—with live stage tracking, 6-digit Email OTP sign-in, finish notifications, and an owner-only board manager.

![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-15803D?style=flat-square)
![Dependencies: 0](https://img.shields.io/badge/dependencies-0-141413?style=flat-square)
![Edge: Cloudflare Workers VPC](https://img.shields.io/badge/edge-Cloudflare%20Workers%20VPC-1D4ED8?style=flat-square)
![License: MIT](https://img.shields.io/badge/license-MIT-62605B?style=flat-square)

---

## Why This Exists

Giving a teammate or client direct access to your T3 Code host exposes every project, thread, and repo on your machine—and running automated Trello coordinator loops on a timer burns tokens even when nothing changed on the board.

**Board Check** sits in front of your host machine as a thin, zero-trust trigger layer:

- **One safe action per board** — Authorized users can only click **Start Check** for explicitly enabled boards and watch live progress (`Check → Work → Done`). Internal T3 thread IDs, filesystem paths, and host credentials never leave your machine.
- **Manual-first, zero wasted tokens** — Every trigger explicitly instructs the coordinator to keep recurring schedules disabled (`enabled: false`), and the server drops to **0% CPU / zero polling** whenever no runs or browser tabs are active.
- **Private by default** — Your host binds strictly to `127.0.0.1:4321` with zero inbound ports open, reachable only through a private Cloudflare Tunnel + VPC Service behind a Cloudflare Edge Worker that enforces 6-digit Email OTP login and signed 30-day `__Host-` session cookies.
- **Self-service board management** — Owners can toggle newly created Trello repos live from the built-in **Manage** sheet, run one CLI command (`npm run register`), or send `SIGHUP` for zero-downtime hot reload.

---

## Architecture

```mermaid
flowchart LR
    User["Teammate / Owner<br/>Browser or Installed PWA"]
    Worker["Cloudflare Edge Worker<br/>(worker/index.mjs)<br/>Email OTP + HMAC __Host- Cookie<br/>Strict CSP + Same-Origin Check"]
    Tunnel["Cloudflare Tunnel<br/>Private VPC Service<br/>(Outbound-only, 0 open ports)"]
    Origin["Node.js Origin Server<br/>(127.0.0.1:4321, 0 npm deps)<br/>X-Origin-Token + Allowlist + CSRF<br/>SSE Live Stream + State Machine"]
    T3["T3 Code CLI & Git Lease<br/>t3 thread show / send / list<br/>.git/trello-coordinator/lease"]
    Email["Resend API or SMTP<br/>6-Digit OTP + Run-Finished Alerts"]

    User -- "HTTPS + SSE" --> Worker
    Worker -- "Private VPC<br/>+ X-Origin-Token<br/>+ X-Authenticated-Email" --> Tunnel
    Tunnel --> Origin
    Origin -- "execFile (no shell)" --> T3
    Origin -- "HTTPS / TLS" --> Email
    Email -. "Inbox alert + Trello link" .-> User
```

---

## Features

| Area                           | What You Get                                                                                                                                                                                                                                                  |
| :----------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Flat Light-Mode PWA**        | Calm, zero-gradient light UI installable on Android & iOS Home Screen (`manifest.webmanifest` + minimal pass-through `sw.js`). Instant first paint via server-embedded `__BOOT_STATE__` (no blank loading flash).                                             |
| **Multi-Turn Run Tracking**    | Tracks both the T3 coordinator thread status _and_ `.git/trello-coordinator/lease` + delegated background tasks / watched PRs so the button stays locked across multi-turn worker runs and debounces completion (`SETTLE_POLLS=2`) before notifying once.     |
| **Adaptive 0% Idle CPU**       | Sleeps completely when idle with no open tabs. Polls gently (`60s`) only while a tab is open, switches to fast per-target polling (`6s`) only for active boards, and pre-gzips all static assets in memory at startup.                                        |
| **Email OTP & Notifications**  | Built-in single-use 6-digit Email OTP sign-in (with anti-enumeration responses, 5-attempt lockout, and 30-day HMAC-SHA256 `__Host-` session cookies) plus run-finished emails with a direct Trello board link via **Resend** or **direct TLS/STARTTLS SMTP**. |
| **Owner `Manage` Sheet & CLI** | Owners listed in `ADMIN_EMAILS` get a **Manage** button in the footer that scans `SCAN_DIRS` for repos containing `trello.json`, matches their T3 coordinator thread, copies the project logo, and hot-reloads `targets.json` with zero restarts.             |
| **Zero Dependencies**          | Runs on pure Node.js >= 20 built-in modules (`node:http`, `node:crypto`, `node:tls`, `node:zlib`, `node:child_process`)—nothing to install on your host machine.                                                                                              |

---

## Quick Start

### Prerequisites

- **Node.js 20+** on your host machine (Linux server or macOS)
- **[T3 Code](https://t3.codes) CLI (`t3`)** installed and signed in on that host
- One or more project repos with a `trello.json` file and a T3 Code coordinator thread
- A **Cloudflare** account (free tier works: Workers + Zero Trust Tunnel + VPC Service)
- A **Resend** API key (free tier: 3,000 emails/month) **or** an SMTP account (e.g. Gmail App Password)

### 1. Clone and Configure Locally (1-Command Setup)

```bash
git clone https://github.com/sgaabdu4/trello-trigger.git
cd trello-trigger

# Writes 0600 .env (auto-generating ORIGIN_SHARED_SECRET), registers your first board,
# copies its logo, installs the systemd/launchd service, and writes trigger.json:
npm run setup -- \
  --project ~/Workspaces/my-project \
  --owner-name YourName \
  --admin-emails you@example.com \
  --allowed-emails you@example.com,colleague@example.com \
  --email-from "Board Check <notifications@yourdomain.com>" \
  --resend-key-file /path/to/resend-api-key.txt
```

> **Tip:** Prefer editing files by hand? Copy `.env.example` → `.env` and `targets.example.json` → `targets.json` (`chmod 600 .env targets.json`), generate a secret with `openssl rand -hex 32`, and run `npm run register -- --project ~/Workspaces/my-project`. `targets.json`, `.env`, `worker/wrangler.jsonc`, and `public/logos/*` are all gitignored so your local board IDs, secrets, and client logos never enter git.

Run the test suite to verify everything locally:

```bash
npm test
```

### 2. Run as a Background Service on Your Host

#### Linux (`systemd` user service — recommended for always-on servers)

```bash
bash scripts/install-systemd.sh
```

This installs and starts `~/.config/systemd/user/trello-trigger.service` (with `ExecReload=/bin/kill -HUP $MAINPID`) and writes `~/.config/trello-coordinator/trigger.json` for external tool discovery.

#### macOS (`launchd` LaunchAgent)

```bash
bash scripts/install-launchd.sh
```

This installs `~/Library/LaunchAgents/com.t3code.trello-trigger.plist` (and optionally a `cloudflared` tunnel agent if `TUNNEL_ID` is set in `.env`).

### 3. Deploy the Private Cloudflare Tunnel + Edge Worker

1. **Create a Cloudflare Tunnel** and run `cloudflared` on your host machine pointing at `http://127.0.0.1:4321` (using a **Cloudflare VPC Service** so the tunnel never needs a public hostname or DNS record):

   ```bash
   # Create a VPC Service bound to your Tunnel (via Cloudflare Dashboard or Wrangler)
   npx wrangler vpc service create trello-trigger-origin \
     --type http \
     --tunnel-id <YOUR_TUNNEL_ID> \
     --ipv4 127.0.0.1 \
     --http-port 4321
   ```

2. **Configure Wrangler** from the template:

   ```bash
   cp worker/wrangler.example.jsonc worker/wrangler.jsonc
   ```

   Replace `YOUR_VPC_SERVICE_ID` in `worker/wrangler.jsonc` with the VPC Service ID returned above.

3. **Set the two Worker secrets** (`ORIGIN_SHARED_SECRET` must match `.env`; `SESSION_SECRET` is a second independent random hex string):

   ```bash
   npx wrangler secret put ORIGIN_SHARED_SECRET --config worker/wrangler.jsonc
   npx wrangler secret put SESSION_SECRET --config worker/wrangler.jsonc
   ```

4. **Deploy the Worker**:

   ```bash
   npx wrangler deploy --config worker/wrangler.jsonc
   ```

5. Optional: save your live Worker URL as `APP_URL=https://trello-trigger.<subdomain>.workers.dev` in `.env` and re-run `scripts/install-systemd.sh` (or `install-launchd.sh`) so `~/.config/trello-coordinator/trigger.json` records it.

> **Alternative:** If you prefer Cloudflare Zero Trust Access instead of the built-in Email OTP Worker, set `REQUIRE_ORIGIN_TOKEN=false`, `REQUIRE_CF_ACCESS=true`, `CF_ACCESS_TEAM_DOMAIN`, and `CF_ACCESS_AUD` in `.env`. The server verifies Cloudflare Access RS256 JWTs directly against your team's JWKS endpoint.

---

## Adding & Managing Boards

Once deployed, you have three zero-downtime ways to add or hide boards:

### Option 1: Built-In Owner `Manage` Sheet (Zero Terminal Needed)

If your email is listed in `ADMIN_EMAILS`, a **Manage** button appears in the footer (completely hidden and returning HTTP `403` for everyone else):

1. Click **Manage** in the footer.
2. Board Check scans `SCAN_DIRS` (up to depth 2) for repositories containing `trello.json` and calls `t3 thread list --project <path> --json` to detect their coordinator thread.
3. Click **Enable** on any ready project—its project logo (`public/logo.svg`, `public/logo.png`, etc.) is copied into `public/logos/`, `targets.json` is atomically updated (`chmod 600`), and every open browser tab updates live over SSE.
4. Click **Enabled** to hide an idle board (busy boards cannot be disabled mid-run and return HTTP `409`).

### Option 2: 1-Command CLI Registration

```bash
# Auto-detects trello.json, T3 coordinator thread, display name, and project logo:
npm run register -- --project /path/to/repo

# Optional overrides:
npm run register -- \
  --project /path/to/repo \
  --id acme \
  --name "Acme" \
  --thread <T3_THREAD_ID> \
  --board https://trello.com/b/EXAMPLE1 \
  --logo /path/to/logo.svg

# Remove a board:
npm run register -- --remove --id acme
```

`scripts/register-target.mjs` updates `targets.json` atomically and sends `SIGHUP` to the running `trello-trigger` process so changes appear immediately without restarting.

### Option 3: Manual `targets.json` + `SIGHUP`

Edit `targets.json`, optionally place a `.svg` / `.png` / `.webp` logo in `public/logos/<id>.<ext>` (create the folder if it is not there), and reload:

```bash
# Linux systemd
systemctl --user reload trello-trigger.service

# Or directly on Linux / macOS
pkill -HUP -f 'trello-trigger/src/index.mjs'
```

### Discovery Descriptor (`~/.config/trello-coordinator/trigger.json`)

Running `scripts/install-systemd.sh` or `scripts/install-launchd.sh` writes a `0600` descriptor at `~/.config/trello-coordinator/trigger.json`:

```json
{
  "name": "trello-trigger",
  "appDir": "/path/to/trello-trigger",
  "register": "/usr/bin/node /path/to/trello-trigger/scripts/register-target.mjs",
  "appUrl": "https://trello-trigger.example.workers.dev"
}
```

External automation or coordinator skills can check for this file and run `register` automatically when bootstrapping a new Trello board.

---

## Security Architecture

Board Check is designed around defense-in-depth so no single misconfiguration exposes your host machine:

| Control                            | Implementation                                                                                                                                                                                                                                                                                   | Files                                                        |
| :--------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------- |
| **Zero open inbound ports**        | Origin binds to `127.0.0.1:4321` only; traffic arrives exclusively via outbound Cloudflare Tunnel + private VPC Service.                                                                                                                                                                         | `src/index.mjs`, `worker/wrangler.example.jsonc`             |
| **Origin mutual secret**           | Every Worker-to-origin request carries `X-Origin-Token`, verified with `crypto.timingSafeEqual`. Direct access to `/internal/*` is blocked at both the Worker (`404`) and origin (`401`).                                                                                                        | `worker/index.mjs`, `src/server.mjs`                         |
| **Hardened Email OTP**             | 6-digit codes generated with `crypto.randomInt`, salted SHA-256 hashed in memory, verified with `timingSafeEqual`, single-use, 10-minute TTL, 5-attempt lockout, rate-limited per IP and per email, and anti-enumeration responses for unknown addresses.                                        | `src/otp.mjs`                                                |
| **Signed edge sessions**           | 30-day HMAC-SHA256 signed cookies using `__Host-bt_session` (`HttpOnly; Secure; SameSite=Lax; Path=/`).                                                                                                                                                                                          | `worker/index.mjs`                                           |
| **Optional CF Access JWT**         | Full RS256 cryptographic signature, `iss`, `aud`, `exp`, `nbf`, and allowlist validation against Cloudflare JWKS when `REQUIRE_CF_ACCESS=true`.                                                                                                                                                  | `src/auth.mjs`                                               |
| **Strict CSRF & CSP**              | Every `POST` requires `X-Requested-With: trello-trigger` plus same-origin `Origin` / `Sec-Fetch-Site` checks. Strict CSP (`default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; form-action 'none'`) with zero inline styles/scripts (enforced by unit tests).       | `src/server.mjs`, `worker/index.mjs`, `test/server.test.mjs` |
| **Owner-only admin isolation**     | `ADMIN_EMAILS` is explicit opt-in (defaults to empty). `/api/admin/*` returns `403` for non-admins, re-verifies projects server-side from `SCAN_DIRS`, validates target IDs and logo extensions/sizes, blocks disabling busy targets (`409`), and never leaks filesystem paths or T3 thread IDs. | `src/server.mjs`, `src/discover.mjs`, `src/state.mjs`        |
| **Command injection immunity**     | All `t3` invocations use `execFile` with fixed argument arrays (never a shell string) and validated IDs from `targets.json`.                                                                                                                                                                     | `src/t3.mjs`                                                 |
| **Anti-spam & double-click locks** | Per-target trigger locks, live pre-trigger busy check, configurable post-run cooldown (`COOLDOWN_SECONDS`), per-user trigger/test-email rate limiters, 4 KB body cap, and 30-client SSE cap.                                                                                                     | `src/state.mjs`, `src/server.mjs`, `src/auth.mjs`            |

---

## Environment Variables

| Variable                                              | Default                             | Description                                                                            |
| :---------------------------------------------------- | :---------------------------------- | :------------------------------------------------------------------------------------- |
| `HOST`                                                | `127.0.0.1`                         | Bind address for the Node origin server. Keep `127.0.0.1` behind a tunnel.             |
| `PORT`                                                | `4321`                              | Local HTTP port.                                                                       |
| `TARGETS_FILE`                                        | `./targets.json`                    | Path to the JSON array of enabled Trello coordinator targets.                          |
| `T3_BIN`                                              | _(auto-detected)_                   | Explicit path to the `t3` CLI binary.                                                  |
| `APP_URL`                                             | _(empty)_                           | Deployed public URL recorded in `~/.config/trello-coordinator/trigger.json`.           |
| `OWNER_NAME`                                          | `the owner`                         | Display name used in "Waiting on …" UI status and failure emails.                      |
| `REQUIRE_ORIGIN_TOKEN`                                | `false`                             | Set `true` in production when fronted by `worker/index.mjs`.                           |
| `ORIGIN_SHARED_SECRET`                                | _(empty)_                           | Shared secret matching the Worker's `ORIGIN_SHARED_SECRET`.                            |
| `ALLOWED_EMAILS`                                      | _(empty)_                           | Comma-separated allowlist of emails permitted to sign in.                              |
| `ADMIN_EMAILS`                                        | _(empty)_                           | Comma-separated owner emails allowed to access the **Manage** sheet & `/api/admin/*`.  |
| `SCAN_DIRS`                                           | _(target parents + `~/Workspaces`)_ | Comma-separated root folders scanned for projects with `trello.json`.                  |
| `REQUIRE_CF_ACCESS`                                   | `false`                             | Enable direct Cloudflare Zero Trust Access authentication (alternative to the Worker). |
| `CF_ACCESS_TEAM_DOMAIN`                               | _(empty)_                           | Your `<team>.cloudflareaccess.com` domain for RS256 JWT verification.                  |
| `CF_ACCESS_AUD`                                       | _(empty)_                           | Cloudflare Access Application Audience (AUD) tag.                                      |
| `COOLDOWN_SECONDS`                                    | `60`                                | Minimum wait after a run finishes before the same board can be triggered again.        |
| `EMAIL_TO`                                            | _(empty)_                           | Comma-separated recipients for run-finished notifications.                             |
| `EMAIL_FROM`                                          | _(auto)_                            | Sender address (e.g. `Board Check <noreply@yourdomain.com>`).                          |
| `RESEND_API_KEY`                                      | _(empty)_                           | Resend API key (used first if set).                                                    |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` | `465`                               | Direct SMTP fallback (implicit TLS on `465`, mandatory `STARTTLS` otherwise).          |
| `POLL_ACTIVE_MS`                                      | `6000`                              | Poll interval (ms) for active boards only.                                             |
| `POLL_WATCHED_IDLE_MS`                                | `60000`                             | Poll interval (ms) when idle with at least one browser tab connected.                  |
| `SETTLE_POLLS`                                        | `2`                                 | Consecutive idle polls required before declaring a run complete and emailing.          |
| `START_TIMEOUT_MS`                                    | `90000`                             | Timeout (ms) before resetting a run that never starts in T3 Code.                      |
| `TUNNEL_ID` / `WRANGLER_BIN`                          | _(empty)_                           | Optional helpers for `scripts/install-launchd.sh` on macOS.                            |

---

## Project Structure

```text
trello-trigger/
├── src/
│   ├── index.mjs           # Entrypoint, HTTP startup, SIGHUP hot-reload, graceful shutdown
│   ├── config.mjs          # .env & targets.json loader + strict validation
│   ├── server.mjs          # Zero-dep HTTP server, pre-gzipped asset cache, SSE, admin API
│   ├── state.mjs           # Multi-turn coordinator state machine, locks, adaptive polling
│   ├── t3.mjs              # Safe execFile wrapper around t3 CLI + git coordinator lease reader
│   ├── discover.mjs        # SCAN_DIRS trello.json discovery, logo copy, atomic 0600 writer
│   ├── auth.mjs            # Cloudflare Access RS256 JWKS verifier + pruning rate limiter
│   ├── otp.mjs             # Salted single-use 6-digit Email OTP manager
│   ├── untrusted.mjs       # Reads fields of data from outside without trusting its shape
│   ├── web-shared.mjs      # Values the server and the Worker both send (CSP, public PWA paths)
│   └── notify.mjs          # Resend HTTPS + native Node TLS/STARTTLS SMTP email sender
├── worker/
│   ├── index.mjs           # Cloudflare Edge Worker (Email OTP login, HMAC sessions, VPC proxy)
│   ├── login-assets.mjs    # Zero-gradient flat light-mode login & offline pages
│   └── wrangler.example.jsonc
├── public/
│   ├── index.html          # PWA shell with __BOOT_STATE__ SSR hydration & Manage sheet
│   ├── app.js              # Vanilla ES module frontend (SSE, live timer, Manage drawer)
│   ├── ui/tokens.css       # Design tokens
│   ├── styles.css          # Flat light-mode CSS (zero gradients, zero inline styles)
│   ├── sw.js               # Minimal pass-through Service Worker for PWA install
│   ├── manifest.webmanifest
│   ├── icon.svg / icon-192.png / icon-512.png
│   └── logos/              # Gitignored project logos copied locally
├── scripts/
│   ├── setup.mjs           # 1-command non-interactive setup (0600 .env, board register, service)
│   ├── register-target.mjs # 1-command CLI to add/remove boards + SIGHUP hot-reload
│   ├── install-systemd.sh  # Linux user service installer + trigger.json writer
│   └── install-launchd.sh  # macOS LaunchAgent installer + trigger.json writer
├── types/internal.d.ts     # Shared JSDoc types
└── test/
    ├── ui.test.mjs         # Page script: cards per phase, Manage toggle
    ├── worker.test.mjs     # Edge Worker: sign-in, proxy, sessions
    ├── performance/        # Response-time and page budget checks
    ├── discover.test.mjs   # Repo scanning, logo safety, 0600 atomic targets.json
    ├── otp.test.mjs        # Single-use OTP, expiry, anti-enumeration
    ├── server.test.mjs     # Strict CSP/zero-gradient checks, JWT, CSRF, admin RBAC, busy guard
    ├── setup.test.mjs      # 1-command setup, secret-file handling, idempotent ORIGIN secret
    └── state.test.mjs      # Multi-turn runs, lease TTL, debounce, cooldown, Resend notifications
```

---

## Troubleshooting

| Symptom                                     | Likely Cause & Fix                                                                                                                                                                   |
| :------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **"Host is offline" page**                  | Your host machine is asleep or `trello-trigger` / `cloudflared` stopped. Check `systemctl --user status trello-trigger trello-trigger-tunnel` on Linux or `launchctl list` on macOS. |
| **Board shows "Offline" inside the app**    | The `trello-trigger` server is up, but `t3 thread show` failed 3 times in a row. Verify T3 Code is running on the host and `T3_BIN` resolves to `t3`.                                |
| **No 6-digit login code arrives**           | Confirm the email is in `ALLOWED_EMAILS` (unknown emails intentionally return a generic success message), and check `RESEND_API_KEY` or SMTP credentials in `.env`.                  |
| **"Manage" button is not visible**          | Add your email to `ADMIN_EMAILS` in `.env` and restart `trello-trigger`.                                                                                                             |
| **Project shows "No thread" in Manage**     | Create a coordinator thread for that project in T3 Code first, then click **Refresh** in the Manage sheet.                                                                           |
| **Changes to `targets.json` didn't appear** | Send `SIGHUP` (`systemctl --user reload trello-trigger.service`) or use `npm run register` / the **Manage** sheet, both of which hot-reload automatically.                           |

---

## License

[MIT](LICENSE)
