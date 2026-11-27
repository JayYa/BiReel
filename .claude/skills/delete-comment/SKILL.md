---
name: delete-comment
description: Triage the repo's code comments, delete them, file issues for hacks they excused, move decisions into ADRs, and lower the comment ratchet.
disable-model-invocation: true
---

# Delete comments

The `bireel/no-comments` lint rule (`scripts/lint/no-comments-plugin.mjs`) bans code comments. Files listed in the ratchet baseline `scripts/lint/comment-baseline.json` may keep their current count and no more. Lint fails when a file goes over its count, and also when it drops below its count without the baseline being lowered. Lint-directive comments are exempt: `oxlint-disable*`, `eslint-disable*`, `@vitest-environment` and `/// <reference>`.

Run `pnpm comments` for the `list`, `strip` and `ratchet` commands.

## 1. Inventory

Run `pnpm comments list [paths...]`. A scope given by the user (paths or a directory) goes in as `paths`. Comments outside JS/TS also count: `#` lines in shell files, `.gitattributes` and workflow YAML, and `rem` lines in `.cmd` files. Find those with grep.

Done when every comment in scope is in your working list.

## 2. Categorise

Read each comment next to the code it annotates, and place it in exactly one category:

- **Tautology**: it repeats what the code already shows. Test step narration ("Verify X", "1. Submit job") and JSDoc type annotations in `.mjs` files fall here, because `tsconfig.json` does not check `scripts/`.
- **Stale**: it describes code or behaviour that no longer exists.
- **Excuse**: it justifies a hack, such as a test-only branch in production code, a `catch {}` that swallows more than the one error it names, or a silent failure.
- **Decision record**: it records a non-obvious choice or an external fact the code relies on, such as a platform quirk, a spec rule or a safety trade-off.

When a comment fits both Excuse and Decision record, ask whether the code should change. If it should, it is an Excuse.

Done when every comment has exactly one category.

## 3. Act

- **Tautology / Stale**: delete it.
- **Excuse**: delete it, then file one GitHub issue per hack with the `needs-triage` label (see `docs/agents/issue-tracker.md`). The issue names the location, what the hack swallows or bypasses, and the fix. Put sites that share one hack, such as every swallow-all `catch`, in one issue as a table.
- **Decision record**: before deleting it, move its content into `docs/adr/`. Extend the existing ADR for that area when one exists, and otherwise add the next numbered ADR (`status: accepted` frontmatter, prose, in the style of `0001-local-web-app.md`). Use `GLOSSARY.md` terms. Check every claim against the code before you write it down, because the comment may be stale.

`pnpm comments strip [paths...]` deletes every banned JS/TS comment in the given files and removes the lines they leave empty. Run it only after step 3 is complete for those files. Delete non-JS comments by hand, and keep CRLF line endings in `.cmd` files.

Done when every Decision record has an ADR home and every Excuse has an issue number.

## 4. Ratchet and verify

1. Run `pnpm comments ratchet` to lower the baseline to the new counts. It refuses to raise a count. `--allow-increase` is only for deliberately adding a new directive-like exception, and the user has to agree to it first.
2. Run `pnpm run check`.
3. Review the diff for code changed by mistake. Expect only deleted lines, and trailing comments stripped from their lines.

Done when `pnpm run check` passes and the baseline only went down.

## 5. Report

Give per-category counts, the lines removed, the ADRs added or extended, the issue links, and the comments that remain in the baseline.
