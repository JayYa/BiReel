# ui-sdk is the component layer, themed in subtitle amber

> **Partially superseded by [ADR-0027](0027-graphite-theme-and-self-hosted-typography.md)**: the `@ui-sdk/react` component layer and `theme.css` / `styles.css` separation still stand; the subtitle amber brand accent was replaced by the graphite + action blue theme and self-hosted typography.

Every control in the React client is a `@ui-sdk/react` component, styled by ui-sdk's default stylesheet plus one theme file (`src/client/theme.css`) that overrides only its `--ui-*` color tokens. ui-sdk gives us keyboard handling, focus management, pending buttons and screen reader announcements that hand-written controls kept getting wrong one component at a time. Styling targets ui-sdk's `data-slot`, `data-variant` and state attributes so we never fork components; `src/client/styles.css` holds layout only. The single brand accent is subtitle amber (`DESIGN.md` owns the palette, contrast and usage rules).

We accept that ui-sdk is in beta. Exact-version pinning (`savePrefix: ''`) means an upgrade only happens on purpose, and each upgrade has to be checked for renamed `--ui-*` tokens, which would silently drop the theme.

## Considered Options

- **ui-sdk's default look with no token overrides.** We adopted ui-sdk this way to start from a clean base, and dropped it once the redesign chose a brand accent: the defaults are grayscale and leave primary actions without BiReel identity.
- **Tool brand colors** (YouTube red, DeepSeek blue, FFmpeg green): rejected. They clash with failure/success semantics and belong to the underlying tools rather than BiReel.
