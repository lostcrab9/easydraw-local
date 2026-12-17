// Builds dist-offline-viewer/template.html: the self-contained viewer page used by "Export as HTML".
// The desktop main process fills the placeholders (title, lang, asset folder, encoded payload).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "vite";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outDir = join(root, "dist-offline-viewer");
const buildDir = join(outDir, ".build");
/** Fail the build when the runtime grows past this (the template ships inside every export). */
const BUDGET_BYTES = 300 * 1024;

await build({ configFile: join(root, "vite.offline-viewer.config.ts"), logLevel: "warn" });

const files = readdirSync(buildDir, { recursive: true }).map(String);
const unexpected = files.filter((f) => !/^(viewer\.js(\.map)?|style\.css|licenses|licenses\/canvas-engine-notices\.txt)$/.test(f.replaceAll("\\", "/")));
if (unexpected.length) throw new Error(`Offline viewer emitted assets that cannot be inlined: ${unexpected.join(", ")}`);

// A literal "</script" or "<!--" inside the inlined script would end or confuse the script element.
const js = readFileSync(join(buildDir, "viewer.js"), "utf8").replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
const css = readFileSync(join(buildDir, "style.css"), "utf8");
const body = readFileSync(join(root, "packages/offline-viewer/src/runtime/body.html"), "utf8");
const notices = readFileSync(join(buildDir, "licenses/canvas-engine-notices.txt"), "utf8").replace(/--/g, "- -");
const runtimeBytes = Buffer.byteLength(js) + Buffer.byteLength(css);
if (runtimeBytes > BUDGET_BYTES) {
  throw new Error(`Offline viewer runtime is ${runtimeBytes} bytes, over the ${BUDGET_BYTES} byte budget`);
}

const sha256 = (text) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
// The page only runs its own inline script; images come from data:/blob: or the asset folder next
// to the file ('self' / file:), fonts are embedded, and nothing may be fetched from the network.
const csp = [
  "default-src 'none'",
  `script-src ${sha256(js)}`,
  `style-src ${sha256(css)} 'unsafe-inline'`,
  "img-src data: blob: 'self' file:",
  "font-src data:",
  "connect-src data:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const template = `<!doctype html>
<html lang="__EASYDRAW_LANG__">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex">
<meta name="generator" content="EasyDraw">
<meta name="easydraw-asset-dir" content="__EASYDRAW_ASSET_DIR__">
<title>__EASYDRAW_TITLE__</title>
<style>${css}</style>
</head>
<body>
${body}
<script id="easydraw-data" type="application/octet-stream">__EASYDRAW_DATA__</script>
<script>${js}</script>
</body>
</html>
<!--
${notices}
-->
`;

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "template.html"), template);
if (existsSync(buildDir)) rmSync(buildDir, { recursive: true, force: true });
console.log(`offline viewer template: ${Buffer.byteLength(template)} bytes (runtime ${runtimeBytes}, gzip ${gzipSync(template, { level: 9 }).length})`);
