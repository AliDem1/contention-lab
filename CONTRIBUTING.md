# Contributing to contention-lab

Thanks for your interest! This tool measures UTxO contention on Cardano devnets — it exists because contention is the most-cited Cardano DX pain point and no open-source tool measures it (see [SPEC.md §1](SPEC.md)).

## Ground rules

- **Read [SPEC.md](SPEC.md) §4 (verified facts) before touching anything transaction-related.** Every API claim there was proven against a live devnet in CI; don't replace a verified fact with an assumption.
- **Read [AGENTS.md](AGENTS.md)** if you are an AI agent (or want the fast version): repo map, local dev loop, verification model, hard-won invariants, push hygiene.
- One feature at a time. Verify holistically before moving on: `npm run typecheck` + `npm test` green locally, then push and let CI verify on-chain.
- **CI is the source of truth for on-chain behavior.** Every push to `main` runs the 16-phase live test and publishes results as a GitHub issue (label `ci-results`). A change is done when CI is green.
- Keep it KISS and DRY. No new dependencies without strong reason. Comments explain WHY and cite the CI run that proved the fact.

## Local dev loop

```bash
npm install
npm run typecheck     # must be green before any push
npm test              # unit tests (node:test; no devnet needed)

npm i -g @bloxbean/yaci-devkit
yaci-devkit up --enable-yaci-store --block-time 1 --slot-length 1 --epoch-length 500 &
# wait for :8080 and :10000, then:
npx tsx src/cli.ts check
npx tsx src/cli.ts race --racers 5 --settle-timeout 15000
npx tsx src/cli.ts script-race --racers 5            # Aiken fixture
```

See [examples/](examples/) for runnable recipes (first run, scenario cookbook, adding a contract language).

## Before opening a PR

- [ ] `npm run typecheck` and `npm test` pass
- [ ] A live devnet run reproduces the behavior you changed (or a unit test covers it)
- [ ] Docs updated where behavior changed (SPEC.md is the source of truth; README for user-facing changes)
- [ ] CI green on your branch's push (results issue linked in the PR)

## Reporting problems

Use the issue templates. For reproducible bugs, include: devkit version (`yaci-devkit --version` or the CI issue link), the command you ran, and the JSON report from `reports/`. Security issues: see [SECURITY.md](SECURITY.md).
