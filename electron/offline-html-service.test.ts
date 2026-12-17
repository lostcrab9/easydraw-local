import { mkdtemp, readFile, rm, writeFile, mkdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OFFLINE_BITMAP_FILE_NAME, OFFLINE_TEMPLATE_PLACEHOLDERS } from "@easydraw/offline-viewer";
// @ts-expect-error CommonJS module without type declarations
import service from "./offline-html-service.cjs";

vi.mock("electron", () => ({ dialog: { showSaveDialog: vi.fn() } }));

const TEMPLATE = `<html lang="__EASYDRAW_LANG__"><head><meta name="easydraw-asset-dir" content="__EASYDRAW_ASSET_DIR__"><title>__EASYDRAW_TITLE__</title></head>
<body><script id="easydraw-data" type="application/octet-stream">__EASYDRAW_DATA__</script><script>run()</script></body></html>`;
const hash = "e".repeat(64);
const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true }))); });

const setup = async () => {
  const root = await mkdtemp(join(tmpdir(), "easydraw-offline-html-")); directories.push(root);
  const project = join(root, "project"); await mkdir(join(project, "assets"), { recursive: true });
  await writeFile(join(project, "assets", "photo.png"), "PNGDATA");
  const templatePath = join(root, "template.html"); await writeFile(templatePath, TEMPLATE);
  const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  const saveDialog = { showSaveDialog: vi.fn(async () => ({ canceled: false, filePath: join(root, "out", "演示 $& 原型.html") })) };
  await mkdir(join(root, "out"));
  service.registerOfflineHtmlHandlers({ handle: (name: string, fn: never) => handlers.set(name, fn) }, {
    localeText: (zh: string) => zh, windowForEvent: () => null, smokeUserData: null, templatePath, saveDialog,
    resolveAssetPath: (projectPath: string, relativePath: string) => {
      if (projectPath !== "/p.edw" || relativePath.includes("..")) throw new Error("unauthorized");
      return join(project, relativePath);
    },
  });
  return { root, save: handlers.get("easydraw:export:save-html")!, saveDialog };
};
const request = (overrides: Record<string, unknown> = {}) => ({
  suggestedName: "演示", title: "演示 </title><script>alert(1)</script> $&", locale: "zh-CN", data: "AAAA", projectPath: "/p.edw",
  bitmaps: [{ relativePath: "assets/photo.png", fileName: `${hash}.png` }], ...overrides,
});

describe("offline HTML main-process service", () => {
  it("shares placeholders and bitmap naming with the offline viewer format", () => {
    expect(service.PLACEHOLDERS).toEqual(OFFLINE_TEMPLATE_PLACEHOLDERS);
    expect(service.BITMAP_FILE_NAME.source).toBe(OFFLINE_BITMAP_FILE_NAME.source);
  });

  it("writes the page, escapes the title literally and copies bitmaps into <name>_files", async () => {
    const { root, save } = await setup();
    const result = await save({ sender: {} }, request()) as { filePath: string; assetDirectory: string; bitmapCount: number; missingBitmaps: number };
    expect(result.filePath).toBe(join(root, "out", "演示 $& 原型.html"));
    expect(result).toMatchObject({ bitmapCount: 1, missingBitmaps: 0, assetDirectory: join(root, "out", "演示 $& 原型_files") });
    const html = await readFile(result.filePath, "utf8");
    expect(html).toContain("<title>演示 &lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt; $&amp;</title>");
    expect(html).toContain(`content="${encodeURIComponent("演示 $& 原型_files").replace(/&/g, "&amp;")}"`);
    expect(html).toContain('lang="zh-CN"');
    expect(html).toContain(">AAAA</script>");
    expect(await readFile(join(result.assetDirectory, `${hash}.png`), "utf8")).toBe("PNGDATA");
  });

  it("counts unreadable bitmaps instead of failing and omits the folder when there are none", async () => {
    const { save } = await setup();
    const missing = await save({}, request({ bitmaps: [{ relativePath: "assets/gone.png", fileName: `${hash}.png` }] })) as { missingBitmaps: number };
    expect(missing.missingBitmaps).toBe(1);
    const none = await save({}, request({ bitmaps: [] })) as { filePath: string; assetDirectory: string | null };
    expect(none.assetDirectory).toBeNull();
    await expect(stat(none.filePath)).resolves.toBeTruthy();
  });

  it("rejects unsafe file names, locales and data before touching the disk", async () => {
    const { save } = await setup();
    await expect(save({}, request({ bitmaps: [{ relativePath: "assets/photo.png", fileName: "../../evil.png" }] }))).rejects.toThrow();
    await expect(save({}, request({ locale: "fr" }))).rejects.toThrow();
    await expect(save({}, request({ data: "</script><script>" }))).rejects.toThrow();
  });

  it("returns null when the save dialog is canceled", async () => {
    const { save, saveDialog } = await setup();
    saveDialog.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: "" });
    expect(await save({}, request())).toBeNull();
  });

  it("refuses templates whose placeholders are missing or duplicated", () => {
    expect(() => service.renderOfflineHtml({ template: TEMPLATE.replace("__EASYDRAW_DATA__", ""), title: "x", locale: "en", assetDirectory: "x_files", data: "AA" })).toThrow();
    expect(() => service.renderOfflineHtml({ template: `${TEMPLATE}__EASYDRAW_TITLE__`, title: "x", locale: "en", assetDirectory: "x_files", data: "AA" })).toThrow();
  });
});
