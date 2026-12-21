# WapiX anti-ban middleware fork

Local fork of the ready-made anti-ban middleware, so WapiX has full control
over its defaults, presets, and algorithms instead of depending on the npm
release. The gateway still uses the npm package today; switching the
dependency is a separate next step (see "How the gateway will consume it").

## Fork details

- Upstream: https://github.com/kobie3717/baileys-antiban
- Local path: `fork/baileys-antiban/`
- Remote: `upstream` (renamed from `origin`; no push remote of our own yet)
- Branch: `gateway-fork`
- Base commit: `0c805095bf7576e7885932400203e984e55fa90d`
  ("feat: v4.8-4.10 — MessageTypeRegistry, State Export, TopologyThrottler,
  ReputationVoucher", 2026-06-11)
- Version at base: 4.10.0 (same as the npm version the gateway uses now)
- Source changes so far: none. This is a clean fork; control features come next.

## License

MIT, Copyright (c) 2026 Kobus Wentzel. We may use, copy, modify, merge,
publish, distribute, sublicense, and sell copies, provided the copyright
notice and permission notice are included in all copies or substantial
portions. Keep `fork/baileys-antiban/LICENSE` and existing copyright headers
intact in anything we ship. The software is provided "as is", without
warranty — upstream owes us no support or fixes.

## What is in the repo

- TypeScript source in `src/` (~45 modules: rate limiter, warm-up, health
  monitor, timelock guard, reply-ratio guard, presence choreographer,
  session stability, presets, wrapper, CLI, and more).
- `dist/` is committed upstream (ESM in `dist/`, CJS in `dist/cjs/`, type
  declarations alongside), and `package.json` "files" ships `dist`,
  `README.md`, `LICENSE`, `CHANGELOG.md`. `prepublishOnly` rebuilds on publish.
- Tests in `tests/` (40+ files, vitest + manual scripts), examples in
  `examples/`, coverage output committed under `coverage/`.
- Node engine: `>=16`. Gateway runs Node 22, fine.
- Runtime dependencies: only `http-proxy-agent`, `https-proxy-agent`,
  `socks-proxy-agent` (proxy support). Baileys transports are optional peer
  dependencies. No install/postinstall scripts in `package.json` scripts.
- Dev dependencies include TypeScript, tsx, vitest, and Baileys (one from a
  pinned GitHub commit) — dev-only, not shipped.

## Build

```bash
cd fork/baileys-antiban
npm install
npm run build   # tsc (ESM + d.ts) && tsc -p tsconfig.cjs.json (CJS) && node scripts/add-cjs-package.cjs
npm run test:check  # tsc --noEmit && manual test script
```

STATUS (2026-12-21): build/test still NOT run. The user approved
"install karke test karo", but the cloned content failed the automated
execution-risk check again in the follow-up session, so install/build/test
remain paused pending a fresh explicit approval in that context. Inspection
so far is read-only plain file viewing (package.json, LICENSE, wrapper.ts,
presets.ts, antiban.ts, webhooks.ts). No fork source was modified.

Read-only findings so far:
- `src/webhooks.ts`: network POSTs only to user-configured webhook URLs,
  Telegram (user-supplied bot token/chat), or Discord (user-supplied webhook
  URL). No default third-party telemetry endpoint seen in this module.
- `src/wrapper.ts`: `wrapSocket` returns `Object.create(sock)` with
  `sendMessage` overridden and `.antiban` attached, so other socket methods
  (including `requestPairingCode`) remain reachable via prototype.
  Defaults to note: group-operation guard ON, legitimacy-signal injector
  (typo injection + correction send) ON unless `legitimacySignals: false`
  is passed in wrapOptions — the gateway does not pass wrapOptions today,
  so customer message text may be altered/duplicated by design; admin
  control should expose/disable this. Auto-respond to incoming is OFF by
  default.
- Admin-control surface (from antiban.ts/presets.ts): config at wrap time
  (preset conservative/moderate/aggressive/high-volume, maxPerMinute/Hour/Day,
  min/max/newChat delay, identical-message limits, burst, warmupDays,
  day1Limit, growthFactor, inactivity threshold, autoPauseAt, group
  multiplier/profiles, persist, logging, risk/timelock callbacks);
  runtime read via `sock.antiban.getStats()` (allowed/blocked, health
  risk/score/reasons, warmup day/limit, rate-limiter usage, delivery,
  ban-recovery) and `getConfig()`; runtime control via `pause()`, `resume()`,
  `reset()`, `exportState()/importState()`. No live config mutation API —
  preset/limit changes apply on next session wrap (reconnect).

## API the gateway depends on

From the committed type declarations, matching current gateway usage in
`src/modules/sessions/session-manager.ts`:

- `wrapSocket(sock, config?, warmUpState?, wrapOptions?)` returns the same
  socket type `T & { antiban: AntiBan }`, so other socket methods (including
  `requestPairingCode`) remain on the wrapped socket.
- Config (`AntiBanInput`): a preset name (`conservative` | `moderate` |
  `aggressive` | `high-volume`) or a partial object with `preset` plus
  overrides — including `maxPerMinute`, `maxPerHour`, `maxPerDay`,
  `minDelayMs`, `maxDelayMs`, `newChatDelayMs`, `warmupDays`, `day1Limit`,
  `growthFactor`, `autoPauseAt`, `persist`, `logging`, and risk callbacks.
  Gateway currently passes preset `moderate`, 8/min, 200/hour, 1000/day,
  `autoPauseAt: 'high'`, a persist path, and logging.

## How the gateway will consume it (next step, not done yet)

Option A — vendor the fork inside the WapiX-GateWay repo:
commit `fork/baileys-antiban` source, gateway `package.json` depends on
`"baileys-antiban": "file:fork/baileys-antiban"`, Render build compiles the
fork first (or we commit its `dist/`).
Pros: one repo, one deploy, no extra GitHub repo, works on Render free plan,
full control in the same commit history as the gateway.
Cons: gateway repo grows (source + tests + coverage; can trim coverage/examples),
upstream merges are manual subtree-style merges, `file:` deps need the fork's
own build step wired into Render's build command.

Option B — user creates a GitHub fork repo (e.g. `gitlokesh1/baileys-antiban`),
gateway depends on the git URL pinned to a commit/branch.
Pros: clean separation, GitHub "Sync fork" for upstream updates, reusable by
other projects, standard fork workflow.
Cons: second repo to maintain, Render must clone it at install (private repo
needs access token wiring), git dependencies install slower and can break
builds if the branch moves; pinning to a commit SHA is essential.

Recommendation: Option A for now. WapiX is one product on Render free plan;
vendoring keeps deploys self-contained and lets admin-panel middleware
settings and fork changes ship together. Move to Option B later if the fork
needs its own release cycle or other projects reuse it. Either way, keep the
LICENSE and copyright notices, and trim `coverage/` before committing.

## Pulling upstream updates

```bash
cd fork/baileys-antiban
git fetch upstream
git log --oneline gateway-fork..upstream/main   # what is new
git merge upstream/main                          # resolve conflicts in our changed files
npm run build && npm run test:check              # after approval to run code
```

Keep our changes on `gateway-fork` in small, clearly named commits so merges
stay reviewable. Never force-push over upstream history.

## What "full control" now allows vs what stays upstream

Ours to change in the fork: default preset values and limits, delay/warm-up
curves, health/risk scoring thresholds, auto-pause behavior, logging,
persisted state format, new config options exposed to the WapiX admin panel
(global and per-customer middleware settings), bug fixes without waiting for
an npm release, and removing modules WapiX does not need.

Still upstream-owned: the original code and copyright (MIT notices stay),
the design of modules we do not rewrite, and any future upstream features we
choose to merge. Forking gives control of our copy; it does not make the
middleware "ours" for attribution, and it does not remove WhatsApp ban risk —
Baileys remains unofficial and no setting guarantees safety.
