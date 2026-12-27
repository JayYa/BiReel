# Graphite theme with action blue accent and self-hosted typography

> **Partially supersedes [ADR-0019](0019-ui-sdk-with-subtitle-amber-theme.md)**: keeps `@ui-sdk/react` as the component layer and the `src/client/theme.css` (color, typography, motion) vs `src/client/styles.css` (layout) split, while replacing the subtitle amber brand accent with a graphite dark/light system (`light-dark()`) and action blue primary color (`DESIGN.md` owns the palette, type scale, contrast and usage rules).

The client adopts a graphite download-manager aesthetic with automatic light and dark modes (`color-scheme: light dark`), action blue primary actions (`--ui-primary`), and the sky-blue cat brand mark (`public/favicon.svg` and `public/favicon.ico`). Brand, interface, and monospace fonts (`Bricolage Grotesque`, `Onest`, `JetBrains Mono`) are self-hosted as variable WOFF2 files under `public/fonts/` and preloaded from `index.html`, honoring [ADR-0001](0001-local-web-app.md) with zero external font CDN requests and falling back cleanly to system CJK sans-serif fonts for Chinese text.

## Considered Options

- **Keep the subtitle amber accent from ADR-0019**: Rejected because amber competed with warning/outdated states in a dense task queue and felt visually flat under dark mode.
- **Load fonts from Google Fonts or a third-party CDN**: Rejected because BiReel is a local-first tool ([ADR-0001](0001-local-web-app.md)) that must render offline without external network dependencies.
- **System fonts only**: Rejected because the `BiReel` wordmark and compact numeric progress rows lacked distinct brand identity and consistent geometric rhythm across Windows and macOS.
