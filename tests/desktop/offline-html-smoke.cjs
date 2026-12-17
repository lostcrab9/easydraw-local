// Isolated desktop smoke: open a synthetic project, use main menu > Export as HTML, then open the result
// from file:// in a separate window and check rendering inputs, fonts, links, bitmaps and CSP.
const { BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (probe, label, timeout = 30_000) => {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await delay(100);
  }
};

exports.run = async (window, userData) => {
  const fixture = process.env.EASYDRAW_OFFLINE_HTML_FIXTURE;
  const meta = JSON.parse(process.env.EASYDRAW_OFFLINE_HTML_FIXTURE_META ?? "{}");
  const outputDirectory = process.env.EASYDRAW_OFFLINE_HTML_SMOKE_OUTPUT;
  if (!fixture || !outputDirectory) throw new Error("Missing offline HTML smoke fixture or output directory");
  const run = (source) => window.webContents.executeJavaScript(source);
  const toast = () => run(`document.querySelector(".Toast")?.textContent ?? ""`);
  const click = async (selector) => {
    await until(() => run(`!!document.querySelector(${JSON.stringify(selector)})`), selector);
    await run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  };

  window.webContents.send("easydraw:project:open-file", fixture);
  await until(async () => (await toast()).includes("已打开项目"), "fixture project to open");

  // Export image: turning "Background" off must give a transparent PNG, not the canvas colour.
  await click('[data-testid="main-menu-trigger"]');
  await click('[data-testid="image-export-button"]');
  const backgroundSwitch = `document.querySelector('input[name="exportBackgroundSwitch"]')`;
  // Corner pixel sits in the export padding, so it shows only the background.
  const previewCornerAlpha = (expectBackground) => until(() => run(`(() => {
    const canvas = document.querySelector(".ImageExportModal__preview__canvas canvas");
    if (!canvas || !canvas.width || ${backgroundSwitch}.checked !== ${expectBackground}) return null;
    return String(canvas.getContext("2d").getImageData(1, 1, 1, 1).data[3]);
  })()`), `export preview with background ${expectBackground ? "on" : "off"}`);
  await until(() => run(`!!${backgroundSwitch}`), "background switch");
  assert.equal(await run(`document.querySelectorAll(".ImageExportModal__settings__setting").length`), 3,
    "only Background, Include canvas data and Scale remain (no dark mode)");
  if (!(await run(`${backgroundSwitch}.checked`))) await run(`${backgroundSwitch}.click()`);
  assert.equal(await previewCornerAlpha(true), "255", "background on paints the canvas colour");
  await run(`${backgroundSwitch}.click()`);
  await delay(300); // the preview re-renders asynchronously after the switch flips
  assert.equal(await previewCornerAlpha(false), "0", "background off leaves the PNG transparent");
  await run(`${backgroundSwitch}.click()`); // restore the default for later exports
  await click(".Modal__background"); // click outside the dialog, as a user would
  await until(() => run(`!document.querySelector(".ImageExportModal")`), "image export dialog to close");

  // Go through the canvas main menu users actually see; the entry sits right after "Export image".
  await click('[data-testid="main-menu-trigger"]');
  const placement = await until(() => run(`(() => {
    const item = document.querySelector('[data-testid="main-menu-export-html"]');
    if (!item || !item.getClientRects().length) return "";
    return item.previousElementSibling?.getAttribute("data-testid") ?? "none";
  })()`), "Export as HTML in the canvas main menu");
  assert.equal(placement, "image-export-button", "Export as HTML follows Export image");
  await run(`document.querySelector('[data-testid="main-menu-export-html"]').click()`);
  const notice = await until(async () => { const text = await toast(); return /已导出 HTML|失败|错误|缺失/.test(text) && text; }, "export to finish", 60_000);
  assert.match(notice, /已导出 HTML：离线导出冒烟\.html/, notice);
  assert.match(notice, /离线导出冒烟_files/, "the notice points at the bitmap folder");

  const exported = path.join(userData, "offline-html", "离线导出冒烟.html");
  const bitmap = path.join(userData, "offline-html", "离线导出冒烟_files", `${meta.photoSha}.png`);
  await fs.access(bitmap);
  const html = await fs.readFile(exported, "utf8");
  assert(!html.includes("__EASYDRAW_"), "all template placeholders are filled");
  assert(!html.includes("/Users/") && !html.includes(fixture), "no local absolute paths in the page");

  const open = async (file) => {
    const viewer = new BrowserWindow({ width: 1280, height: 800, show: false, useContentSize: true,
      webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false, sandbox: true } });
    const logs = [];
    viewer.webContents.on("console-message", (event) => logs.push(event.message));
    await viewer.loadFile(file);
    const js = (source) => viewer.webContents.executeJavaScript(source);
    await until(() => js("document.body.dataset.ready"), "offline viewer to start");
    return { viewer, js, logs };
  };

  const page = await open(exported);
  try {
    assert.equal(await page.js("document.body.dataset.ready"), "true");
    assert.deepEqual(await page.js("window.__easydrawOfflineViewer.canvases().map((c) => c.id)"), meta.canvases);
    assert.deepEqual(await page.js("window.__easydrawOfflineViewer.missingImages()"), [], "bitmap loads from the _files folder over file://");
    const fonts = await page.js(`[...document.fonts].map((f) => f.family.replace(/"/g, "") + ":" + f.status)`);
    for (const family of ["Excalifont", "Xiaolai", "Nunito", "Assistant"]) {
      assert(fonts.some((f) => f === `${family}:loaded`), `${family} is embedded and loaded (${fonts.join(", ")})`);
    }
    assert(Buffer.byteLength(html) < 600 * 1024, `exported page stays small (${Buffer.byteLength(html)} bytes)`);
    const pageNames = await page.js(`[...document.querySelectorAll(".viewer-page-name")].map((n) => n.textContent)`);
    assert(pageNames.includes("Home · 首页"), "page names are rendered");
    await fs.mkdir(outputDirectory, { recursive: true });
    await fs.writeFile(path.join(outputDirectory, "offline-html-first-canvas.png"), (await page.viewer.webContents.capturePage()).toPNG());

    const target = (await page.js("window.__easydrawOfflineViewer.linkTargets()")).find((t) => t.id === meta.linkSource);
    assert(target, "the linked element is on the first canvas");
    for (const type of ["mouseMove", "mouseDown", "mouseUp"]) {
      page.viewer.webContents.sendInputEvent({ type, x: Math.round(target.x), y: Math.round(target.y), button: "left", clickCount: 1 });
    }
    await until(async () => (await page.js("window.__easydrawOfflineViewer.view().canvasId")) === meta.canvases[1], "object link to switch canvas", 5_000);
    await delay(200);
    await fs.writeFile(path.join(outputDirectory, "offline-html-after-link.png"), (await page.viewer.webContents.capturePage()).toPNG());
    assert(!page.logs.some((m) => /Content Security Policy|Refused to/.test(m)), page.logs.join("\n"));
  } finally {
    page.viewer.destroy();
  }

  // Only the HTML, without its folder: still renders and explains what is missing.
  const lonely = path.join(userData, "offline-html-lonely");
  await fs.mkdir(lonely, { recursive: true });
  await fs.copyFile(exported, path.join(lonely, "离线导出冒烟.html"));
  const alone = await open(path.join(lonely, "离线导出冒烟.html"));
  try {
    assert.equal(await alone.js("document.body.dataset.ready"), "true");
    const warning = await until(() => alone.js(`(() => { const w = document.querySelector("[data-warning]"); return !w.hidden && w.textContent; })()`), "missing image warning", 5_000);
    assert.match(warning, /离线导出冒烟_files/);
  } finally {
    alone.viewer.destroy();
  }
  console.log("Offline HTML smoke passed");
};
