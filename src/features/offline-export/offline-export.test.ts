import { describe, expect, it, vi } from "vitest";
import { createNativeElement } from "@easydraw/document-model";
import { decodeOfflinePayload, encodeOfflinePayload } from "@easydraw/offline-viewer";
import { createInitialDocument } from "../../core/protocol";
import { buildOfflineExport, type OfflineExportIo } from "./offline-export";

const sha = (char: string) => char.repeat(64);
const projectWithTwoCanvases = () => {
  const document = createInitialDocument("离线导出");
  const first = document.activeCanvasId!;
  const asset = (id: string, mimeType: string, hash: string, fileName: string) => ({
    id, kind: mimeType === "image/svg+xml" ? "svg" as const : "image" as const, fileName, relativePath: `assets/${fileName}`,
    mimeType, width: 10, height: 10, size: 10, sha256: hash, createdAt: "2026-11-01T00:00:00.000Z",
  });
  document.assets.push(
    asset("icon", "image/svg+xml", sha("a"), "icon.svg"),
    asset("photo", "image/jpeg", sha("b"), "photo.jpeg"),
    asset("unused", "image/png", sha("c"), "unused.png"),
    asset("tiff", "image/tiff", sha("d"), "scan.tiff"),
  );
  document.scene.elements.push(
    createNativeElement({ id: "icon-element", type: "image", x: 10, y: 10, width: 20, height: 20, fileId: "icon", status: "saved" }),
    createNativeElement({ id: "removed", type: "rectangle", x: 0, y: 0, width: 5, height: 5, isDeleted: true }),
  );
  document.tree.push({ id: "canvas-b", type: "canvas", name: "第二个画布", parentId: null, order: 1 });
  document.canvases["canvas-b"] = { id: "canvas-b", focusedPageElementId: null, scene: { elements: [
    createNativeElement({ id: "page-b", type: "frame", x: 0, y: 0, width: 300, height: 200, name: "Page · B" }),
    createNativeElement({ id: "photo-element", type: "image", x: 0, y: 0, width: 50, height: 50, fileId: "photo", frameId: "page-b" }),
    createNativeElement({ id: "scan-element", type: "image", x: 60, y: 0, width: 50, height: 50, fileId: "tiff", frameId: "page-b",
      link: `easydraw://object?project=${document.projectId}&canvas=${first}&element=icon-element&type=element` }),
  ] } };
  return { document, first };
};
const io = (): OfflineExportIo & { [K in keyof OfflineExportIo]: ReturnType<typeof vi.fn> } => ({
  readSvg: vi.fn(async () => "<svg xmlns=\"http://www.w3.org/2000/svg\"/>"),
  canvasFonts: vi.fn(async () => [{ family: "Nunito", src: "data:font/woff2;base64,AA==", unicodeRange: "U+0-FF", weight: "500", style: "normal" }]),
  uiFonts: vi.fn(async () => [{ family: "Assistant", src: "data:font/woff2;base64,AQ==", unicodeRange: "U+0-10FFFF", weight: "400", style: "normal" }]),
}) as never;

describe("offline HTML export payload", () => {
  it("includes every canvas in project order with live elements only", async () => {
    const { document, first } = projectWithTwoCanvases();
    const { payload } = await buildOfflineExport(document, "zh-CN", io());
    expect(payload.canvases.map((c) => c.name)).toEqual([document.tree[0].name, "第二个画布"]);
    expect(payload.canvases[0].id).toBe(first);
    expect(payload.canvases.flatMap((c) => c.elements.map((e) => (e as { id: string }).id))).not.toContain("removed");
    expect(payload).toMatchObject({ name: "离线导出", projectId: document.projectId, activeCanvasId: first, locale: "zh-CN" });
  });

  it("inlines SVG, references bitmaps by content hash and drops unused or unsupported assets", async () => {
    const { document } = projectWithTwoCanvases();
    const exportIo = io();
    const { payload, bitmaps } = await buildOfflineExport(document, "en", exportIo);
    expect(exportIo.readSvg).toHaveBeenCalledWith("assets/icon.svg");
    expect(payload.assets.icon).toMatchObject({ kind: "svg", svg: "<svg xmlns=\"http://www.w3.org/2000/svg\"/>" });
    expect(payload.assets.photo).toEqual({ kind: "file", mimeType: "image/jpeg", fileName: `${sha("b")}.jpg`, created: Date.parse("2026-11-01T00:00:00.000Z") });
    expect(bitmaps).toEqual([{ relativePath: "assets/photo.jpeg", fileName: `${sha("b")}.jpg` }]);
    expect(Object.keys(payload.assets).sort()).toEqual(["icon", "photo"]);
  });

  it("keeps object links and embeds canvas fonts plus the page-name UI font", async () => {
    const { document } = projectWithTwoCanvases();
    const exportIo = io();
    const { payload } = await buildOfflineExport(document, "zh-CN", exportIo);
    const scan = payload.canvases[1].elements.find((e) => (e as { id: string }).id === "scan-element") as { link: string };
    expect(scan.link).toMatch(/^easydraw:\/\/object\?/);
    expect(exportIo.canvasFonts.mock.calls[0][0].length).toBe(payload.canvases.flatMap((c) => c.elements).length);
    expect(exportIo.uiFonts.mock.calls[0][0]).toContain("Page · B");
    expect(payload.fonts.map((f) => f.family)).toEqual(["Nunito", "Assistant"]);
  });

  it("round-trips through the embedded encoding", async () => {
    const { document } = projectWithTwoCanvases();
    const { payload } = await buildOfflineExport(document, "zh-CN", io());
    expect(await decodeOfflinePayload(await encodeOfflinePayload(payload))).toEqual(payload);
  });
});
