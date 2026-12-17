import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const require = createRequire(import.meta.url);
const { createRecentProjects } = require("./recent-projects.cjs");

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});
async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "easydraw-recent-test-")); directories.push(directory);
  const addRecentDocument = vi.fn();
  const recent = createRecentProjects({ directory, addRecentDocument });
  const project = async (name: string) => {
    const projectPath = join(directory, `${name}.edw`);
    await writeFile(projectPath, "zip");
    return projectPath;
  };
  return { directory, recent, project, addRecentDocument };
}
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString("base64");

describe("recent projects", () => {
  it("keeps the newest first without duplicates and tells the OS", async () => {
    const { recent, project, addRecentDocument } = await setup();
    const a = await project("甲"), b = await project("乙");
    await recent.record(a); await recent.record(b); await recent.record(a);
    const items = await recent.list();
    expect(items.map((item: { path: string }) => item.path)).toEqual([a, b]);
    expect(items[0]).toMatchObject({ name: "甲", exists: true, thumbnail: null });
    expect(addRecentDocument).toHaveBeenCalledTimes(3);
  });

  it("caps the list and survives a restart", async () => {
    const { directory, recent, project } = await setup();
    for (let index = 0; index < 15; index++) await recent.record(await project(`p${index}`));
    await recent.flush();
    const reloaded = createRecentProjects({ directory });
    const items = await reloaded.list();
    expect(items).toHaveLength(12);
    expect(items[0].name).toBe("p14");
  });

  it("marks moved files as missing and removes them on request", async () => {
    const { recent, project } = await setup();
    const a = await project("会删除");
    await recent.record(a);
    await rm(a);
    expect((await recent.list())[0]).toMatchObject({ exists: false });
    await recent.remove(a);
    expect(await recent.list()).toEqual([]);
  });

  it("treats a damaged list as empty", async () => {
    const { directory } = await setup();
    await writeFile(join(directory, "recent-projects.json"), "{not json");
    expect(await createRecentProjects({ directory }).list()).toEqual([]);
  });

  it("stores JPEG thumbnails only for listed projects", async () => {
    const { directory, recent, project } = await setup();
    const a = await project("缩略图");
    expect(await recent.setThumbnail(a, jpeg)).toBe(false);
    await recent.record(a);
    expect(await recent.setThumbnail(a, Buffer.from("<svg/>").toString("base64"))).toBe(false);
    expect(await recent.setThumbnail(a, jpeg)).toBe(true);
    expect((await recent.list())[0].thumbnail).toBe(`data:image/jpeg;base64,${jpeg}`);
    expect(await recent.setThumbnail(a, null)).toBe(true);
    expect((await recent.list())[0].thumbnail).toBeNull();
    await recent.setThumbnail(a, jpeg);
    await recent.clear();
    expect(await recent.list()).toEqual([]);
    expect(await readdir(directory)).not.toContain("recent-thumbnails");
    expect(JSON.parse(await readFile(join(directory, "recent-projects.json"), "utf8")).items).toEqual([]);
  });
});
