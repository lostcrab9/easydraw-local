const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");

const MAX_RECENT_PROJECTS = 12;
const MAX_THUMBNAIL_BYTES = 1024 * 1024;
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);

/** macOS and Windows default to case-insensitive file systems. */
const keyOf = (projectPath) => {
  const resolved = path.resolve(projectPath);
  return process.platform === "darwin" || process.platform === "win32" ? resolved.toLowerCase() : resolved;
};

const displayDirectory = (projectPath) => {
  const directory = path.dirname(projectPath);
  const home = os.homedir();
  if (home && (directory === home || directory.startsWith(`${home}${path.sep}`))) return `~${directory.slice(home.length)}`;
  return directory;
};

/**
 * Device-local list of recently opened projects. Paths stay in userData and are never
 * written to project files, logs, or share payloads.
 */
exports.createRecentProjects = ({ directory, addRecentDocument = () => {}, clearRecentDocuments = () => {} }) => {
  const storePath = path.join(directory, "recent-projects.json");
  const thumbnailDirectory = path.join(directory, "recent-thumbnails");
  const thumbnailPath = (projectPath) =>
    path.join(thumbnailDirectory, `${crypto.createHash("sha256").update(keyOf(projectPath)).digest("hex").slice(0, 32)}.jpg`);
  let items = null;
  let writes = Promise.resolve();

  const load = async () => {
    if (items) return items;
    try {
      const parsed = JSON.parse(await fs.readFile(storePath, "utf8"));
      items = (Array.isArray(parsed?.items) ? parsed.items : [])
        .filter((item) => typeof item?.path === "string" && path.isAbsolute(item.path) && /\.edw$/i.test(item.path))
        .map((item) => ({ path: item.path, openedAt: typeof item.openedAt === "string" ? item.openedAt : new Date(0).toISOString() }))
        .slice(0, MAX_RECENT_PROJECTS);
    } catch {
      // Missing or damaged list starts empty; it only affects convenience.
      items = [];
    }
    return items;
  };

  const persist = () => {
    const snapshot = JSON.stringify({ version: 1, items }, null, 2);
    writes = writes.catch(() => {}).then(async () => {
      await fs.mkdir(directory, { recursive: true });
      const temporary = `${storePath}.${process.pid}.tmp`;
      await fs.writeFile(temporary, snapshot);
      await fs.rename(temporary, storePath);
    });
    return writes;
  };

  const removeThumbnail = (projectPath) => fs.rm(thumbnailPath(projectPath), { force: true }).catch(() => {});

  const record = async (projectPath) => {
    const resolved = path.resolve(projectPath);
    const key = keyOf(resolved);
    const list = await load();
    items = [{ path: resolved, openedAt: new Date().toISOString() }, ...list.filter((item) => keyOf(item.path) !== key)];
    const dropped = items.slice(MAX_RECENT_PROJECTS);
    items = items.slice(0, MAX_RECENT_PROJECTS);
    await Promise.all(dropped.map((item) => removeThumbnail(item.path)));
    try { addRecentDocument(resolved); } catch { /* OS integration is optional */ }
    await persist();
  };

  const list = async () => Promise.all((await load()).map(async (item) => {
    let exists = false;
    try { exists = (await fs.stat(item.path)).isFile(); } catch { /* moved or deleted */ }
    let thumbnail = null;
    if (exists) {
      try { thumbnail = `data:image/jpeg;base64,${(await fs.readFile(thumbnailPath(item.path))).toString("base64")}`; }
      catch { /* no thumbnail yet */ }
    }
    return {
      path: item.path,
      name: path.basename(item.path).replace(/\.edw$/i, ""),
      directory: displayDirectory(item.path),
      openedAt: item.openedAt,
      exists,
      thumbnail,
    };
  }));

  const remove = async (projectPath) => {
    if (typeof projectPath !== "string") return;
    const key = keyOf(projectPath);
    const list = await load();
    const removed = list.filter((item) => keyOf(item.path) === key);
    if (!removed.length) return;
    items = list.filter((item) => keyOf(item.path) !== key);
    await Promise.all(removed.map((item) => removeThumbnail(item.path)));
    await persist();
  };

  const clear = async () => {
    await load();
    items = [];
    await fs.rm(thumbnailDirectory, { recursive: true, force: true }).catch(() => {});
    try { clearRecentDocuments(); } catch { /* OS integration is optional */ }
    await persist();
  };

  /** Only projects already in the list accept a thumbnail, so the renderer cannot pick arbitrary targets. */
  const setThumbnail = async (projectPath, data) => {
    if (typeof projectPath !== "string") return false;
    const key = keyOf(projectPath);
    if (!(await load()).some((item) => keyOf(item.path) === key)) return false;
    if (data === null) { await removeThumbnail(projectPath); return true; }
    if (typeof data !== "string" || data.length > Math.ceil(MAX_THUMBNAIL_BYTES / 3) * 4) return false;
    const bytes = Buffer.from(data, "base64");
    if (bytes.length === 0 || bytes.length > MAX_THUMBNAIL_BYTES || !bytes.subarray(0, 3).equals(JPEG_SIGNATURE)) return false;
    await fs.mkdir(thumbnailDirectory, { recursive: true });
    const target = thumbnailPath(projectPath);
    const temporary = `${target}.${process.pid}.tmp`;
    await fs.writeFile(temporary, bytes);
    await fs.rename(temporary, target);
    return true;
  };

  const register = (ipcMain) => {
    ipcMain.handle("easydraw:recent:list", () => list());
    ipcMain.handle("easydraw:recent:remove", (_event, projectPath) => remove(projectPath));
    ipcMain.handle("easydraw:recent:clear", () => clear());
    ipcMain.handle("easydraw:recent:thumbnail", (_event, payload) =>
      setThumbnail(payload?.projectPath, payload?.data ?? null));
  };

  return { record, list, remove, clear, setThumbnail, register, flush: () => writes };
};
