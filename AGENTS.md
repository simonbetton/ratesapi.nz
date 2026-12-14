<!-- BEGIN @tanstack/oracles (template 4) -->

## Oracle tests

This repository tests its design with `@tanstack/oracles`. An oracle captures public promises as laws and compares the implementation with an independent model. Work on the oracle before changing the production code it covers.

### Ownership

Maintainers decide the laws, their authority and their limits. Propose changes to them and wait for approval before adopting them. When changing code an oracle owns, keep it simple, fast and readable. Refactor where doing so improves the code you touch and preserves the laws. Offer larger improvements elsewhere separately.

### Workflow

- Probe the real code first. Use small, repeatable scripts and show the output behind each finding or proposed law.
- Write each law as a "For every …" sentence. Cite its source in documentation, a test or a maintainer decision. Record unresolved questions as limits.
- Reproduce a confirmed bug with a failing oracle history on unchanged code. Then fix it and show both runs.
- Never skip or quarantine an oracle, use `test.fails`, loosen an expectation or introduce a switch that disables a check.
- Model what a caller can rely on independently of the production algorithm. Compare every observable result covered by the law. Calibrate each law with a wrong answer that its check must reject.
- Run oracles through `oracle-gaps` only. Use `bun run test:oracles` at the repository root. Vitest selects `apps/api/test/**/*.oracle.ts`. Keep the existing Bun tests separate.
- Start the gap check in the background with a unique log from `mktemp`. Record the process ID. Read new output every few seconds and act on baseline failures first. Stop a run only by its recorded ID.
- Inspect each gap, a change to owned code that no law detects. Widen the histories or observations under approved laws. Never dismiss a surviving change as equivalent. Keep going until a bug or design question emerges.
- Report each class of bugs with the rule it breaks, the smallest witness and the measured share of inputs affected.
- Run `bun run lint:oracles` after editing an oracle or production file. Fix every report without disabling rules. Run `bun run --filter api typecheck` after editing an oracle because Vitest strips types without checking them.

### Skills

Read the applicable installed skill in full and follow it. Run `bun install` at the repository root first if the installed files are missing.

- For exploration and proposed laws, use `node_modules/@tanstack/oracles/skills/oracles-explore/SKILL.md`.
- Before creating or changing an oracle or its owned production code, use `node_modules/@tanstack/oracles/skills/oracles-design/SKILL.md`.
- Before reviewing oracle work, use `node_modules/@tanstack/oracles/skills/oracles-review/SKILL.md`.
- Before acting on review findings, use `node_modules/@tanstack/oracles/skills/oracles-evaluate-review/SKILL.md`.
- For installation and upgrades, use `node_modules/@tanstack/oracles/skills/oracles-setup/SKILL.md`.

<!-- END @tanstack/oracles -->
