const path = require("node:path");
const fs = require("node:fs/promises");
const { dialog } = require("electron");

// Mirrors OFFLINE_TEMPLATE_PLACEHOLDERS / OFFLINE_BITMAP_FILE_NAME in packages/offline-viewer/src/format.ts
// (offline-html-service.test.ts keeps both in sync).
const PLACEHOLDERS = Object.freeze({
  title: "__EASYDRAW_TITLE__",
  lang: "__EASYDRAW_LANG__",
  assetDirectory: "__EASYDRAW_ASSET_DIR__",
  data: "__EASYDRAW_DATA__",
});
const BITMAP_FILE_NAME = /^[a-f0-9]{64}\.(png|jpe?g|gif|webp|avif|bmp)$/;
const LOCALES = new Set(["zh-CN", "en"]);
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
/** Encoded scene data (bitmaps are copied as files and do not count). */
const MAX_DATA_LENGTH = 200 * 1024 * 1024;
const MAX_BITMAPS = 5000;

const TEMPLATE_PATH = path.join(__dirname, "..", "dist-offline-viewer", "template.html");

const escapeHtml = (value) => value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

/** Fill the template; every value is validated or escaped for the exact place it lands in. */
const renderOfflineHtml = ({ template, title, locale, assetDirectory, data }) => {
  if (!LOCALES.has(locale)) throw new Error("Unsupported export locale");
  if (typeof data !== "string" || !BASE64.test(data)) throw new Error("Invalid export data");
  for (const key of Object.keys(PLACEHOLDERS)) {
    if (template.split(PLACEHOLDERS[key]).length !== 2) throw new Error(`Offline viewer template is missing ${key}`);
  }
  const values = {
    [PLACEHOLDERS.title]: escapeHtml(title),
    [PLACEHOLDERS.lang]: locale,
    [PLACEHOLDERS.assetDirectory]: escapeHtml(encodeURIComponent(assetDirectory)),
    [PLACEHOLDERS.data]: data,
  };
  // Function replacer: "$&"-style patterns in user text must stay literal.
  return template.replace(/__EASYDRAW_(?:TITLE|LANG|ASSET_DIR|DATA)__/g, (token) => values[token]);
};

/** File-system safe base name for the suggested file. */
const safeBaseName = (name) => (String(name ?? "").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 120) || "EasyDraw");

const validateRequest = (request) => {
  const { title, locale, data, projectPath, bitmaps } = request ?? {};
  if (typeof title !== "string" || title.length > 500) throw new Error("Invalid export title");
  if (!LOCALES.has(locale)) throw new Error("Unsupported export locale");
  if (typeof data !== "string" || data.length > MAX_DATA_LENGTH || !BASE64.test(data)) throw new Error("Invalid export data");
  if (!Array.isArray(bitmaps) || bitmaps.length > MAX_BITMAPS) throw new Error("Invalid export bitmaps");
  for (const bitmap of bitmaps) {
    if (typeof bitmap?.relativePath !== "string" || typeof bitmap?.fileName !== "string" || !BITMAP_FILE_NAME.test(bitmap.fileName)) {
      throw new Error("Invalid export bitmap");
    }
  }
  if (bitmaps.length && typeof projectPath !== "string") throw new Error("Invalid project path");
};

const writeAtomically = async (target, content) => {
  const temporary = `${target}.${process.pid}.tmp`;
  await fs.writeFile(temporary, content);
  await fs.rename(temporary, target);
};

exports.PLACEHOLDERS = PLACEHOLDERS;
exports.BITMAP_FILE_NAME = BITMAP_FILE_NAME;
exports.renderOfflineHtml = renderOfflineHtml;

exports.registerOfflineHtmlHandlers = (ipcMain, {
  localeText, windowForEvent, resolveAssetPath, smokeUserData, templatePath = TEMPLATE_PATH, saveDialog = dialog,
}) => {
  ipcMain.handle("easydraw:export:save-html", async (event, request) => {
    validateRequest(request);
    let template;
    try {
      template = await fs.readFile(templatePath, "utf8");
    } catch {
      throw new Error(localeText("离线预览模板缺失，请重新安装或构建应用", "The offline viewer template is missing. Reinstall or rebuild the app."));
    }

    const baseName = safeBaseName(request.suggestedName);
    let filePath;
    if (smokeUserData) {
      const directory = path.join(smokeUserData, "offline-html");
      await fs.mkdir(directory, { recursive: true });
      filePath = path.join(directory, `${baseName}.html`);
    } else {
      const result = await saveDialog.showSaveDialog(windowForEvent(event), {
        title: localeText("导出为 HTML", "Export as HTML"),
        defaultPath: `${baseName}.html`,
        buttonLabel: localeText("导出", "Export"),
        filters: [{ name: localeText("网页", "Web page"), extensions: ["html"] }],
      });
      if (result.canceled || !result.filePath) return null;
      filePath = /\.html?$/i.test(result.filePath) ? result.filePath : `${result.filePath}.html`;
    }

    // Bitmaps are kept as files next to the page ("<name>_files/"), never inlined.
    const assetDirectory = `${path.basename(filePath).replace(/\.html?$/i, "")}_files`;
    const assetPath = path.join(path.dirname(filePath), assetDirectory);
    let copied = 0;
    const missing = [];
    if (request.bitmaps.length) {
      await fs.mkdir(assetPath, { recursive: true });
      const unique = new Map(request.bitmaps.map((bitmap) => [bitmap.fileName, bitmap.relativePath]));
      for (const [fileName, relativePath] of unique) {
        try {
          await fs.copyFile(resolveAssetPath(request.projectPath, relativePath), path.join(assetPath, fileName));
          copied++;
        } catch {
          // The viewer reports missing images; one unreadable asset must not abort the export.
          missing.push(fileName);
        }
      }
    }

    const html = renderOfflineHtml({ template, title: request.title, locale: request.locale, assetDirectory, data: request.data });
    await writeAtomically(filePath, html);
    return {
      filePath,
      bytes: Buffer.byteLength(html),
      assetDirectory: request.bitmaps.length ? assetPath : null,
      bitmapCount: copied,
      missingBitmaps: missing.length,
    };
  });
};
