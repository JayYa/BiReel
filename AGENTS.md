## Agent skills

### Issue tracker

Issues and specs are tracked in GitHub Issues (`JayYa/BiReel`) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the default five canonical triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.

### Verification

After code-review fixes and before marking a PR ready for review (or claiming a local feature works), run the `verify-bireel` skill whenever the change touches `src/client` or `src/server` (once on the integration branch, not inside per-ticket subagents). Add `--mock-upstreams` when the change touches YouTube inspect/`解析`, downloads, jobs, DeepSeek, or cookies.

## ui-sdk

Before using ui-sdk, follow the `ui-sdk` skill if it's installed, and read `node_modules/@ui-sdk/react/docs/llms.txt`. To build a new component, also search `node_modules/@ui-sdk/react/docs/core.md` by heading, and read `rendering.md` next to it.
