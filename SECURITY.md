# Security policy

## Scope

contention-lab runs against **local devnets only** (Yaci DevKit). It generates throwaway test wallets, talks to a local Store/admin API, and never handles mainnet keys, seed phrases of real value, or private infrastructure. Findings in that scope still matter to us.

## Reporting a vulnerability

Please **do not** open a public issue for security problems.

- Prefer GitHub's private vulnerability reporting for this repository (Security tab → "Report a vulnerability").
- If that is unavailable, contact the repo owner via GitHub (@AliDem1) with details.

We aim to acknowledge within a few days and to ship a fix or documented mitigation with the next release cycle.

## Notes for reviewers

- The tool's threat model is small: it is a measurement CLI, not a wallet. The main risks are supply-chain (dependencies) and anything that could be tricked into sending to unintended addresses (it only sends to addresses it generated or to script addresses derived from fixtures).
- Dependency updates: `npm audit` is clean at time of writing; CI pins `@meshsdk/core` to `^2.0.1` deliberately (the TxBuilder API is 2.x-only) — verify any bump against SPEC.md §4 before merging.
