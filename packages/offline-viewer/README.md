# @easydraw/offline-viewer

Standalone read-only viewer embedded in "Export as HTML" files, plus the payload format shared with the desktop exporter. Design and constraints: [ADR-009](../../docs/architecture/ADR-009-offline-html-export.md).

- `src/format.ts` — payload types, version, template placeholders and `encodeOfflinePayload` / `decodeOfflinePayload`. Imported by the desktop exporter (`src/features/offline-export`) and by the runtime.
- `src/runtime/` — the viewer itself (no React). Uses only the engine render layer; see the boundary test in `tests/architecture/boundaries.test.ts`.

Build the template (also part of `npm run build:desktop`):

```sh
npm run build:offline-viewer   # -> dist-offline-viewer/template.html
npm run offline-html:smoke     # isolated desktop export + file:// checks
```

`vite.offline-viewer.config.ts` lists every engine module replaced at build time; `scripts/build-offline-viewer.mjs` inlines the script and stylesheet, writes the CSP hashes and enforces the 300 KB runtime budget.
