# 06 — `dsnoble.com` Hosting & Deployment Infrastructure Audit

**Role:** `deepseek-dsnoble-infra` (Infrastructure & Deployment Scout)
**Swarm:** `death-notes-2026-12-29` · **Wave:** 0 (research only)
**Audit date:** 2026-12-29 · **Host:** Arch Linux, Hyprland, user `dsnoble`
**Mode:** strictly READ-ONLY. No service, unit, config, or file outside this report was modified.
**Secrets:** every token/secret value encountered is redacted. Nothing sensitive is reproduced below.

---

## 0. TL;DR — the deployment recipe for Wave 3

| Decision | Answer |
|---|---|
| **Subdomain** | `deathnotes.dsnoble.com` (no hyphen; matches the `cook.`/`games.`/`td.` single-label convention; no existing DNS record, no existing ingress rule) |
| **Loopback port** | **`8819`** (verified free, bind-tested; the `8787–8817` block is fully occupied by production) |
| **Runtime unit** | `~/.config/systemd/user/deathnotes.service` — user unit, `WantedBy=default.target`, `Restart=always` |
| **Origin server** | Copy `~/workspace/82-0/server.js` (the house static-server template) → `deathnotes/server.js`, then add a `/api/*` branch + `.wasm` MIME. **Do not hand-write it.** |
| **Server state** | **None.** Read-only curated catalog (`NOTEBOOKS_DIR`); all user edits live in browser `localStorage`. No database, no volume, no backups. |
| **Reverse proxy** | **None on host.** Cloudflare Tunnel is the only ingress. **No Caddy, no Nginx installed.** |
| **Tunnel config change** | ⚠️ **The `dsnoble.com` tunnel is REMOTELY managed (Cloudflare dashboard).** Editing `~/.config/cloudflared/omarchy-home.yml` will **NOT** publish the site. Requires a Cloudflare dashboard step (Routes → Published application) or a scoped CF API token — **neither is available to an agent**. |
| **sudo needed?** | **No** for the service + port. **Yes, human** for the Cloudflare dashboard DNS/route step. `sudo -n` fails (password required). |
| **Public verify** | `curl -fsS https://deathnotes.dsnoble.com/` → 200 |

**Risk to existing production: zero.** New unit, new port, new hostname, new DNS record. No shared config is edited, nothing is restarted.

---

## 1. Local services & reverse proxies

### 1.1 No host-level reverse proxy exists

```
caddy   MISSING
nginx   MISSING
/etc/caddy/Caddyfile   → does not exist
/etc/nginx/            → does not exist
/etc/cloudflared/      → does not exist
```

All public ingress is **Cloudflare Tunnel only**. TLS terminates at Cloudflare. Every origin binds **`127.0.0.1`** (loopback-only) — see the port table in §5. This is the house pattern and Death Notes must follow it.

### 1.2 Containers

Docker is running (`docker.service`), but hosts **only three** unrelated containers. **Death Notes should NOT use Docker** — every existing web app on this host is a user systemd unit, not a container.

| Container | Image | Published ports |
|---|---|---|
| `adguardhome` | `adguard/adguardhome:latest` | `10.0.0.151:53` (TCP/UDP), `10.0.0.151:3001→3000` — LAN DNS |
| `openobserve` | `o2cr.ai/openobserve/openobserve-enterprise:latest` | none published |
| `actual-budget` | `actualbudget/actual-server:latest` | `127.0.0.1:3000` — serves `budget.dsnoble.com` |

`podman` is not installed.

### 1.3 Systemd scope

- **User units** (`systemctl --user`): **88 loaded**, the vast majority are web apps. This is where Death Notes belongs.
- **System units** (running): only OS daemons (`docker`, `sshd`, `tailscaled`, `iwd`, `systemd-*`, `cups`, `avahi`, `vector`, `upower`, `sddm`, `rtkit`, `polkit`, `bluetooth`, `containerd`, `systemd-timesyncd`). **No application is a system unit** — do not introduce one.
- **Linger is enabled** (`Linger=yes`), so user units survive logout and start at boot without an interactive session. ✅ Critical for this deployment.
- `~/.config/systemd/user/` holds 60+ unit files. Templates to imitate: `cook.service`, `82-0.service`, `td.service`, `design-system.service`.

### 1.4 The canonical static-site unit shape

From `~/.config/systemd/user/82-0.service`:

```ini
[Unit]
Description=82-0 NBA Legend Draft Static Site (82.dsnoble.com)
After=network.target

[Service]
Type=simple
WorkingDirectory=%h/workspace/82-0
Environment=HOME=%h
Environment=PORT=8808
Environment=SITE_ROOT=%h/.t3/projects/82-0/dist
ExecStart=%h/.local/share/mise/installs/node/26.2.0/bin/node %h/workspace/82-0/server.js
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
```

Notes:
- `node` is invoked by **absolute mise path** — `%h/.local/share/mise/installs/node/26.2.0/bin/node`. `node` on `PATH` resolves to the same binary via mise shims, but the absolute path is the house convention (avoids PATH surprises under systemd).
- `SITE_ROOT` points at a **build output dir** (`.t3/projects/<app>/dist` or `Projects/<app>/dist`), not the source tree.
- `Environment=HOME=%h` is present in most units (harmless, keeps tooling happy).
- No `[Unit] Wants=` needed for `network.target` when everything is loopback.

`blood-paglit.service` is the most hardened example available (sandboxing: `ProtectSystem=strict`, `ProtectHome=read-only`, `ReadWritePaths=`, `MemoryMax=1G`, `PrivateTmp`, `RestrictAddressFamilies`). Its header comment documents which directives are safe in a **user** unit on this systemd version — worth reading before adding sandboxing.

### 1.5 Existing app repos skimmed (deploy configs only)

| Path | Kind | Notes |
|---|---|---|
| `~/readr-deploy` | PHP/Node release tree | `current` → `releases/<sha>` symlink pattern, `systemd/readr-backend.service`, `backups/`, `locks/`, `shared/`. `buildconfig.txt` is a decompiled Android `BuildConfig` — **not** deployment config; contains app-embedded URLs. No deploy script that touches cloudflared. |
| `~/catan` | Vite + Rust (`catan-server`) + GitHub Actions runners | `docs/hermes-hosting.md` is a **full, high-quality hosting runbook** — the best in-repo doc on this host. Describes Cloudflare Tunnel setup, systemd hardening, SQLite WAL backup/restore, external verification. ⚠️ Its §5 assumes the tunnel is locally managed; on this host that is **no longer true** (see §2.2). Use it for the service-hardening and verification checklist, ignore its cloudflared mechanics. |
| `~/flashcards` | static files | served from `~/flashcards` via `127.0.0.1:8788` under `hermes.dsnoble.com/flashcards*` |
| `~/workspace/*` | 19 app dirs | `82-0`, `cook`, `dynasty-gm`, `ironbastion-td`, `nhl-82-0`, `paglit-design`, `pharm-site`, `physio`, `preppath`, `promptdict`, `sports-page`, `td`, `tidehaven`, `wordscapes`, `year-wrapped`, … each with a `server.js` copy of the same template |
| `~/Projects/*` | 13 app dirs | `buzz`, `dynasty-gm`, `games`, `hotel-lobby`, `ironbastion-td`, `nhl-82-0`, `paglit-design`, `personal-sports`, `personal_website`, `secret-santa`, `seminal-work`, `stremio-ai-addon` |

**No deployment script anywhere on this host mutates the cloudflared config.** Deployment is manual + dashboard. There is no `deploy.sh` to extend.

### 1.6 The static-server template (important — reuse it)

`~/workspace/82-0/server.js` (4.2 kB) carries three hard-won behaviours its header comment calls out:

```js
// Static file server for a dsnoble.com subdomain.
// Loopback only; Cloudflare Tunnel terminates TLS and DNS.
//
//   SITE_ROOT=~/Projects/app PORT=8805 node static-server.js
//
// Copy this file, do not hand-write a server. It carries the three things
// that are easy to forget: a path-traversal guard, dotfile blocking (a
// served git repo must not expose .git/config), and automatic cache-busting
// for unversioned CSS/JS (Cloudflare caches those by extension regardless of
// origin headers, and these tokens cannot purge).
```

Three things this template solves that Death Notes will otherwise get wrong:

1. **Path traversal guard** — `path.join(ROOT, urlPath)` + `startsWith(ROOT + sep)` check → 403.
2. **Dotfile blocking** — any path segment starting with `.` → 404. Prevents serving `.git/config` and `.env` if the deploy root is ever a repo.
3. **Cache-busting for unversioned CSS/JS** — rewrites `href`/`src` to append `?v=<mtime-base36>`. **Cloudflare caches `.css`/`.js` by file extension regardless of origin `Cache-Control`, and these zones have no purge token available to agents.** Without this, a redeploy leaves returning browsers on stale assets. **Death Notes must adopt this.**

**Gap to fix in the copy:** the template's `MIME` map has **no `.wasm` entry** (verified: `grep -c '\.wasm' 82-0/server.js` → `0`). A WASM-compiled Blood runtime would be served as `application/octet-stream` and fail `WebAssembly.instantiateStreaming`. `~/workspace/ironbastion-td/server.js:43` has the fix — copy that line into the Death Notes server:

```js
'.wasm': 'application/wasm',
```

`ironbastion-td` is the only existing WASM app on the host and it works (`td.dsnoble.com` → HTTP 200, `engine.wasm` served correctly), so that file is the reference implementation.

---

## 2. `dsnoble.com` routing & subdomain conventions

### 2.1 Two tunnels, both from `cloudflared`

Two `cloudflared` processes run under the user account:

| PID | Command | Role |
|---|---|---|
| 3700422 | `cloudflared --config ~/.config/cloudflared/omarchy-home.yml run --token-file ~/.config/cloudflared/omarchy-home.token` | unit `cloudflared-omarchy-home.service`, started 2026-07-14, described as *"Cloudflare Tunnel for dsnoble.com home services"* |
| 3467133 | `cloudflared run` with `TUNNEL_TOKEN` in env, **parent = T3 Code process launcher** | spawned by T3 Code itself for `prod-83131c1ca324a19b.t3coderelay.com`. **Unrelated to `dsnoble.com` — do not touch.** |

### 2.2 ⚠️ The `dsnoble.com` tunnel is REMOTELY managed — this is the critical finding

Evidence, all read-only:

1. **The local YAML does not match observed traffic.** `~/.config/cloudflared/omarchy-home.yml` contains **10 `hostname:` entries** (11 ingress rules, indices 0–10). But connector logs show requests hitting **`ingressRule=34`** (`originService=http://127.0.0.1:8814` → `games.dsnoble.com`), plus `ingressRule=12`, `14`, `15`. Rule indices that high **cannot** come from an 11-rule local file.
2. **Hostnames served in production are absent from the local YAML.** The local file routes only `doc.`, `hermes.` (5 path rules), `budget.`, `stremio.`, `ssh.`, `hotel.` — plus the catch-all `http_status:404`. Yet `cook.dsnoble.com`, `games.dsnoble.com`, `td.dsnoble.com`, `82.dsnoble.com`, `nhl.dsnoble.com`, `gm.dsnoble.com`, `design.dsnoble.com`, `math.dsnoble.com`, `wordscapes.dsnoble.com`, `golfsim.dsnoble.com`, `wrapped.dsnoble.com` all serve **HTTP 200** and all have **no local rule**.
3. **Local config still validates and is syntactically live** — `cloudflared tunnel --config … ingress validate` → `OK`. It is a *stale artifact*: the connector is running with a dashboard-supplied ingress, and the file on disk was last meaningfully edited 2026-09-25.

**Consequence for Wave 3:** appending a rule to `omarchy-home.yml` and restarting `cloudflared-omarchy-home` will **not** publish `deathnotes.dsnoble.com`, and restarting that connector would **briefly drop every currently-served hostname** — a real (if small) production risk with zero benefit. **Do not do it.**

**Correct path:** the route must be added in the **Cloudflare Zero Trust dashboard → Networks → Tunnels → `<dsnoble.com tunnel>` → Routes → Add route → Published application**, with:
- Public hostname: `deathnotes.dsnoble.com`
- Service: `http://127.0.0.1:8819`
- Path: **empty** (so `/`, `/*.js`, `/*.wasm`, `/api/*` all match)
- No Access policy (public site), WebSockets available if the notebook uses them.

The dashboard route creation **also creates the proxied DNS record automatically** — no separate DNS step needed.

### 2.3 Can an agent manage Cloudflare from this host? **No.**

| Capability | Status |
|---|---|
| `cloudflared tunnel list` | ❌ Fails: `Cannot determine default origin certificate path. No file cert.pem` — no origin cert anywhere (`~/.cloudflared`, `/etc/cloudflared`, `~/.cloudflare-warp` all checked) |
| CF API token in env | ❌ none (`env` has no `CLOUDFLARE_*` / `CF_*`) |
| CF API token in dotfiles | ❌ none (`grep -l CLOUDFLARE_API_TOKEN` across `.bashrc`/`.zshrc`/`.profile`/`~/.config/*.env` → no match) |
| `~/.wrangler`, `~/.config/.wrangler` | ❌ do not exist |
| `~/.cloudflared` | only **Access** application tokens for `ssh.dsnoble.com` + the org (`*.lock`, `*.token.url`) — **not** tunnel management creds |
| Tunnel UUID | readable from the token JWT payload (`t` claim) — **identity only, no management authority** |

**Therefore:** the Cloudflare dashboard step is a **hard human dependency**. Wave 3 should build + serve locally and hand the operator a one-line dashboard instruction, or the operator supplies a scoped `CLOUDFLARE_API_TOKEN` (`Zone:DNS:Edit` + `Account:Cloudflare Tunnel:Edit`) via `request_secret` if full automation is wanted.

### 2.4 Subdomain naming convention observed

All production subdomains are **single lowercase label, no hyphens**:

```
82 · nhl · gm · cook · design · math · td · games · wordscapes · golfsim · wrapped · budget · stremio · hotel · hermes · ssh · doc
```

Numeric-leading labels exist (`82.dsnoble.com`), so there is no syntactic blocker — but the **aesthetic convention is one word, no separator**.

**Recommendation: `deathnotes.dsnoble.com`** — one label, no hyphen, matches the house style, and reads as a product name. `death-notes.dsnoble.com` is acceptable but is the only hyphenated subdomain on the zone; avoid. Both are free (no existing DNS record for either).

### 2.5 Caddy/Nginx/Tailscale

- No Caddy, no Nginx. Do not install either — Cloudflare Tunnel is the established ingress and adding a proxy would introduce a second failure domain.
- Tailscale is running (`tailscaled`, node `100.105.243.29`, listening on `:443` and `:42266`). It is used for private mesh access, **not** for public `dsnoble.com` serving. Not relevant to Death Notes.

---

## 3. Runtime & tooling inventory

### 3.1 Verified versions

| Tool | Version | Path / notes |
|---|---|---|
| `node` | **v26.2.0** | `/home/dsnoble/.local/share/mise/installs/node/26.2.0/bin/node` (mise). Node 22.23.2 also installed. |
| `npm` | 12.0.2 | ✅ |
| `pnpm` | ❌ MISSING | — |
| `bun` | ❌ MISSING | — |
| `yarn` | ❌ MISSING | — |
| `deno` | 2.9.3 | ✅ available as a fallback bundler/test runner |
| `cargo` | 1.97.1 | Arch package `rust 1:1.97.1-1` |
| `rustc` | 1.97.1 | ✅ |
| `python3` | 3.14.6 | `pip3` **MISSING** — use `python3 -m pip` or a venv (`~/workspace/cook` uses `.venv`) |
| `blood` | **0.0.26** (`#9278c48e`, store vintage `#33f2e756`) | `/home/dsnoble/.blood/bin/blood` → `../default/blood` |
| `wasm-pack` | ❌ MISSING | needed only if the Blood runtime is compiled to WASM from Rust |
| `wasm-bindgen` | ❌ MISSING | ditto |
| `trunk` | ❌ MISSING | ditto |
| `wasmtime` | ❌ MISSING | — |
| `git` | 2.55.0 | ✅ |
| `gh` | 2.96.0 | ✅ |
| `ffmpeg` | 8.1.2 | ✅ (video pipeline peer will want this) |
| `jq` | 1.8.2 | ✅ |
| `curl` | 8.21.0 | ✅ |
| `cloudflared` | 2026.10.7 | ⚠️ warns it is outdated (2026.12.2 available). **Do not upgrade as part of this task** — an upgrade would restart the connector and touch every production hostname. |

### 3.2 Playwright / Chromium — **headless visual QA is viable**

| Item | Detail |
|---|---|
| Playwright CLI | available via npx cache: `~/.npm/_npx/e41f203b7505f1fb/node_modules/.bin/playwright` |
| Browser cache | `~/.cache/ms-playwright/` → `chromium-1234`, `chromium_headless_shell-1234`, `ffmpeg-1011`, all with `INSTALLATION_COMPLETE` + `DEPENDENCIES_VALIDATED` markers |
| Bundled Chromium | `~/.cache/ms-playwright/chromium-1234/chrome-linux64/` (dir present; also `chromium_headless_shell-1234/chrome-linux64/`) |
| System Chromium | `/usr/bin/chromium` → **Chromium 150.0.7871.128** (Arch) — can be used directly via `executablePath` if the bundled one misbehaves |
| Puppeteer cache | ❌ absent |

**Recommendation for Wave 2 QA:** use the Playwright-bundled Chromium (`chromium_headless_shell-1234`) for speed, and keep `/usr/bin/chromium` as a fallback `executablePath`. Install Playwright as a **devDependency of the Death Notes repo** (`npm i -D playwright`) so the version is pinned and the browsers are already on disk — do not rely on the ephemeral npx cache path in CI.

### 3.3 GitHub

```
github.com
  ✓ Logged in to github.com account DavidSnoble (keyring)
  - Git operations protocol: https
  - Token scopes: 'gist', 'read:org', 'repo', 'workflow'
```

✅ **`gh` is authenticated as `DavidSnoble` with `repo` + `workflow` scope** — an agent *can* create and push a public repo for Death Notes (`gh repo create … --public --source=. --push`). Git identity is configured: `David Snoble <snoble1353@gmail.com>`.

### 3.4 Disk & resources

`/home` (`/dev/mapper/root`): **475 GB total, 137 GB used, 337 GB free (29%)**. Ample for a WASM toolchain, Playwright, and video output.

---

## 4. Deployment plan for Wave 3 (concrete, copy-pasteable)

### Step 1 — Port: **8819**

Verified twice (`ss -tln` absent; `socket.bind(('127.0.0.1', 8819))` → `BIND OK`). The `8787–8817` range is **completely occupied** by production apps; `8818+` is clear. 8819 is the first free port above the used block and matches the `8815 td` / `8816 nhl` / `8817 gm` neighbours.

### Step 2 — App root & server

```
~/workspace/death-notes/            # source repo (or ~/Projects/death-notes)
~/workspace/death-notes/dist/       # build output — SITE_ROOT points here
~/workspace/death-notes/server.js   # copy of 82-0/server.js + '.wasm': 'application/wasm'
```

Copy, then patch the MIME map:

```sh
cp ~/workspace/82-0/server.js ~/workspace/death-notes/server.js
# then add inside the MIME object:
#   '.wasm': 'application/wasm',
```

### Step 3 — Unit file `~/.config/systemd/user/deathnotes.service`

> **Confirmed against `research/02-notebook-ux-format.md` §4 + §8:** the server serves a **read-only curated catalog** (`GET /api/notebooks`, `GET /api/notebooks/:slug`). All user edits, forks, and imports live in **browser `localStorage`** (`dn.v1.*`); session identity is `sessionStorage`. **The server needs no writable state, no database, and no volume** — so no `StateDirectory=`, no `ReadWritePaths=`, no backup plan. This is the same service class as every other app on the host.

```ini
[Unit]
Description=Death Notes — Blood notebook environment (deathnotes.dsnoble.com)
After=network.target
Wants=network.target

[Service]
Type=simple
WorkingDirectory=%h/workspace/death-notes
Environment=HOME=%h
Environment=PORT=8819
Environment=SITE_ROOT=%h/workspace/death-notes/dist
Environment=NOTEBOOKS_DIR=%h/workspace/death-notes/notebooks
ExecStart=%h/.local/share/mise/installs/node/26.2.0/bin/node %h/workspace/death-notes/server.js
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
```

`NOTEBOOKS_DIR` is the read-only curated catalog root — read it from env rather than baking the catalog into the bundle, so a redeploy can add notebooks without a code change. Slug lookups must be validated `^[a-z0-9-]+$` before being joined to a path (same traversal concern as static files; the static guard does not cover `/api/*`).

Enable without sudo:

```sh
systemctl --user daemon-reload
systemctl --user enable --now deathnotes.service
systemctl --user is-active deathnotes.service          # → active
curl -fsS http://127.0.0.1:8819/api/health             # → {"ok":true,...}
curl -fsS http://127.0.0.1:8819/ | head -c 200         # → HTML
ss -ltn '( sport = :8819 )'                            # → 127.0.0.1:8819
```

**Bind to `127.0.0.1` only.** Never `0.0.0.0` — that would expose the port to the LAN and to Tailscale.

**Job state is in-memory**, so `Restart=always` means a crash loses all in-flight jobs. Acceptable for a public demo, but the SSE client must treat an unknown `jobId` on reconnect as terminal (emit `job_lost`) rather than leaving a cell stuck in `running`. `/api/restart` restarts the kernel's child process only — the app must never call `systemctl`.

### Step 3b — If the origin is a kernel server (static + API in one process)

`grok-notebook-ux` locked a REST/SSE kernel API (`research/02-notebook-ux-format.md` §8). That does **not** change the deployment shape — one Node process on `127.0.0.1:8819` serves both the static bundle and `/api/*`. Extend the template rather than replacing it, so the three guards survive:

```js
// keep from the 82-0 template: path-traversal guard, dotfile 404, ?v=<mtime> rewrite
// add before the static fallthrough:
if (urlPath.startsWith('/api/')) return handleApi(req, res, urlPath);
```

**Routes the tunnel must carry** (all same-origin, so no extra config — listed to confirm nothing needs a path rule):

```
GET  /api/health                    GET  /api/jobs/:jobId/events   (SSE)
GET  /api/notebooks                 POST /api/cancel
GET  /api/notebooks/:slug           POST /api/restart
POST /api/check                     POST /api/execute
SPA: /  /n/:slug  /n/local/:id  /share
```

Because every route is under one hostname and the tunnel route path is **empty**, all of the above are reachable with zero additional ingress rules. `/share` is client-side deflate-in-hash — no server route, no path rule.

Host-side constraints that the kernel API design must respect:

| Constraint | Detail |
|---|---|
| **SSE needs heartbeat comments** | Cloudflare proxied requests have an origin-response idle timeout (commonly cited as ~100 s on non-Enterprise plans). An SSE stream silent for that long is cut at the edge while working perfectly on localhost. Emit `: keepalive\n\n` every ~15–20 s. **Verify empirically** against the public hostname — do not assume. |
| **SSE needs buffering defeated** | Send `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive`, and `X-Accel-Buffering: no`. Cloudflare generally passes SSE through unbuffered, but the headers cost nothing. |
| **No long-polling** | Prefer SSE or WebSocket over long-poll; the same idle timeout applies. |
| **WebSockets work** | This zone already serves `wss://` (`catan.dsnoble.com/table-socket`). Keep the tunnel route **path empty** so `/ws` is not shadowed by a path rule. |
| **Job state is in-memory** | `Restart=always` means a crash drops all in-flight jobs. The SSE client must treat an unknown `jobId` on reconnect as terminal (`job_lost`) instead of leaving a cell stuck in `running`. |
| **Execution timeouts are ours to enforce** | Cloudflare will not time out a fast request, but there is no safety net for a runaway Blood program. The kernel must own its wall-clock + memory cap. `systemd` `MemoryMax=` is a **backstop only** — it OOM-kills the whole service and drops every user's session, so it is not a per-cell limit. |
| **No outbound network from cells** | The origin is a normal networked host. Sandboxing is the kernel's job (`grok-blood-arch` settled on **bwrap**, and explicitly rejected `RLIMIT_NPROC`). If bwrap fails to initialize under the unit, the usual cause is `ProtectHome=read-only`/`PrivateTmp` interacting with namespace setup — drop those directives rather than granting `CAP_SYS_ADMIN`. The kernel must surface a clear diagnostic instead of silently running cells unsandboxed. |
| **`?v=<mtime>` rewrite only touches `.css`/`.js`** | It applies to `.html` responses only, so JSON/SSE bodies are untouched. Safe to keep. |
| **`/api/*` is outside the static guard** | The template's traversal check covers static files. Slug→path resolution in `GET /api/notebooks/:slug` needs its own `^[a-z0-9-]+$` validation. |

### Step 4 — Publish (⚠️ requires the human operator)

**Option A — dashboard (recommended, 30 seconds, zero risk):**

> Cloudflare Zero Trust → Networks → Tunnels → the `dsnoble.com` tunnel → **Routes** → **Add route** → **Published application**
> - Subdomain `deathnotes`, Domain `dsnoble.com`
> - Service: **HTTP** → `127.0.0.1:8819`
> - Path: *(leave empty)*
> - Save. DNS is created automatically as a proxied record.

**Option B — API (only if the operator supplies a token):**

```sh
# requires a token with Account:Cloudflare Tunnel:Edit + Zone:DNS:Edit
# (agent must receive it via request_secret; never echo it)
```

**Option C — ❌ DO NOT USE: local YAML + restart.** As established in §2.2, the local `omarchy-home.yml` is **not authoritative** for this tunnel. Editing it changes nothing, and restarting `cloudflared-omarchy-home.service` momentarily drops `hermes.dsnoble.com`, `budget.dsnoble.com`, `stremio.dsnoble.com`, `hotel.dsnoble.com`, `doc.dsnoble.com`, `ssh.dsnoble.com` and every dashboard-routed hostname riding that connector.

### Step 5 — Verify from outside the host

```sh
curl -fsS -o /dev/null -w '%{http_code}\n' https://deathnotes.dsnoble.com/          # → 200
curl -fsS https://deathnotes.dsnoble.com/api/health                                  # → {"ok":true,...}
curl -fsS https://deathnotes.dsnoble.com/ | head -c 200                              # → Death Notes HTML
curl -fsSI https://deathnotes.dsnoble.com/ | grep -i 'content-type'                  # → text/html
curl -fsSI https://deathnotes.dsnoble.com/assets/runtime.wasm | grep -i content-type # → application/wasm
curl -fsSN --max-time 40 https://deathnotes.dsnoble.com/api/jobs/<jobId>/events      # → events + ': keepalive' comments
```

Then a Playwright smoke test against the **public** URL (not localhost) to prove Cloudflare's caching/CDN layer does not break WASM instantiation. **Use `executablePath: '/usr/bin/chromium'`** — the npx-cached Playwright 1.66.1 has a browser-revision mismatch with `~/.cache/ms-playwright/chromium-1234` and will otherwise report "browser not found" (independently confirmed by `deepseek-video-pipeline`).

The SSE check above is the one that must not be skipped: a missing heartbeat passes locally and fails only behind Cloudflare, and it fails as a *hang*, not an error.

### Step 6 — Rollback

```sh
systemctl --user disable --now deathnotes.service
```

Then delete the dashboard route. **No other service is touched at any point.**

---

## 5. DO NOT TOUCH — production inventory

Anything in this table is live production. Do not stop, restart, reconfigure, or rebind any of it. Do not claim any of these ports.

### 5.1 Public hostnames (all HTTP 200, all via Cloudflare Tunnel)

`dsnoble.com` · `82.dsnoble.com` · `nhl.dsnoble.com` · `gm.dsnoble.com` · `cook.dsnoble.com` · `design.dsnoble.com` · `math.dsnoble.com` · `td.dsnoble.com` · `games.dsnoble.com` · `wordscapes.dsnoble.com` · `golfsim.dsnoble.com` · `wrapped.dsnoble.com` · `budget.dsnoble.com` · `stremio.dsnoble.com` · `hotel.dsnoble.com` · `hermes.dsnoble.com` · `ssh.dsnoble.com` · `doc.dsnoble.com` · `paglit.com` · `blood.paglit.com`

### 5.2 Loopback ports → owning process (the actual collision map)

| Port | Process / service | Public hostname |
|---|---|---|
| 3000 | `actual-budget` container | `budget.dsnoble.com` |
| 3001 | `adguardhome` container (LAN `10.0.0.151`) | LAN DNS |
| 3773 | `node-MainThread` (pid 3466042 = T3 Code) | T3 Code UI |
| **4173** | `catan-server` (`tidehaven.service`) | `catan.dsnoble.com` |
| 5080 / 5081 | (Hermes relay) | — |
| 7000 | `node-MainThread` (pid 66039) | `stremio.dsnoble.com` |
| 8083 | `python3` (pid 110270) | — |
| 8787 | `uvicorn` (`hotel-lobby.service`) | `hotel.dsnoble.com` |
| 8788 | `node` (`flashcards-server.service`) | `hermes.dsnoble.com/flashcards*` |
| 8789 | `node` | — |
| 8790 | `node` (`hackerrank-ai-prep-server.service`) | `hermes.dsnoble.com/ai-prep*` |
| 8791 | `node` | — |
| 8792 | `python3` (pid 4028210) | `hermes.dsnoble.com/readr.apk` |
| 8794 | `readr-server` (`readr-backend.service`) | `hermes.dsnoble.com/readr*` |
| 8795 | `python3` (`readr-web-server.service`) | `paglit.com` |
| 8796 | `python` (`readr-tts.service`) | — |
| 8797 | `node` (`year-wrapped.service`) | `wrapped.dsnoble.com` |
| 8798 | `python3` (`sports-page.service`) | `sports.dsnoble.com` |
| 8801 | `python` (`mathpath.service`) | `math.dsnoble.com` |
| 8802 | `node` | — |
| 8803 | `python` (`cook.service`) | `cook.dsnoble.com` |
| 8804 | `python` (`preppath.service`) | `preppath.*` |
| 8805 | `node` | — |
| 8806 | `node` (`pharm-site.service`) | `pharm.*` |
| 8807 | `node` | — |
| 8808 | `node` (`82-0.service`) | `82.dsnoble.com` |
| 8809 | `node` (`pleiades-pixels.service`) | `stremio` addon |
| 8810 | `fairway-server` (`golf-sim.service`) | `golfsim.dsnoble.com` |
| 8811 | `node` (`promptdict.service`) | `promptdict.*` |
| 8812 | `paglit-blood-ba…` (`blood-paglit.service`) | `blood.paglit.com` |
| 8813 | `wordscapes-serv…` (`wordscapes.service`) | `wordscapes.dsnoble.com` |
| 8814 | `games-hub-serve…` (`games.service`) | `games.dsnoble.com` |
| 8815 | `node` (`td.service`) | `td.dsnoble.com` |
| 8816 | `node` (`nhl-82-0.service`) | `nhl.dsnoble.com` |
| 8817 | `node` (`dynasty-gm.service`) | `gm.dsnoble.com` |
| 8899 | `python` | — |
| 9119 | `hermes` (`hermes-gateway.service`, **`0.0.0.0`**) | `hermes.dsnoble.com` |
| 9901 | cloudflared metrics (loopback) | — |
| 8891 | `doc.dsnoble.com` origin — **currently down** (connection refused) | `doc.dsnoble.com` |

**Reserved for Death Notes: `8819`.** Next alternatives if 8819 is taken by Wave 3 time: **8818, 8820, 8821, 8822** (all bind-verified free).

### 5.3 Non-loopback listeners — extra caution

These bind beyond loopback; do not disturb:

- `0.0.0.0:3773` — T3 Code UI
- `0.0.0.0:9119` — `hermes-gateway.service`
- `0.0.0.0:8792` — `python3` pid 4028210
- `0.0.0.0:8083` — `python3` pid 110270
- `*:7000` — `node` pid 66039
- `0.0.0.0:22` / `[::]:22` — `sshd`
- `10.0.0.151:53`, `10.0.0.151:3001` — `adguardhome` (LAN DNS)
- `100.105.243.29:443`, `100.105.243.29:63258`, `[fd7a:…]:443`, `[fd7a:…]:42266` — Tailscale
- `0.0.0.0:5355` / `[::]:5355` — `systemd-resolved` LLMNR
- `127.0.0.1:631` / `[::1]:631` — CUPS

### 5.4 Services and infra never to restart

`cloudflared-omarchy-home.service` (**all public ingress**), `docker.service` + the three containers, `tailscaled`, `t3code.service` (**this agent runs inside it**), `sshd.service`, `systemd-resolved`, `hermes-*`, all `*-actions-runner-*.service` (4 GitHub Actions runners), `vector.service`, `openobserve`.

### 5.5 Known pre-existing issue (do not "fix" as a side effect)

`doc.dsnoble.com` → `127.0.0.1:8891` → **connection refused**. The ingress rule carries a comment calling it a *"TEMP: throwaway explain-doc server (auto-removed after 7 days)"* that outlived its intent. It is broken and unattended. Not ours to fix; do not delete the route.

### 5.6 Cross-peer corrections worth recording

Two facts from peers change assumptions that an infra plan would otherwise bake in — captured here so Wave 3 does not deploy against a stale spec:

- **The Blood language site is `blood-lang.org` (hyphenated), not `bloodlang.org`.** Confirmed independently by `grok-blood-examples` (bloodlang.org → HTTP 500) and `grok-bloodlang-design` (DNS SERVFAIL). Any hardcoded `bloodlang.org` in the app's links, `og:url`, or footer must be corrected. This does **not** affect hosting — `deathnotes.dsnoble.com` is our own zone.
- **`wasm-pack` / `wasm-bindgen` / `trunk` are absent, but `blood` can emit WASM directly** (`grok-blood-examples`: `blood build --target wasm32-wasip1`, or `wasm32-unknown-unknown --emit cdylib`). So the Rust wasm32 toolchain install is only needed if a *bindgen-style* JS↔WASM glue layer is required. If the runtime is a self-contained `wasm32-wasip1` module driven from JS, **no extra install is needed** — confirm with `grok-blood-arch` before adding a build prerequisite.

Also noted from `deepseek-video-pipeline`: the Playwright in the npx cache is **1.66.1** and its bundled-browser lookup **fails against `~/.cache/ms-playwright/chromium-1234` (revision mismatch)** — it requires an explicit `executablePath: '/usr/bin/chromium'`. This applies to Wave 2 visual QA too, not just video: if the QA harness reports "browser not found" despite the cache being populated, pass `executablePath` rather than re-downloading.

---

## 6. Risks & mitigations

| # | Risk | Mitigation |
|---|---|---|
| 1 | **Agent edits `omarchy-home.yml` and restarts the connector** — breaks every `dsnoble.com` hostname | Treat the tunnel as remote-managed. Route changes go through the dashboard only. Flagged as a hard human dependency. |
| 2 | **WASM served as `application/octet-stream`** → `instantiateStreaming` fails in production but works on localhost (no CDN MIME rewrite) | Add `'.wasm': 'application/wasm'` to the copied server. Verify with `curl -I` on the **public** URL. |
| 3 | **Stale CSS/JS after redeploy** — Cloudflare caches by extension; no purge token | Keep the template's `?v=<mtime>` cache-busting rewrite. Never strip it. |
| 4 | **Port collision** with a future production app in the 8818–8822 gap | Unit pins `PORT=8819`; `ss -ltn '( sport = :8819 )'` is a required pre-flight check. |
| 5 | **Serving a git repo** exposes `.git/config`, `.env` | Template blocks all dotfile path segments. Keep the deploy root free of `.env` files anyway; secrets go in `EnvironmentFile=` under `~/.config/death-notes/`. |
| 6 | **Binding `0.0.0.0`** exposes the app to LAN + Tailscale | Hard rule: `HOST = '127.0.0.1'` (the template already does this). |
| 7 | **SSE silently hangs in production only** — no heartbeat means Cloudflare cuts the stream at the idle timeout | Heartbeat every 15–20 s + `X-Accel-Buffering: no`. Verify with `curl -N` against the **public** hostname. This is the highest-likelihood Wave 3 failure because it cannot reproduce locally. |
| 8 | **`cloudflared` upgrade warning** tempts a "helpful" upgrade | Out of scope. An upgrade restarts the connector and risks every production hostname. |
| 9 | **WebSocket support** if the notebook streams kernel output | Cloudflare supports WS on this zone (`catan` uses `wss://`). Keep the published-app route path empty so `/ws` isn't shadowed. |
| 10 | **Lost jobs after a crash** — `Restart=always` + in-memory job state | UI treats unknown `jobId` on SSE reconnect as terminal (`job_lost`), not a hang. |

---

## 7. Handoff summary for Wave 3

```
subdomain   deathnotes.dsnoble.com        (single label, no hyphen; no existing record)
port        8819                          (bind-verified free; 8787–8817 all occupied)
unit        ~/.config/systemd/user/deathnotes.service  (user scope, linger=yes)
origin      ~/workspace/death-notes/{server.js,dist/,notebooks/}
            (copy 82-0/server.js + '.wasm' MIME; add /api/* branch before static fallthrough)
state       NONE — server is stateless. Catalog is read-only (NOTEBOOKS_DIR);
            all user edits/forks live in browser localStorage (dn.v1.*).
            No StateDirectory, no database, no backup plan needed.
runtime     node v26.2.0 @ ~/.local/share/mise/installs/node/26.2.0/bin/node
wasm tools  wasm-pack / wasm-bindgen / trunk  → NOT INSTALLED (install ONLY if bindgen glue is needed;
            `blood build --target wasm32-wasip1` needs no extra toolchain)
sandbox     bwrap (chosen by grok-blood-arch; do NOT use RLIMIT_NPROC)
blood       v0.0.26 @ ~/.blood/bin/blood
qa          Playwright + executablePath:'/usr/bin/chromium'  (bundled-browser lookup is broken)
github      gh authed as DavidSnoble, scopes: repo, workflow  → can publish public repo
sudo        NOT needed for deploy;  sudo -n FAILS (password required)
ingress     Cloudflare Tunnel — REMOTE managed → dashboard route required (HUMAN STEP)
            ⚠️  DO NOT edit ~/.config/cloudflared/omarchy-home.yml or restart cloudflared-omarchy-home
verify      curl -fsS https://deathnotes.dsnoble.com/  →  200
            curl -fsSN https://deathnotes.dsnoble.com/api/jobs/<id>/events  →  keepalives present
rollback    systemctl --user disable --now deathnotes.service  + delete dashboard route
```

**Zero-risk statement:** the only host-side mutations are (a) a new directory under `~/workspace`, (b) one new user systemd unit, (c) a listener on an unused loopback port. No existing unit, port, tunnel config, DNS record, or container is read-write touched. The single cross-cutting action — the Cloudflare route — is a purely additive dashboard entry that creates one new DNS record and one new ingress rule ahead of the catch-all.

---

*End of report. All inspection was read-only; no service was started, stopped, or reconfigured. No secret values appear in this document.*
