# WapiX Gateway — Proper Backend (v0.3, reviewed & strengthened)

![Wapix logo](assets/wapix-logo.svg)

Multi-tenant WhatsApp gateway that other platforms can buy and use via API:
signup → get API key → connect WhatsApp by QR → send messages → receive webhooks.

## Design decisions (important)

- **Anti-ban:** ready-made middleware only —
  [baileys-antiban](https://github.com/kobie3717/baileys-antiban), integrated with
  `wrapSocket()`. We do **not** write our own anti-ban logic.
- **Baileys:** npm `@whiskeysockets/baileys` for now. A clean local fork is at
  `fork/baileys` (branch `gateway-fork`, see `FORK.md`). To switch later:
  build the fork and change the dependency to `"@whiskeysockets/baileys": "file:./fork/baileys/packages/..."` (exact path depends on the fork's package layout), then re-run tests.
- **Safety rules:** only opt-in recipients (`recipientOptIn: true` is required),
  no cold bulk / spam features, and **never promise 100% anti-ban**.
  Baileys is not the official WhatsApp Business API; ban risk is not zero.

## Architecture / file structure

```text
src/
├── config/env.ts                 env validation (zod)
├── db/database.ts                async DB layer: PostgreSQL (DATABASE_URL) or SQLite (local) + schema + plan seed
├── lib/crypto.ts                 scrypt passwords, HS256 JWT, hashed API keys, webhook HMAC
├── lib/errors.ts
├── lib/url-safety.ts             webhook SSRF guard (private IP / metadata / DNS)
├── middleware/auth.ts            JWT auth, API-key auth, rate limit, errors, request-id, CORS/headers
├── modules/
│   ├── auth/auth.routes.ts       register / login / me
│   ├── tenants/tenants.routes.ts plans, usage, webhook settings
│   ├── api-keys/api-keys.routes.ts create (shown once) / list / revoke
│   ├── sessions/session-manager.ts multi-session Baileys + wrapSocket, QR/pairing, reconnect, restore
│   ├── sessions/session-store.ts   session rows + lazy default session
│   ├── sessions/auth-state.ts      per-session encrypted DB auth state (legacy-AAD fallback)
│   ├── sessions/sessions.routes.ts session CRUD + per-session/legacy connect/status/disconnect
│   ├── messages/messages.routes.ts send (opt-in, plan limit), list, get
│   └── webhooks/webhook-service.ts signed webhook delivery + retry + log
├── queue/message-queue.ts        per-session queue, concurrency 1 per session, retry x3
├── app.ts                        Express app wiring, /health, /ready
└── server.ts                     entrypoint + session restore on boot
tests/                            backend + multi-session + postgres (PGlite) node:test suites
fork/baileys/                     local Baileys fork (unmodified)
data/                             middleware state files (+ local SQLite DB in dev) (gitignored)
```

Database tables: `plans, users, tenants, api_keys (hashed), sessions,
whatsapp_auth (encrypted WhatsApp credentials), messages, webhook_deliveries, settings`.

## Run

Requires Node.js >= 22. Local dev uses built-in SQLite (zero setup);
production sets `DATABASE_URL` and uses PostgreSQL.

```bash
npm install
cp .env.example .env   # set a strong JWT_SECRET
npm run dev            # or: npm run build && npm start
npm test
```

Env vars: `NODE_ENV, PORT, JWT_SECRET, DATA_DIR, DATABASE_URL, DATABASE_PATH, CORS_ORIGIN, LOG_LEVEL, TRUST_PROXY, ADMIN_EMAILS`
(see `.env.example`).

## API examples

```bash
# 1) Register (creates user + tenant on free plan)
curl -X POST localhost:3000/api/auth/register -H 'content-type: application/json' \
  -d '{"email":"you@example.com","password":"password123","businessName":"My Shop"}'
# -> { token, user, tenant }

# 2) Create API key (dashboard JWT; full key shown only once)
curl -X POST localhost:3000/api/api-keys -H 'content-type: application/json' \
  -H 'authorization: Bearer <TOKEN>' -d '{"name":"Main"}'
# -> { apiKey: "wg_live_...", prefix, ... }

# 3) Connect WhatsApp (API key) -> scan qrDataUrl with WhatsApp > Linked devices
curl -X POST localhost:3000/api/sessions/connect -H 'x-api-key: <API_KEY>'
curl localhost:3000/api/sessions/status -H 'x-api-key: <API_KEY>'
# status includes hasStoredSession / canRestart / lastConnectedAt
# While status is "qr", the session object also carries qrLink: a
# https://wa.me/settings/linked_devices#... URL. Opening it on the phone
# that has WhatsApp starts linking, but WhatsApp may still demand a QR
# rescan (companion_reg_refresh), so the dashboard no longer shows it;
# pairing code (copy + open WhatsApp) is the same-phone path. It expires
# with the QR and is a secret
# like the QR itself — never log or share a fresh link.

# 3c) Restart session from stored auth (no QR/pairing code) — e.g. after a
#     server restart. 409 when no saved session exists.
curl -X POST localhost:3000/api/sessions/restart -H 'x-api-key: <API_KEY>'

# 3b) Or connect with a pairing code instead of QR (dashboard: Connect > Pairing Code tab)
#     Customer enters the code in WhatsApp > Settings > Linked devices > Link a device
#     > "Link with phone number instead". Rate-limited: 1 code / 30s, max 5/hour per session (50/hour per account).
curl -X POST localhost:3000/api/sessions/pairing-code -H 'content-type: application/json' \
  -H 'x-api-key: <API_KEY>' -d '{"phone":"919999999999"}'
# -> { code: "ABCD-1234", phone: "919999999999", status: "qr", sessionId }  (409 if already connected)

# 4) Set webhook (dashboard JWT)
curl -X PUT localhost:3000/api/tenant/webhook -H 'content-type: application/json' \
  -H 'authorization: Bearer <TOKEN>' -d '{"url":"https://your-site.com/webhook"}'

# 5) Send message (opt-in recipients only)
curl -X POST localhost:3000/api/send-message -H 'content-type: application/json' \
  -H 'x-api-key: <API_KEY>' -H 'idempotency-key: order-12345' \
  -d '{"to":"919999999999","text":"Hello!","recipientOptIn":true}'
# -> 202 { messageId, status: "queued", sessionId }  (409 if WhatsApp not connected)

# Optional image + caption, and EXPERIMENTAL interactive CTA button:
#   {"to":"919999999999","text":"Caption","recipientOptIn":true,
#    "imageUrl":"https://example.com/offer.jpg",
#    "button":{"text":"Open offer","url":"https://example.com/offer"}}
# imageUrl must be public https (private/internal hosts rejected, SSRF guard).
# buttons: up to 3 native-flow buttons — {type:"url",text,url},
# {type:"reply",text,id}, {type:"copy",text,copyCode}, {type:"call",text,phone}.
# Reply buttons cannot mix with url/copy/call (WhatsApp renders one kind).
# list: {buttonText, sections:[{title, rows:[{id,title,description}]}]}
# (single_select, phone apps only; mutually exclusive with buttons).
# Button/list taps arrive in the message.received webhook as
# buttonReply {id,text} / listReply {id,title,description}.
# STOP/UNSUBSCRIBE (button or text) opts the number out: sends then
# return 403 until START/JOIN or DELETE /api/opt-outs/{phone}
# (GET /api/opt-outs lists them).
# stopAutoReply (default true; dashboard Send page switch): when the
# recipient later sends STOP/START they get one confirmation message
# (not plan-charged; latest send to that number decides). Wording via
# GET/PUT /api/tenant/auto-reply {stopReplyText, startReplyText}
# (null/empty = default). Repeat STOP/START never re-confirms.
# The button is a native-flow cta_url interactive message, NOT an official
# Business API template: WhatsApp may not render it on every phone and it
# carries higher restriction/ban risk. Test on your own number first.

# 6) Usage / messages
curl localhost:3000/api/usage -H 'x-api-key: <API_KEY>'
curl localhost:3000/api/messages -H 'x-api-key: <API_KEY>'
```

Plans (seeded): free = 100 msgs/month + 1 session, basic = 5,000 + 5 sessions,
pro = 50,000 + 25 sessions, custom = contact sales (see below).
Monthly message limit is enforced on send; session limit on session create.
Payment/billing is **not** integrated yet.

## Multi-session API (multiple WhatsApp numbers per account)

Every tenant has one **default session** (created at register; existing
tenants get theirs lazily on first session/send/status call, and the
pre-multi-session database row + stored credentials migrate onto it).
The legacy endpoints (`POST /api/sessions/connect|pairing-code|restart|disconnect`,
`GET /api/sessions/status`) and sends without a selector use the default
session, so single-number integrations are unchanged.

```http
POST   /api/sessions                 { "name"?, "externalId"? }  -> 201 { session }
GET    /api/sessions                                             -> { sessions, usage: { used, limit } }
GET    /api/sessions/:id                                         -> { session }   (cross-tenant: 404)
DELETE /api/sessions/:id                                         -> { ok: true }  (logout + delete auth + row)
POST   /api/sessions/:id/connect                                 -> Session object (QR in qrDataUrl)
POST   /api/sessions/:id/pairing-code { "phone" }                -> { code, phone, status, sessionId }
POST   /api/sessions/:id/restart                                 -> Session object
POST   /api/sessions/:id/disconnect  { "logout"? }               -> { ok: true, status: "closed", sessionId }
```

Session object: `{ id, tenantId, name, externalId, isDefault, status, phone,
qrDataUrl, qrExpiresAt, hasStoredSession, canRestart, lastConnectedAt,
createdAt, updatedAt }` (list is default-first).

- **Plan limit:** creating beyond `max_sessions` (default counts) -> `403`
  with an upgrade message. `externalId` is the platform's own id for the
  number/user (unique per tenant; duplicate -> `409`).
- **Delete semantics:** deleting the default promotes the oldest remaining
  session to default; deleting the only session recreates a fresh empty
  default, so the legacy API always has a target.
- **Send routing:** `POST /api/send-message` accepts `sessionId` and/or
  `externalId` (both must name the same session, else `400`; unknown or
  another tenant's -> `404`; chosen session not connected -> `409` with the
  failed message recorded against that session). Response `202` includes
  `sessionId`; the queue sends through that session (concurrency 1 per
  session). Idempotency hashing binds the resolved session.
  `GET /api/messages` rows include `session_id`, `session_name`,
  `session_external_id` (null for pre-multi-session messages).
- **Webhooks:** `message.received` data adds `sessionId`, `externalId`,
  `sessionPhone` (existing `from`/`messageId`/`text` unchanged).
- **Per-session state:** stored credentials are encrypted per session
  (AAD binds tenant+session+key; pre-migration rows decrypt via the legacy
  AAD once and are rewritten), the antiban persist file is per session
  (`DATA_DIR/sessions/<tenantId>/<sessionId>/antiban-state.json`; the
  default session inherits the old per-tenant file on first start), pairing
  rate limits are per session (1/30s, 5/hour; 50/hour per tenant), and
  admin pause/resume exists per session and per tenant (all live sessions).
  Middleware code/defaults are untouched — only supported `wrapSocket`
  config is supplied, as before.
- **Disabled tenants** cannot create/connect/pair/restart/send, create API
  keys or set a webhook (`403`); list/get/status/delete/disconnect still
  work. Disabling also disconnects live sessions (no logout), queued sends
  for the tenant fail instead of delivering, and webhook deliveries stop.
- **Plan downgrade below the session count:** excess live sessions
  (beyond default + oldest up to the limit) are disconnected by the admin
  plan/custom-limit change, and excess sessions cannot connect or send
  (`403`) until the plan allows them again or sessions are deleted.
  Stored credentials are kept.

Platform example (one session per end user):

```bash
curl -X POST localhost:3000/api/sessions -H 'x-api-key: <API_KEY>' \
  -H 'content-type: application/json' -d '{"name":"User 123","externalId":"user_123"}'
curl -X POST localhost:3000/api/sessions/<SESSION_ID>/pairing-code -H 'x-api-key: <API_KEY>' \
  -H 'content-type: application/json' -d '{"phone":"919999999999"}'
curl -X POST localhost:3000/api/send-message -H 'x-api-key: <API_KEY>' \
  -H 'content-type: application/json' \
  -d '{"to":"918888888888","text":"hi","recipientOptIn":true,"externalId":"user_123"}'
```

### Custom plan (contact sales)

Plan `custom` (`is_custom = 1`, `price_inr = 0` sentinel — display
"Custom", not ₹0) has generous base limits (500,000 msgs/month, 500
sessions). Admins set per-tenant overrides
(`PATCH /api/admin/tenants/:id/custom-limits`
`{ "customMessageLimit": number|null, "customMaxSessions": number|null }`);
while the tenant is on the custom plan, non-null overrides replace the base
limits everywhere (send limit, session-create limit, `GET /api/usage`,
which also returns `sessions: {used, limit}`, `maxSessions` and the
overrides). Overrides are ignored on non-custom plans, so downgrading
really downgrades. `GET /api/plans` includes `max_sessions` and `is_custom`
for every plan.

### Single-server ceiling (honest note)

All live sockets, the send queue and rate limits are in-process: **one
server instance** can hold every session, and that is the current design
(keep 1 Render instance). Each connected number costs a socket + middleware
state, so total sessions across all tenants are bounded by one machine's
memory/CPU and by WhatsApp's tolerance for many linked devices from one IP.
Boot restore reconnects previously-active sessions with concurrency 3.
Scaling beyond one box needs session sharding (sticky tenant->instance
routing or a session-owner service) plus Redis/BullMQ — not built yet.

Webhook signature: header `x-gateway-signature: sha256=HMAC_SHA256(webhookSecret, rawBody)`.
All events share the envelope `{ tenantId, event, data, sentAt }` and the
same signed delivery + retry + log path:
`message.received` (incoming, incl. buttonReply/listReply),
`opt_out` / `opt_in` (STOP/START state changes only, `{phone, source, sessionId, externalId}`),
`message.status` (`delivered`/`read` transitions, direct chats only),
`session.status` (`connected`/`disconnected`/`logged_out` transitions, deduped).

## Security review fixes (v0.3)

A full review was done and the issues found were fixed, including:

- **Tenant isolation / IDOR:** every query is tenant-scoped; tenant is always
  resolved server-side from JWT/API key, never from client input. Cross-tenant
  message/key access returns 404. (Also fixed: message-route auth no longer
  blocks JWT-only tenant routes like `/api/usage` and `/api/plans`.)
- **Auth:** scrypt with stored params, dummy-hash login (no timing
  enumeration), strict auth rate limit (10/min per IP+email), JWT alg pinned
  to HS256 with mandatory `exp`, 24h token TTL, production requires a
  32+ char `JWT_SECRET` and refuses `CORS_ORIGIN=*`.
- **API keys:** 256-bit secret, SHA-256 hash at rest, shown once, max 10
  active per tenant, revoke is tenant-scoped.
- **Webhook SSRF:** https required in production; localhost / private IPs /
  cloud-metadata (169.254.169.254) / `.internal` blocked; DNS resolution
  checked at save and delivery time; redirects refused; HMAC-signed;
  10s timeout; retry only on transient errors; delivery logged.
- **Messages:** international phone validation/normalization, opt-in
  required, plan-limit check + insert in one DB transaction,
  `Idempotency-Key` support (same key+payload replays, different payload
  conflicts), paginated/filterable history, queue retries only transient
  errors (blocked/permanent fail fast), queue map cannot leak.
- **Sessions:** concurrent connect calls share one socket; disconnect no
  longer auto-reconnects; exponential reconnect backoff with max attempts;
  QR expiry; logout deletes stored credentials; stale DB status never
  reports a dead session as open; webhook delivery does not block
  incoming-message handling.
- **Cross-cutting:** 256kb JSON limit, malformed JSON = 400, security
  headers + CSP + HSTS (prod), CORS allowlist (empty by default),
  rate-limit buckets expire/prune, request-id, path-only logging (no query
  secrets), graceful SIGTERM/SIGINT shutdown (server → queue → sessions → DB),
  indexes on both dialects, SQLite WAL + busy_timeout locally, data dir `0700`,
  DB file `0600` (best effort).

## Production checklist (honest remaining gaps)

- [x] PostgreSQL in production (`DATABASE_URL`); SQLite only for local dev/tests
- [ ] Redis + BullMQ instead of in-process queue + in-memory rate limits (multi-instance)
- [ ] Payments (Razorpay/Stripe), plan upgrades, invoices, refund policy
- [ ] Dashboard/frontend (later, e.g. Ant Design): QR connect, API keys, logs, usage
- [x] WhatsApp session credentials encrypted at rest in DB (AES-256-GCM, `SESSION_ENCRYPTION_KEY`)
- [ ] Encrypt webhook secrets at rest; back up database securely
- [ ] HTTPS termination, secrets manager, monitoring/alerts, email verification
- [ ] Abuse controls: spam complaint handling, admin panel, account suspension
- [ ] DNS-rebinding TOCTOU on webhooks is best-effort only; use an egress proxy for hard guarantees
- [ ] Load test with real numbers (not done yet — no real WhatsApp number was connected in dev)
- [ ] Legal/ToS review: Baileys is unofficial; consider Official WhatsApp Business API for a sellable product

## Deploy on Render (Blueprint)

1. Push this project to a GitHub repo (root of repo = this folder, so `render.yaml` is at repo root).
2. Render Dashboard -> **New -> Blueprint** -> connect the repo.
3. Render reads `render.yaml`: free Node web service + free PostgreSQL
   database (`wapix-gateway-db`) + frontend static site, Singapore region,
   health check `/health`, `JWT_SECRET` auto-generated, and `DATABASE_URL`
   wired from the database automatically.
4. Apply. After deploy, open `https://<service>.onrender.com/health` — should return `{"ok":true}`.

### Restart behaviour (important)

- **Users survive restarts.** Accounts, tenants, plans, API keys and messages
  live in PostgreSQL, outside the web service. Restart/redeploy does not
  reset users (same setup as the older WapiX project).
- **WhatsApp sessions survive restarts.** Linked-device credentials are
  stored AES-256-GCM encrypted in PostgreSQL (`whatsapp_auth` table, key
  from `SESSION_ENCRYPTION_KEY`, auto-generated by the Blueprint). On boot,
  previously active sessions auto-reconnect without QR/pairing code; the
  dashboard also has a **Restart session** button (`POST /api/sessions/restart`)
  for manual recovery. Only if the device was unlinked inside WhatsApp
  (logged out) must the customer pair again.
- **Do not rotate `SESSION_ENCRYPTION_KEY`** (or `JWT_SECRET` when the
  fallback key is in use): stored sessions become undecryptable and every
  customer must pair again.
- **Free PostgreSQL expires after 30 days.** Before expiry, upgrade the
  database to a paid plan or migrate to a new database, or the data is deleted.
- Free web service sleeps after inactivity (first request is slow, WhatsApp
  disconnects while asleep). Keep **1 instance only**.

Local development needs no Postgres: leave `DATABASE_URL` empty and the
backend uses a SQLite file (`DATABASE_PATH`, default `$DATA_DIR/gateway.db`).
Schema is created/seeded automatically on boot in both modes.

## Frontend — landing page, customer dashboard, admin panel (v0.4)

React + Vite + TypeScript + Ant Design (ConfigProvider theme: Wapix purple
`#5b00e6`, yellow `#f5a800`), in `frontend/`. One app, three areas:

| Route | Area |
|---|---|
| `/` | Landing page: hero, features, how it works, pricing (from `/api/plans`), FAQ |
| `/login`, `/register` | Customer auth (backend JWT) |
| `/app` | Customer dashboard: overview + usage |
| `/app/connect` | Connect WhatsApp: QR code or pairing code tabs, status polling, disconnect/logout |
| `/app/api-keys` | Create/list/revoke API keys (full key shown once) |
| `/app/send` | Send test message (opt-in checkbox required) |
| `/app/messages` | Message history (server pagination + status filter) |
| `/app/webhook` | Webhook URL/secret settings |
| `/app/plans` | Current plan + usage (upgrade = coming soon, no fake payment) |
| `/admin` | WapiX Admin overview (admin role only): users, tenants, messages, sessions |
| `/admin/customers` | Customers table: search, change plan, enable/disable tenant |
| `/admin/middleware` | Middleware Control: anti-ban preset/limits/delays/warm-up/toggles, customer health (risk, warm-up, rate usage), pause/resume, per-customer preset override |

### Run locally (two terminals)

```bash
# Terminal 1 — backend on http://localhost:3000
cp .env.example .env
# edit .env: set CORS_ORIGIN=http://localhost:5173
#            set ADMIN_EMAILS=you@example.com  (your admin login email)
npm install
npm run dev

# Terminal 2 — frontend on http://localhost:5173
cd frontend
cp .env.example .env   # VITE_API_URL=http://localhost:3000
npm install
npm run dev
```

Open http://localhost:5173 — register, connect WhatsApp by QR, create an API key.
If your email is in `ADMIN_EMAILS`, you get the admin role on register/login and
land on `/admin` after login. Existing accounts are promoted on next login.

### Admin APIs (backend, JWT + admin role)

```http
GET   /api/admin/stats
GET   /api/admin/tenants?limit=100&offset=0&search=   # + session_count, connected_sessions, custom_* overrides
PATCH /api/admin/tenants/:id/plan      { "plan": "basic" | "custom" | ... }
PATCH /api/admin/tenants/:id/disabled  { "disabled": true }
PATCH /api/admin/tenants/:id/custom-limits { "customMessageLimit": n|null, "customMaxSessions": n|null }
GET   /api/admin/middleware            # settings + defaults + preset summaries
PUT   /api/admin/middleware            # full settings (strict validation)
PATCH /api/admin/middleware            # partial settings
POST  /api/admin/middleware/reset      # back to defaults
GET   /api/admin/middleware/health?limit=200&offset=0  # per-customer health + pagination; top-level = default session, sessions[] = each session
POST  /api/admin/middleware/tenants/:id/pause   # pause ALL live sessions of tenant (409 if none live)
POST  /api/admin/middleware/tenants/:id/resume
POST  /api/admin/middleware/sessions/:sessionId/pause   # pause one session
POST  /api/admin/middleware/sessions/:sessionId/resume
PATCH /api/admin/middleware/tenants/:id/preset  { "preset": "conservative" | null }
```

Non-admins get `403`. A disabled tenant cannot send messages or connect a
WhatsApp session (`403`), but can still log in and view the dashboard.
Disabling disconnects its live sessions (response `disconnectedSessions`);
plan/custom-limit changes that drop the session limit below the current
count disconnect the excess sessions the same way.

### Middleware Control (admin panel)

Middleware (`baileys-antiban`) ka code/defaults change nahi hota — admin panel
sirf uski supported `wrapSocket` setting deta hai. Global settings DB
(`settings` table) mein save hoti hain; defaults bilkul purane behaviour wale
hain (preset `moderate`, 8/min, 200/hour, 1000/day, `autoPauseAt: high`,
legitimacySignals ON, groupOpGuard ON, autoRespond OFF, delay/warm-up preset
ke). Nullable field khali chhodo to preset ka value lagta hai. Setting
customer ke **naye reconnect** par lagti hai (middleware mein live
config-change API nahi hai); Pause/Resume turant lagta hai. Per-customer
preset override set karo to woh customer us preset ke limits/delay/warm-up par
chalta hai, feature toggles global wale rehte hain.

Dashboard send/messages also accept the dashboard JWT (in addition to
`x-api-key`), so customers can test from the UI without pasting an API key.
Tenant is always resolved server-side; isolation is unchanged.

### Deploy notes (Render)

- Backend + Postgres + frontend are all in `render.yaml` (free plans, testing phase).
- Frontend later: deploy `frontend/` as a separate Render **Static Site**
  (build: `npm run build`, publish: `dist`), set `VITE_API_URL` to the backend
  URL, and set backend `CORS_ORIGIN` to the frontend origin (never `*` in prod).
  Add a rewrite rule `/* -> /index.html` for client-side routing.
- Free-plan limits still apply: backend sleeps (session reconnects on wake
  from stored auth) and free Postgres expires after 30 days. Users/data and
  WhatsApp sessions in Postgres survive restarts. Move to paid plans before
  real customers.
