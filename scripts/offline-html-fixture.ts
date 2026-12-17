// Synthetic two-canvas project for the offline HTML smoke test (no user data).
// Usage: npx tsx scripts/offline-html-fixture.ts <output.edw>
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";
import AdmZip from "adm-zip";
import { createNativeElement, NativeProjectDocumentSchema, serializeProjectDocument } from "@easydraw/document-model";

const output = process.argv[2];
if (!output) throw new Error("usage: offline-html-fixture.ts <output.edw>");

// 64x40 PNG with a two-colour pattern, generated without image libraries.
const png = (() => {
  const width = 64, height = 40;
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf: Buffer) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * (width * 3 + 1) + 1 + x * 3, on = ((x >> 3) + (y >> 3)) % 2 === 0;
    rows[i] = on ? 0xe4 : 0x3b; rows[i + 1] = on ? 0x57 : 0x82; rows[i + 2] = on ? 0x2e : 0xf6;
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
})();
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 2l3 7h7l-5.5 4 2 7-6.5-4.5L5.5 20l2-7L2 9h7z" fill="#e4572e"/></svg>');
const sha = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

const projectId = "project_offline_smoke";
const first = "canvas_offline_a", second = "canvas_offline_b";
const link = (canvas: string, element: string) => `easydraw://object?${new URLSearchParams({ project: projectId, canvas, element, type: "element" })}`;
const text = (id: string, x: number, y: number, value: string, fontFamily: number, frameId: string) =>
  createNativeElement({ id, type: "text", x, y, width: 320, height: 30, text: value, originalText: value, fontFamily, fontSize: 22, frameId });

const document = NativeProjectDocumentSchema.parse({
  schemaVersion: 4, projectId, name: "离线导出冒烟", revision: 1, updatedAt: "2026-11-18T00:00:00.000Z",
  activeCanvasId: first,
  tree: [
    { id: first, type: "canvas", name: "流程 Flow", parentId: null, order: 0 },
    { id: second, type: "canvas", name: "详情", parentId: null, order: 1 },
  ],
  assets: [
    { id: "photo", kind: "image", fileName: "photo.png", relativePath: "assets/photo.png", mimeType: "image/png", width: 64, height: 40, size: png.length, sha256: sha(png), createdAt: "2026-11-18T00:00:00.000Z" },
    { id: "star", kind: "svg", fileName: "star.svg", relativePath: "assets/star.svg", mimeType: "image/svg+xml", width: 24, height: 24, size: svg.length, sha256: sha(svg), createdAt: "2026-11-18T00:00:00.000Z" },
  ],
  canvases: {
    [first]: { id: first, focusedPageElementId: null, scene: { elements: [
      createNativeElement({ id: "page-home", type: "frame", x: 0, y: 0, width: 420, height: 360, name: "Home · 首页" }),
      text("hand-cjk", 24, 24, "手写体中文 “引号” Hello", 5, "page-home"),
      text("nunito-mixed", 24, 70, "Nunito 正文 123", 6, "page-home"),
      createNativeElement({ id: "photo-1", type: "image", x: 24, y: 120, width: 160, height: 100, fileId: "photo", status: "saved", frameId: "page-home" }),
      createNativeElement({ id: "star-1", type: "image", x: 220, y: 120, width: 80, height: 80, fileId: "star", status: "saved", frameId: "page-home" }),
      createNativeElement({ id: "go-detail", type: "rectangle", x: 24, y: 260, width: 180, height: 60, backgroundColor: "#ffe8cc", fillStyle: "solid", frameId: "page-home", link: link(second, "page-detail") }),
    ] } },
    [second]: { id: second, focusedPageElementId: null, scene: { elements: [
      createNativeElement({ id: "page-detail", type: "frame", x: 2000, y: 1500, width: 360, height: 240, name: "Detail" }),
      createNativeElement({ id: "detail-box", type: "ellipse", x: 2040, y: 1540, width: 200, height: 120, frameId: "page-detail" }),
    ] } },
  },
});

const zip = new AdmZip();
zip.addFile("project.json", Buffer.from(JSON.stringify(serializeProjectDocument(document))));
zip.addFile("assets/photo.png", png);
zip.addFile("assets/star.svg", svg);
writeFileSync(output, zip.toBuffer());
console.log(JSON.stringify({ output, projectId, canvases: [first, second], linkSource: "go-detail", linkTarget: "page-detail", photoSha: sha(png) }));
