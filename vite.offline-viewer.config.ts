import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { ownedEngineBuild } from "./scripts/owned-engine-build";

// Builds the offline viewer runtime as ONE classic script + one stylesheet. scripts/build-offline-viewer.mjs
// then inlines both into dist-offline-viewer/template.html (an exported HTML file is a single page).

const exportsOf = (file: string) =>
  [...readFileSync(file, "utf8").matchAll(/export\s+(?:const|let|function|class)\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1]);

/**
 * Engine modules that are reachable from the render layer but are not needed to *display* a scene.
 * They are replaced at build time; every replacement is listed here so the boundary stays reviewable.
 */
const replacements: Array<{ test: RegExp; code: (id: string) => string }> = [
  // Per-family font face tables (and their woff2 files). The exporter embeds only the subsetted
  // faces a project uses; families stay registered with their metrics through FontMetadata.
  { test: /\/canvas-engine\/src\/editor\/fonts\/[A-Za-z]+\/index\.ts$/,
    code: (id) => exportsOf(id).map((name) => `export const ${name} = [];`).join("\n") },
  // Editor icon set: only referenced as font-picker metadata.
  { test: /\/canvas-engine\/src\/editor\/components\/icons\.tsx$/,
    code: (id) => exportsOf(id).map((name) => `export const ${name} = null;`).join("\n") },
  // Font subsetting (harfbuzz wasm) is an export-time feature of the desktop app.
  { test: /\/canvas-engine\/src\/editor\/subset\/subset-main\.ts$/,
    code: () => `export const subsetWoff2GlyphsByCodepoints = () => Promise.reject(new Error("Font subsetting is unavailable in the offline viewer"));` },
  // Image resizing for uploads (dynamically imported by the editor's blob helpers).
  { test: /\/node_modules\/(pica|image-blob-reduce)\//,
    code: () => `export default () => { throw new Error("Image resizing is unavailable in the offline viewer"); };` },
];

const offlineViewerReplacements = (): Plugin => ({
  name: "offline-viewer-replacements",
  enforce: "pre",
  async resolveId(source, importer, options) {
    if (source.startsWith("\0offline-viewer:")) return source;
    const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
    if (!resolved) return null;
    return replacements.some((r) => r.test.test(resolved.id)) ? `\0offline-viewer:${resolved.id}` : null;
  },
  load(id) {
    if (!id.startsWith("\0offline-viewer:")) return null;
    const real = id.slice("\0offline-viewer:".length);
    return replacements.find((r) => r.test.test(real))!.code(real);
  },
});

export default defineConfig({
  root: fileURLToPath(new URL("./packages/offline-viewer", import.meta.url)),
  plugins: [offlineViewerReplacements(), ownedEngineBuild()],
  define: { "process.env.IS_PREACT": "false", "import.meta.env.DEV": "false" },
  logLevel: "warn",
  build: {
    outDir: fileURLToPath(new URL("./dist-offline-viewer/.build", import.meta.url)),
    emptyOutDir: true,
    target: "es2020",
    minify: "esbuild",
    sourcemap: true,
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    rollupOptions: {
      input: fileURLToPath(new URL("./packages/offline-viewer/src/runtime/main.ts", import.meta.url)),
      // A file:// page cannot load further chunks, so everything goes into one classic script.
      output: { format: "iife", entryFileNames: "viewer.js", assetFileNames: "[name][extname]", codeSplitting: false } as any,
    },
  },
});
