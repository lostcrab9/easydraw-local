// Offline HTML export format: the contract between the desktop exporter (writer) and the
// standalone viewer runtime embedded in the template (reader). Keep both sides on this module.

export const OFFLINE_HTML_FORMAT = "easydraw-offline-html";
export const OFFLINE_HTML_VERSION = 1;

/** Placeholders in dist-offline-viewer/template.html, replaced by the desktop main process. */
export const OFFLINE_TEMPLATE_PLACEHOLDERS = {
  /** Document <title>, HTML-escaped. */
  title: "__EASYDRAW_TITLE__",
  /** <html lang>, one of OfflineLocale. */
  lang: "__EASYDRAW_LANG__",
  /** Folder next to the HTML that holds bitmap assets, as a URI path segment (attribute-escaped). */
  assetDirectory: "__EASYDRAW_ASSET_DIR__",
  /** encodeOfflinePayload() output: base64 of deflate-raw(JSON). */
  data: "__EASYDRAW_DATA__",
} as const;

export type OfflineLocale = "zh-CN" | "en";

export interface OfflineCanvas {
  id: string;
  name: string;
  /** Non-deleted scene elements of the canvas, already normalized by the document model. */
  elements: unknown[];
}

/** SVG assets are inlined; bitmaps stay as files in the asset directory (never inlined). */
export type OfflineAsset =
  | { kind: "svg"; mimeType: "image/svg+xml"; svg: string; created: number }
  | { kind: "file"; mimeType: string; fileName: string; created: number };

export interface OfflineFontFace {
  family: string;
  /** data:font/woff2;base64,... (subsetted) */
  src: string;
  unicodeRange: string;
  weight: string;
  style: string;
}

export interface OfflinePayload {
  format: typeof OFFLINE_HTML_FORMAT;
  version: typeof OFFLINE_HTML_VERSION;
  locale: OfflineLocale;
  name: string;
  projectId: string;
  exportedAt: string;
  activeCanvasId: string | null;
  canvases: OfflineCanvas[];
  assets: Record<string, OfflineAsset>;
  fonts: OfflineFontFace[];
}

/** Bitmap file names are content addressed: sha256 + lowercase image extension. */
export const OFFLINE_BITMAP_FILE_NAME = /^[a-f0-9]{64}\.(png|jpe?g|gif|webp|avif|bmp)$/;

const toBase64 = (bytes: Uint8Array) => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};

const pipe = async (bytes: Uint8Array, transform: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(transform)).arrayBuffer());

export async function encodeOfflinePayload(payload: OfflinePayload): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify(payload));
  return toBase64(await pipe(json, new CompressionStream("deflate-raw")));
}

export async function decodeOfflinePayload(encoded: string): Promise<OfflinePayload> {
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(encoded.trim()), (c) => c.charCodeAt(0));
  } catch {
    throw new OfflinePayloadError("DATA_CORRUPT");
  }
  let payload: OfflinePayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(await pipe(bytes, new DecompressionStream("deflate-raw"))));
  } catch {
    throw new OfflinePayloadError("DATA_CORRUPT");
  }
  if (payload?.format !== OFFLINE_HTML_FORMAT) throw new OfflinePayloadError("DATA_CORRUPT");
  if (payload.version !== OFFLINE_HTML_VERSION) throw new OfflinePayloadError("UNSUPPORTED_VERSION");
  if (!Array.isArray(payload.canvases) || !payload.assets || !Array.isArray(payload.fonts)) {
    throw new OfflinePayloadError("DATA_CORRUPT");
  }
  return payload;
}

export class OfflinePayloadError extends Error {
  constructor(readonly code: "DATA_CORRUPT" | "UNSUPPORTED_VERSION") {
    super(code);
  }
}
