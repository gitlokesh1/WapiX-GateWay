# Local Baileys Fork

- Local fork path: `fork/baileys`
- Upstream: https://github.com/WhiskeySockets/Baileys
- Upstream remote name: `upstream`
- Fork branch: `gateway-fork`
- Base commit: `4203cf94bd27257d678c90d38ec49953c852bbdd`
- License: MIT (keep the upstream LICENSE and copyright notices)

## Current state

No source changes yet. This is a clean local fork, ready for our changes.

## Rules for changes

1. Make gateway-specific changes only on `gateway-fork`.
2. Keep each change small and write why it was made here.
3. Do not remove upstream license / credit.
4. Anti-ban stays in the ready-made `baileys-antiban` middleware.
   We do not write our own anti-ban middleware inside the fork.

## Update from upstream later

```bash
cd fork/baileys
git fetch upstream
git merge upstream/master
```

Resolve conflicts, then rebuild and test the gateway before using it.
