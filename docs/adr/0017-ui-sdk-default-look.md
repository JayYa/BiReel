# ui-sdk is the component layer, with its default look

Every control in the React client is a `@ui-sdk/react` component (Button, Field, Input, Select, Radio, Checkbox, AlertDialog, Collapsible, Progress, Toast), styled only by ui-sdk's default stylesheet `@ui-sdk/core/web.css`, imported once in the client entry. We don't override any `--ui-*` token, so colors, fonts and corners are ui-sdk's defaults and dark mode follows the system through its `color-scheme: light dark`. ui-sdk gives us keyboard handling, focus management, pending buttons and screen reader announcements that our hand-written controls kept getting wrong one component at a time.

We delete all custom styling rather than restyling it on top of ui-sdk. The old stylesheets were a provisional design with nothing worth keeping, and a planned redesign is easier to start from ui-sdk's defaults plus one small, clearly provisional layout file (columns, spacing, thumbnail width, list layout; no colors, fonts, radii or shadows). That redesign will style ui-sdk's `data-slot` and `data-*` state attributes, so it won't need component changes; class names exist only for that layout file.

`lucide-react` stays. ui-sdk ships no icons, so there is nothing to replace it with; icons drop their own `size` and `className` and take their color from the surrounding text. Inside a ui-sdk part, web.css sizes them (`[data-slot] > svg` is 1rem); everywhere else they keep lucide's default size, since the layout file only arranges things.

We accept that ui-sdk is in beta (`0.1.0-beta.23` at adoption). The project's exact-version pinning (`savePrefix: ''`) means an upgrade only happens on purpose, and each upgrade has to be checked for breaking changes.

UI tests keep their one seam (ADR-0007): they render the whole `App` against `createTestApp` and query by role and accessible name. ui-sdk runs for real in them, not mocked; the jsdom gaps it needs (popovers, animations, `ResizeObserver` and the like) are stubbed once in `tests/setup.ts`.
