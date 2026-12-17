// Runs the isolated desktop "Export as HTML" smoke against the built app (npm run build:desktop first).
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const electron = require("electron");

const root = path.resolve(__dirname, "..");
for (const required of ["dist/index.html", "dist-offline-viewer/template.html"]) {
  if (!fs.existsSync(path.join(root, required))) throw new Error(`Missing ${required}; run npm run build:desktop first`);
}
const work = fs.mkdtempSync(path.join(os.tmpdir(), "easydraw-offline-html-"));
const fixture = path.join(work, "offline-fixture.edw");
const meta = execFileSync(process.execPath, [path.join(root, "node_modules/tsx/dist/cli.mjs"), path.join(__dirname, "offline-html-fixture.ts"), fixture], { cwd: root, encoding: "utf8" }).trim().split("\n").pop();
const output = process.env.EASYDRAW_OFFLINE_HTML_SMOKE_OUTPUT || path.join(work, "screenshots");

const child = spawn(electron, ["."], { cwd: root, stdio: "inherit", env: { ...process.env,
  ELECTRON_RUN_AS_NODE: "",
  EASYDRAW_LIVE_SMOKE: "1",
  EASYDRAW_OFFLINE_HTML_SMOKE: "1",
  EASYDRAW_OFFLINE_HTML_FIXTURE: fixture,
  EASYDRAW_OFFLINE_HTML_FIXTURE_META: meta,
  EASYDRAW_OFFLINE_HTML_SMOKE_OUTPUT: output,
  EASYDRAW_DEVELOPMENT_URL: pathToFileURL(path.join(root, "dist/index.html")).href,
} });
const timer = setTimeout(() => { child.kill("SIGKILL"); process.exitCode = 1; }, 120_000);
child.on("error", () => { clearTimeout(timer); process.exitCode = 1; });
child.on("exit", (code, signal) => {
  clearTimeout(timer);
  process.exitCode = signal ? 1 : (code ?? 1);
  console.log(`Offline HTML smoke ${process.exitCode === 0 ? "passed" : "failed"}; screenshots: ${output}`);
  if (process.exitCode === 0) fs.rmSync(fixture, { force: true });
});
