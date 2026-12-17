import { Fonts } from "@easydraw/canvas-engine/editor/fonts/index";
import type { OfflineFontFace } from "@easydraw/offline-viewer";
import type { OfflineExportIo } from "./offline-export";

const decodeUtf8Base64 = (value: string) => new TextDecoder().decode(Uint8Array.from(atob(value), (c) => c.charCodeAt(0)));

/**
 * A face whose unicode-range covers used characters but whose font has none of their glyphs
 * subsets to an empty font that browsers reject. It contributes nothing, so drop it here instead
 * of making the exported page report a font failure.
 */
const loadable = async (faces: OfflineFontFace[]) => (await Promise.all(faces.map(async (face) => {
  try {
    await new FontFace(face.family, `url(${face.src})`, { unicodeRange: face.unicodeRange, weight: face.weight, style: face.style }).load();
    return face;
  } catch {
    return null;
  }
}))).filter((face): face is OfflineFontFace => face !== null);

/** Desktop implementation: project files through the preload bridge, fonts through the engine. */
export const desktopOfflineExportIo = (projectPath: string | null): OfflineExportIo => ({
  async readSvg(relativePath) {
    const { data } = await window.easydrawDesktop!.readAsset({ projectPath, relativePath });
    return decodeUtf8Base64(data);
  },
  canvasFonts: async (elements) => loadable(await Fonts.getEmbeddableFontFaces(elements as never)),
  uiFonts: async (text) => loadable(await Fonts.getEmbeddableUiFontFaces(text)),
});
