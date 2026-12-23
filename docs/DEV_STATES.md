# Browser dev states

`pnpm dev` runs the browser preview, which keeps its database in `localStorage["sprigo.devdb"]`. The dev-only
state panel and scenario picker exercise every app state there without reading or writing the Tauri database.
Everything lives under [`src/dev/`](../src/dev/) and is compiled out of production
(`import.meta.env.DEV && !isTauri && !isWeb`).

## Opening the panel

- `Cmd/Ctrl+Shift+D` or `Alt+Shift+D` toggles the floating dev panel. It renders nothing while closed; Escape or
  its close button hides it. No floating button is added over the app chrome.
- `?devpanel=1` opens the panel on load and reopens it on every reload while the parameter is present. It works
  alongside `?scenario=`, and switching scenarios keeps `devpanel=1` and the current hash route (`#learn`,
  `#practice`, …) intact. Query parameters are read from `location.search`, separate from the hash route.
- In the browser console, `window.sprigoDev.open()`, `.close()` and `.toggle()` control the same panel (dev build
  only), for host browsers that swallow the shortcuts. Example:
  `http://127.0.0.1:1420/?devpanel=1#learn` or `http://127.0.0.1:1420/?scenario=ai-ok&devpanel=1#learn`.
- Live controls: progress/drops fields, start/end lesson, network shim mode (`ok`, `error`, `slow`, `offline`,
  plus the slow delay), UI language, theme, text size (zoom), readable font, high contrast, reduce motion and sound.
- **Reset scenario** removes the current `sprigo.devdb:<slug>` key and reloads (the seed runs again).
  **Clear all** removes every `sprigo.devdb:*` key and leaves the plain `sprigo.devdb` alone.

## URL parameter

`?scenario=<slug>` selects an isolated browser-preview database and seeds it on first open. `?scenario=none` or
no parameter uses the plain `sprigo.devdb` untouched; an invalid slug warns and falls back to it. The panel's
Switch buttons set the parameter and reload. Scenario presets also install the in-browser fetch shim
([`src/dev/netShim.ts`](../src/dev/netShim.ts)): AI, TTS and STT calls are answered locally and cloud chat hosts
return a local 401, so no provider request leaves the browser. Only the `offline` mode blocks all requests; `ok`,
`error` and `slow` touch only the mocked provider endpoints and let other requests (update check, feedback and
survey checks) through. The browser preview still stores its database in `localStorage`: if it outgrows the
quota, saving fails with a warning in the console and the app keeps running with the in-memory database.

### Presets

| Group | Slugs |
|---|---|
| Progress | `progress-new`, `progress-streak`, `progress-level`, `progress-achievements`, `progress-roll` |
| Drops | `drops-empty`, `drops-off`, `drops-rich` |
| Game | `game-off` |
| Course | `course-none`, `course-picker`, `course-midlesson` |
| Boot | `boot-future`, `boot-corrupt`, `boot-locked`, `boot-unreachable` |
| AI | `ai-none`, `ai-ok`, `ai-error`, `ai-slow`, `ai-nokey` |
| TTS | `tts-nokey`, `tts-slow` |
| Network | `net-offline`, `net-online` |

[`e2e/dev-state.spec.ts`](../e2e/dev-state.spec.ts) drives these in Chromium; node tests for the shim, seeds and
scenario rules live next to their modules in `src/dev/`.
