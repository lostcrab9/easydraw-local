import {
  getElementAssetId,
  normalizeSceneElements,
  projectCanvasIds,
  selectProjectCanvas,
  serializeProjectDocument,
  type EasyDrawElement,
} from "@easydraw/document-model";
import {
  OFFLINE_BITMAP_FILE_NAME,
  OFFLINE_HTML_FORMAT,
  OFFLINE_HTML_VERSION,
  encodeOfflinePayload,
  type OfflineAsset,
  type OfflineFontFace,
  type OfflineLocale,
  type OfflinePayload,
} from "@easydraw/offline-viewer";
import type { ProjectDocument } from "../../core/protocol";

const BITMAP_EXTENSIONS: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif", "image/bmp": "bmp",
};

export interface OfflineExportIo {
  /** UTF-8 text of an SVG asset in the project. */
  readSvg(relativePath: string): Promise<string>;
  /** Subsetted canvas fonts for these elements (engine Fonts.getEmbeddableFontFaces). */
  canvasFonts(elements: readonly EasyDrawElement[]): Promise<OfflineFontFace[]>;
  /** Subsetted UI font for DOM-rendered page names (engine Fonts.getEmbeddableUiFontFaces). */
  uiFonts(text: string): Promise<OfflineFontFace[]>;
}

export interface OfflineExportBundle {
  payload: OfflinePayload;
  /** Bitmap files to copy next to the HTML. */
  bitmaps: Array<{ relativePath: string; fileName: string }>;
}

/**
 * Builds the offline viewer payload for every canvas of the project. SVG assets are inlined;
 * bitmaps are referenced by content-addressed file names and copied by the main process.
 */
export async function buildOfflineExport(document: ProjectDocument, locale: OfflineLocale, io: OfflineExportIo): Promise<OfflineExportBundle> {
  const stored = serializeProjectDocument(document);
  const names = new Map(stored.tree.map((node) => [node.id, node.name]));
  const canvases = projectCanvasIds(stored).map((id) => ({
    id,
    name: names.get(id) ?? id,
    elements: normalizeSceneElements(selectProjectCanvas(stored, id).scene.elements).filter((element) => !element.isDeleted),
  }));
  const elements = canvases.flatMap((canvas) => canvas.elements);

  const referenced = new Set(elements.flatMap((element) => getElementAssetId(element) ?? []));
  const assets: Record<string, OfflineAsset> = {};
  const bitmaps: OfflineExportBundle["bitmaps"] = [];
  for (const asset of stored.assets ?? []) {
    if (!referenced.has(asset.id)) continue;
    const created = Date.parse(asset.createdAt) || 0;
    if (asset.mimeType === "image/svg+xml") {
      assets[asset.id] = { kind: "svg", mimeType: "image/svg+xml", svg: await io.readSvg(asset.relativePath), created };
      continue;
    }
    const extension = BITMAP_EXTENSIONS[asset.mimeType];
    const fileName = extension ? `${asset.sha256}.${extension}` : "";
    if (!OFFLINE_BITMAP_FILE_NAME.test(fileName)) continue; // unsupported type: the viewer shows a placeholder
    assets[asset.id] = { kind: "file", mimeType: asset.mimeType, fileName, created };
    bitmaps.push({ relativePath: asset.relativePath, fileName });
  }

  const pageNames = elements
    .filter((element) => element.type === "frame" || element.type === "magicframe")
    .map((element) => ("name" in element && element.name) || (element.type === "frame" ? "Frame" : "AI Frame"))
    .join("");
  const fonts = [
    ...await io.canvasFonts(elements),
    ...(pageNames ? await io.uiFonts(pageNames) : []),
  ];

  return {
    payload: {
      format: OFFLINE_HTML_FORMAT,
      version: OFFLINE_HTML_VERSION,
      locale,
      name: stored.name,
      projectId: stored.projectId,
      exportedAt: new Date().toISOString(),
      activeCanvasId: document.activeCanvasId,
      canvases,
      assets,
      fonts,
    },
    bitmaps,
  };
}

export async function exportOfflineHtml({ document, projectPath, locale, io }: {
  document: ProjectDocument;
  projectPath: string | null;
  locale: OfflineLocale;
  io: OfflineExportIo;
}) {
  const desktop = window.easydrawDesktop;
  if (!desktop) throw new Error("浏览器预览不支持导出 HTML");
  const { payload, bitmaps } = await buildOfflineExport(document, locale, io);
  return desktop.saveOfflineHtml({
    suggestedName: payload.name,
    title: payload.name,
    locale,
    data: await encodeOfflinePayload(payload),
    projectPath,
    bitmaps,
  });
}
