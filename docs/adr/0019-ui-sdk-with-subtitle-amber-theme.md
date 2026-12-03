# ui-sdk is the component layer, themed in subtitle amber

Every control in the React client is a `@ui-sdk/react` component, styled by ui-sdk's default stylesheet plus one theme file, `src/client/theme.css`, that overrides only its `--ui-*` color tokens. ui-sdk gives us keyboard handling, focus management, pending buttons and screen reader announcements that our hand-written controls kept getting wrong one component at a time. The one accent is subtitle amber, because the Bilingual Subtitle is what BiReel adds to a Source Video; it marks a page's primary action and the user's current place, never a Job status, so red stays for failure and green for success. `DESIGN.md` holds the palette and where each color goes.

Styling targets ui-sdk's `data-slot`, `data-variant` and state attributes, so it needs no component changes beyond choosing a variant. Our own class names exist only for the provisional layout in `src/client/styles.css`, which carries no colors, fonts, radii or shadows.

We accept that ui-sdk is in beta. Exact-version pinning (`savePrefix: ''`) means an upgrade only happens on purpose, and each upgrade has to be checked for renamed `--ui-*` tokens, which would silently drop the theme.

## Considered Options

- **ui-sdk's default look with no token overrides.** We adopted ui-sdk this way and deleted all custom styling, so a redesign could start from a clean base. We dropped it once the redesign chose a color: the defaults are grayscale, so the primary button, progress and focus were black or gray with no BiReel identity.
- **A blend of the tools' brand colors** (YouTube red, DeepSeek blue, FFmpeg green; yt-dlp has none): rejected. Together they are the RGB primaries and read as noise; an average lands on a generic violet; red and green collide with failure and success; and YouTube red suggests an official YouTube product. Those colors belong to the tools, not to BiReel.
