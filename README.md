# Board Check (`trello-trigger`)

> A tiny, zero-dependency, locked-down PWA for triggering on-demand [T3 Code](https://t3.codes) Trello coordinator runs—with live stage tracking, 6-digit Email OTP sign-in, finish notifications, and an owner-only board manager.

![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-15803D?style=flat-square)
![Dependencies: 0](https://img.shields.io/badge/dependencies-0-141413?style=flat-square)
![Edge: Cloudflare Workers VPC](https://img.shields.io/badge/edge-Cloudflare%20Workers%20VPC-1D4ED8?style=flat-square)
![License: MIT](https://img.shields.io/badge/license-MIT-62605B?style=flat-square)

---

## Why This Exists

Giving a teammate or client direct access to your T3 Code host exposes every project, thread, and repo on your machine—and running automated Trello coordinator loops on a timer burns tokens even when nothing changed on the board.

**Board Check** sits in front of your host and exposes one action per enabled board:

- **Start Check:** starts one coordinator run and shows live progress (`Check → Work → Done`). T3 thread IDs, filesystem paths and host credentials never leave your machine.
- **Manual runs only:** every run tells the coordinator to keep its recurring timer off (`enabled: false`). The server does not poll while no run is active and no tab is open.
- **One finish email:** the button stays locked while the coordinator thread, its `.git/trello-coordinator/lease`, delegated tasks or watched PRs are still active. The email with the Trello link goes out once, after the run settles.
- **Owner-only Manage sheet:** the people in `ADMIN_EMAILS` turn boards on and off.
- **No npm dependencies at run time.** The page installs as an app on Android and iOS.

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

This installs and starts `~/.config/systemd/user/trello-trigger.service`. If `~/.config/trello-trigger/tunnel.env` exists and `cloudflared` is installed, it also installs `trello-trigger-tunnel.service`, which runs the tunnel with that file as its environment.

#### macOS (`launchd` LaunchAgent)

```bash
bash scripts/install-launchd.sh
```

This installs `~/Library/LaunchAgents/com.t3code.trello-trigger.plist` (and a tunnel agent if `TUNNEL_ID` is set in `.env` and `wrangler` is found).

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

There are three ways to add or hide boards. None needs a restart.

### Option 1: `Manage` Sheet

Only emails in `ADMIN_EMAILS` see it:

1. Click **Manage** in the footer.
2. Board Check scans `SCAN_DIRS` (up to depth 2) for repositories containing `trello.json` and calls `t3 thread list --project <path> --json` to detect their coordinator thread.
3. Click **Enable** on any ready project. Its logo is copied into `public/logos/`, `targets.json` is updated, and open tabs update live.
4. Click **Enabled** to hide an idle board (a busy board cannot be disabled).

### Option 2: Command Line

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

This updates `targets.json` and sends `SIGHUP` to the running server.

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

- **No open inbound ports:** the origin binds to `127.0.0.1:4321`. Traffic arrives only through the outbound Cloudflare Tunnel and the private VPC Service.
- **Origin secret:** with `REQUIRE_ORIGIN_TOKEN=true`, the origin refuses requests without the Worker's `X-Origin-Token`. The Worker answers `404` for `/internal/*`, and the origin answers `401` there without the token.
- **Email codes:** 6 random digits, stored as a salted hash in memory, single use, valid for 10 minutes, locked after 5 attempts, and rate-limited per IP and per email. An unknown address gets the same answer as a known one.
- **Sessions:** 30-day cookies signed with HMAC-SHA256 (`__Host-bt_session`; `HttpOnly; Secure; SameSite=Lax`).
- **Cloudflare Access (optional):** with `REQUIRE_CF_ACCESS=true`, the origin checks the JWT's signature, `iss`, `aud`, `exp`, `nbf` and the allowlist.
- **CSRF and CSP:** every `POST` needs `X-Requested-With: trello-trigger` and a same-origin request. The CSP allows no inline styles or scripts.
- **Owner-only admin:** `ADMIN_EMAILS` is empty by default. `/api/admin/*` answers `403` to everyone else, checks each project again on the server, and never returns filesystem paths or T3 thread IDs.
- **No shell:** every `t3` call uses `execFile` with fixed arguments and validated IDs.
- **Abuse limits:** a lock and a cooldown per board, rate limits per user, a 4 KB body cap and at most 30 live connections.

---

## Environment Variables

[`.env.example`](.env.example) lists every setting with what it does. Restart the server after a change to `.env`; `SIGHUP` reloads only `targets.json` and the logos.

`REQUIRE_ORIGIN_TOKEN` is `false` when it is not set. Keep it `true`, as in the example, when the Worker is in front.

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
