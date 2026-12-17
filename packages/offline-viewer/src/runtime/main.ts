// Standalone read-only viewer for EasyDraw offline HTML exports.
// Uses only the engine's render layer (static scene renderer, scene, fonts metadata) - no React,
// no editor UI, no network. Rendering mirrors the editor: same two canvas layers, same DOM page names.
import rough from "roughjs/bin/rough";
import Scene from "@easydraw/canvas-engine/editor/scene/Scene";
import { ShapeCache } from "@easydraw/canvas-engine/editor/scene/ShapeCache";
import { renderStaticScene } from "@easydraw/canvas-engine/editor/renderer/staticScene";
import { elementWithCanvasCache } from "@easydraw/canvas-engine/editor/renderer/renderElement";
import { isElementInViewport } from "@easydraw/canvas-engine/editor/element/sizeHelpers";
import { normalizeSVG, updateImageCache } from "@easydraw/canvas-engine/editor/element/image";
import { getCommonBounds, getElementAbsoluteCoords } from "@easydraw/canvas-engine/editor/element/bounds";
import { getDefaultAppState } from "@easydraw/canvas-engine/editor/appState";
import { getStateForZoom } from "@easydraw/canvas-engine/editor/scene/zoom";
import { syncInvalidIndices } from "@easydraw/canvas-engine/editor/fractionalIndex";
import { getLinkHandleFromCoords } from "@easydraw/canvas-engine/editor/components/hyperlink/helpers";
import { parseObjectLink, resolveObjectLink } from "@easydraw/canvas-engine/object-links";
import { decodeOfflinePayload, OfflinePayloadError, type OfflinePayload } from "../format";
import { createTranslator, type MessageKey } from "./i18n";
import "./styles.css";

type View = { scrollX: number; scrollY: number; zoom: number };
type SceneElement = any; // engine element shapes (validated by the document model at export time)
type Bounds = [number, number, number, number];

const BACKGROUND = "#eef0f3"; // same as apps/share-viewer
const HIGHLIGHT = "#e4572e";
const MIN_ZOOM = 0.1, MAX_ZOOM = 30;
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
const q = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector(selector) as T;

const t = createTranslator(document.documentElement.lang);
const assetDirectory = (() => {
  const value = document.querySelector<HTMLMetaElement>('meta[name="easydraw-asset-dir"]')?.content ?? "";
  return value.startsWith("__") ? "" : value;
})();

const state = {
  payload: null as OfflinePayload | null,
  scenes: new Map<string, Scene>(),
  canvasId: "",
  view: { scrollX: 0, scrollY: 0, zoom: 1 } as View,
  views: new Map<string, View>(),
  files: {} as Record<string, any>,
  imageCache: new Map() as any,
  missing: new Set<string>(),
  highlight: null as null | { bounds: Bounds; until: number },
  width: 1, height: 1,
};

const stage = q("[data-stage]");
const [base, connectors, highlight] = ["base", "connectors", "highlight"]
  .map((layer) => q<HTMLCanvasElement>(`canvas[data-layer="${layer}"]`));
const rcBase = rough.canvas(base);
const rcConnectors = rough.canvas(connectors);

// ---------- static text ----------
for (const node of document.querySelectorAll<HTMLElement>("[data-i18n]")) node.textContent = t(node.dataset.i18n as MessageKey);
for (const node of document.querySelectorAll<HTMLElement>("[data-i18n-label]")) {
  const label = t(node.dataset.i18nLabel as MessageKey);
  node.setAttribute("aria-label", label);
  if (node instanceof HTMLButtonElement) node.title = label;
}
for (const node of document.querySelectorAll<HTMLInputElement>("[data-i18n-placeholder]")) node.placeholder = t(node.dataset.i18nPlaceholder as MessageKey);

const appStateFor = (view: View) => ({
  ...getDefaultAppState(),
  width: state.width, height: state.height, offsetLeft: 0, offsetTop: 0,
  scrollX: view.scrollX, scrollY: view.scrollY, zoom: { value: view.zoom },
  viewModeEnabled: true, zenModeEnabled: true, theme: "light", viewBackgroundColor: BACKGROUND,
  selectedElementIds: {}, hoveredElementIds: {},
}) as any;
const scene = () => state.scenes.get(state.canvasId);

// ---------- rendering ----------
let frame = 0;
const requestRender = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; render(); }); };

const sizeCanvas = (canvas: HTMLCanvasElement, scale: number) => {
  const width = Math.round(state.width * scale), height = Math.round(state.height * scale);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  canvas.style.width = `${state.width}px`;
  canvas.style.height = `${state.height}px`;
};

function render() {
  const current = scene();
  if (!current) return;
  const scale = window.devicePixelRatio || 1;
  const appState = appStateFor(state.view);
  const allElementsMap = current.getNonDeletedElementsMap();
  const elementsMap = new Map(allElementsMap) as any;
  const visible = current.getNonDeletedElements().filter((element) => isElementInViewport(element, state.width, state.height,
    { zoom: appState.zoom, offsetLeft: 0, offsetTop: 0, scrollX: appState.scrollX, scrollY: appState.scrollY }, allElementsMap));
  const common = {
    imageCache: state.imageCache, isExporting: false, renderGrid: false,
    embedsValidationStatus: new Map(), elementsPendingErasure: new Set(), pendingFlowchartNodes: null,
    hiddenElementIds: new Set<string>(),
  };
  for (const canvas of [base, connectors, highlight]) sizeCanvas(canvas, scale);
  // Same split as the editor (engine App: StaticCanvas + LayerCanvas for arrows, pages and notes).
  renderStaticScene({ canvas: base, rc: rcBase, scale, elementsMap, allElementsMap, visibleElements: visible, appState,
    renderConfig: { ...common, canvasBackgroundColor: BACKGROUND, renderConnectors: false, renderPageChrome: false } } as any);
  renderStaticScene({ canvas: connectors, rc: rcConnectors, scale, elementsMap, allElementsMap, appState,
    visibleElements: visible.filter((e: SceneElement) => e.type === "arrow" || e.type === "frame" || e.type === "magicframe" || e.type === "note"),
    renderConfig: { ...common, canvasBackgroundColor: "transparent", renderPageBackgrounds: false } } as any);
  renderHighlight(scale);
  renderPageNames(visible);
  const zoomValue = q("[data-zoom-value]");
  zoomValue.textContent = `${Math.round(state.view.zoom * 100)}%`;
  zoomValue.setAttribute("aria-label", t("zoomReset", { zoom: Math.round(state.view.zoom * 100) }));
}

/** Page names are DOM labels in the editor (engine App.renderFrameNames), not canvas pixels. */
const pageNames = q("[data-page-names]");
function renderPageNames(visible: readonly SceneElement[]) {
  const { zoom, scrollX, scrollY } = state.view;
  const fragment = document.createDocumentFragment();
  for (const page of visible) {
    if (page.type !== "frame" && page.type !== "magicframe") continue;
    const label = document.createElement("div");
    label.className = "viewer-page-name";
    label.textContent = page.name ?? (page.type === "frame" ? "Frame" : "AI Frame");
    label.style.left = `${(page.x + scrollX) * zoom}px`;
    label.style.bottom = `${state.height + 3 - (page.y + scrollY) * zoom}px`;
    label.style.maxWidth = `${page.width}px`;
    fragment.append(label);
  }
  pageNames.replaceChildren(fragment);
}

function renderHighlight(scale: number) {
  const context = highlight.getContext("2d")!;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, highlight.width, highlight.height);
  const target = state.highlight;
  if (!target || performance.now() > target.until) { state.highlight = null; return; }
  const { zoom, scrollX, scrollY } = state.view;
  const [x1, y1, x2, y2] = target.bounds, padding = 6 / zoom;
  context.setTransform(scale * zoom, 0, 0, scale * zoom, 0, 0);
  context.strokeStyle = HIGHLIGHT;
  context.lineWidth = 2 / zoom;
  context.setLineDash([6 / zoom, 4 / zoom]);
  context.strokeRect(x1 - padding + scrollX, y1 - padding + scrollY, x2 - x1 + padding * 2, y2 - y1 + padding * 2);
  requestRender(); // keep painting until the highlight expires
}

// ---------- images: SVG inline, bitmaps from the folder next to the HTML ----------
const utf8ToBase64 = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};

function binaryFiles(payload: OfflinePayload) {
  const files: Record<string, any> = {};
  for (const [id, asset] of Object.entries(payload.assets)) {
    let dataURL: string;
    if (asset.kind === "svg") {
      let svg = asset.svg;
      try { svg = normalizeSVG(svg); } catch { /* the engine shows a placeholder for invalid SVG */ }
      dataURL = `data:image/svg+xml;base64,${utf8ToBase64(svg)}`;
    } else {
      dataURL = `${assetDirectory}/${encodeURIComponent(asset.fileName)}`;
    }
    files[id] = { id, mimeType: asset.mimeType, dataURL, created: asset.created, lastRetrieved: asset.created };
  }
  return files;
}

const imageLoads = new Map<string, Promise<void>>();
async function loadImagesFor(canvasId: string) {
  const current = state.scenes.get(canvasId);
  if (!current) return;
  const images = current.getNonDeletedElements().filter((e: SceneElement) => e.type === "image" && e.fileId) as SceneElement[];
  const ids = [...new Set(images.map((e) => e.fileId as string))];
  const unknown = ids.filter((id) => !state.files[id]);
  const pending = ids.filter((id) => state.files[id] && !imageLoads.has(id));
  if (pending.length) {
    const job = updateImageCache({ fileIds: pending as any, files: state.files, imageCache: state.imageCache }).then(({ erroredFiles }) => {
      for (const id of erroredFiles.keys()) state.missing.add(id);
      // Elements painted while their image was still loading cached a placeholder canvas.
      for (const other of state.scenes.values()) {
        for (const element of other.getNonDeletedElements() as SceneElement[]) {
          if (element.type === "image" && pending.includes(element.fileId)) {
            elementWithCanvasCache.delete(element);
            ShapeCache.delete(element);
          }
        }
      }
    });
    for (const id of pending) imageLoads.set(id, job);
  }
  await Promise.all(ids.map((id) => imageLoads.get(id)).filter(Boolean));
  for (const id of unknown) state.missing.add(id);
  if (state.missing.size) {
    const folder = assetDirectory ? decodeURIComponent(assetDirectory) : "";
    warn(folder ? t("missingImages", { count: state.missing.size, folder }) : t("missingImagesNoFolder", { count: state.missing.size }));
  }
  requestRender();
}

// ---------- view ----------
/** Same math as the engine's zoomToFitBounds (fitToViewport, 10% steps). */
function fitTo(elements: readonly SceneElement[], factor: number, maxZoom = Infinity): View {
  const [x1, y1, x2, y2] = getCommonBounds(elements as any);
  if (!elements.length || !Number.isFinite(x1) || x2 - x1 <= 0 || y2 - y1 <= 0) {
    return { scrollX: state.width / 2, scrollY: state.height / 2, zoom: 1 };
  }
  let zoom = Math.min(state.width / (x2 - x1), state.height / (y2 - y1)) * factor;
  zoom = clampZoom(Math.min(Math.floor(zoom / 0.1) * 0.1 || MIN_ZOOM, maxZoom));
  return { zoom, scrollX: state.width / 2 / zoom - (x1 + x2) / 2, scrollY: state.height / 2 / zoom - (y1 + y2) / 2 };
}
function zoomAt(next: number, viewportX: number, viewportY: number) {
  const result = getStateForZoom({ viewportX, viewportY, nextZoom: clampZoom(next) as any }, appStateFor(state.view));
  state.view = { scrollX: result.scrollX, scrollY: result.scrollY, zoom: result.zoom.value };
  requestRender();
}
/** Zoom buttons follow the cloud viewer: 10% steps between 10% and 400%. */
const stepZoom = (delta: number) =>
  zoomAt(Math.min(4, Math.max(0.1, Math.round(state.view.zoom * 10 + delta) / 10)), state.width / 2, state.height / 2);
const toScene = (x: number, y: number) => ({ x: x / state.view.zoom - state.view.scrollX, y: y / state.view.zoom - state.view.scrollY });

// ---------- canvases ----------
function activate(canvasId: string, target?: readonly SceneElement[]) {
  if (state.canvasId) state.views.set(state.canvasId, state.view);
  state.canvasId = canvasId;
  const elements = scene()!.getNonDeletedElements();
  state.view = target ? fitTo(target, 0.7, 1) : state.views.get(canvasId) ?? fitTo(elements, 0.82);
  state.highlight = target ? { bounds: getCommonBounds(target as any) as Bounds, until: performance.now() + 1600 } : null;
  const params = new URLSearchParams(location.hash.slice(1));
  params.set("canvas", canvasId);
  history.replaceState(null, "", `#${params}`);
  for (const row of document.querySelectorAll<HTMLButtonElement>("[data-canvas-rows] button")) {
    const selected = row.dataset.id === canvasId;
    row.classList.toggle("is-selected", selected);
    row.setAttribute("aria-pressed", String(selected));
  }
  const payload = state.payload!;
  const name = payload.canvases.find((c) => c.id === canvasId)?.name;
  q("[data-title]").textContent = name ? `${payload.name} · ${name}` : payload.name;
  q("[data-title]").title = q("[data-title]").textContent ?? "";
  void loadImagesFor(canvasId);
  requestRender();
}

function renderCanvasList(filter = "") {
  const payload = state.payload!;
  const needle = filter.trim().toLocaleLowerCase();
  const rows = q("[data-canvas-rows]");
  rows.replaceChildren(...payload.canvases.filter((c) => c.name.toLocaleLowerCase().includes(needle)).map((canvas) => {
    const row = document.createElement("button");
    row.dataset.id = canvas.id;
    row.textContent = canvas.name;
    row.title = canvas.name;
    row.classList.toggle("is-selected", canvas.id === state.canvasId);
    row.setAttribute("aria-pressed", String(canvas.id === state.canvasId));
    row.addEventListener("click", () => activate(canvas.id));
    return row;
  }));
  const empty = q("[data-canvas-empty]");
  empty.hidden = rows.childElementCount > 0;
  empty.textContent = payload.canvases.length ? t("noMatchingCanvas") : t("noCanvases");
}

function setPanelOpen(open: boolean) {
  q("[data-panel]").hidden = !open;
  q('[data-action="toggle-panel"]').setAttribute("aria-pressed", String(open));
}

// ---------- links ----------
function linkAt(x: number, y: number): SceneElement | null {
  const current = scene();
  if (!current) return null;
  const point = toScene(x, y);
  const elements = current.getNonDeletedElements() as SceneElement[];
  const map = current.getNonDeletedElementsMap();
  const appState = appStateFor(state.view);
  for (let i = elements.length - 1; i >= 0; i--) {
    const element = elements[i];
    if (!element.link) continue;
    const [x1, y1, x2, y2] = getElementAbsoluteCoords(element, map);
    const [hx, hy, hw, hh] = getLinkHandleFromCoords([x1, y1, x2, y2] as any, element.angle, appState);
    const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2, cos = Math.cos(-element.angle), sin = Math.sin(-element.angle);
    const lx = cos * (point.x - cx) - sin * (point.y - cy) + cx;
    const ly = sin * (point.x - cx) + cos * (point.y - cy) + cy;
    if ((lx >= x1 && lx <= x2 && ly >= y1 && ly <= y2) || (lx >= hx && lx <= hx + hw && ly >= hy && ly <= hy + hh)) return element;
  }
  return null;
}

function openLink(element: SceneElement) {
  const payload = state.payload!;
  let link;
  try { link = parseObjectLink(element.link ?? "", location.href); } catch { return warn(t("linkInvalid")); }
  if (link) {
    if (link.projectId && link.projectId !== payload.projectId) return warn(t("linkOtherProject"));
    const document = { projectId: payload.projectId, activeCanvasId: null, scene: { elements: [] },
      canvases: Object.fromEntries(payload.canvases.map((c) => [c.id, { scene: { elements: state.scenes.get(c.id)!.getElementsIncludingDeleted() } }])) };
    try {
      const target = resolveObjectLink(document as any, link);
      activate(target.canvasId, target.elements);
    } catch {
      warn(t("linkTargetMissing"));
    }
    return;
  }
  let url: URL;
  try { url = new URL(element.link); } catch { return warn(t("linkInvalid")); }
  if (url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:") {
    window.open(url.href, "_blank", "noopener,noreferrer");
  }
}

// ---------- input ----------
const pointers = new Map<number, { x: number; y: number }>();
let drag: null | { x: number; y: number; moved: boolean } = null;
let pinch: null | { distance: number; zoom: number } = null;
const local = (event: { clientX: number; clientY: number }) => {
  const rect = stage.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
};
stage.addEventListener("pointerdown", (event) => {
  stage.setPointerCapture(event.pointerId);
  pointers.set(event.pointerId, local(event));
  if (pointers.size === 1) drag = { ...local(event), moved: false };
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinch = { distance: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom: state.view.zoom };
    drag = null;
  }
});
stage.addEventListener("pointermove", (event) => {
  const point = local(event);
  if (pointers.has(event.pointerId)) pointers.set(event.pointerId, point);
  if (pinch && pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    zoomAt(pinch.zoom * Math.hypot(a.x - b.x, a.y - b.y) / pinch.distance, (a.x + b.x) / 2, (a.y + b.y) / 2);
    return;
  }
  if (drag) {
    const dx = point.x - drag.x, dy = point.y - drag.y;
    if (drag.moved || Math.hypot(dx, dy) > 3) {
      drag.moved = true;
      stage.classList.add("is-panning");
      state.view = { ...state.view, scrollX: state.view.scrollX + dx / state.view.zoom, scrollY: state.view.scrollY + dy / state.view.zoom };
      drag.x = point.x; drag.y = point.y;
      requestRender();
    }
    return;
  }
  stage.classList.toggle("is-link", Boolean(linkAt(point.x, point.y)));
});
const endPointer = (event: PointerEvent) => {
  pointers.delete(event.pointerId);
  if (pointers.size < 2) pinch = null;
  if (drag && !drag.moved && event.type === "pointerup") {
    const point = local(event);
    const element = linkAt(point.x, point.y);
    if (element) openLink(element);
  }
  if (!pointers.size) { drag = null; stage.classList.remove("is-panning"); }
};
stage.addEventListener("pointerup", endPointer);
stage.addEventListener("pointercancel", endPointer);
stage.addEventListener("wheel", (event) => {
  event.preventDefault();
  const point = local(event);
  if (event.ctrlKey || event.metaKey) {
    // Same curve as the editor's wheel handler: at most 10% per notch, smooth trackpad pinch.
    const sign = Math.sign(event.deltaY), abs = Math.abs(event.deltaY), delta = abs > 10 ? 10 * sign : event.deltaY;
    zoomAt(state.view.zoom - delta / 100 + Math.log10(Math.max(1, state.view.zoom)) * -sign * Math.min(1, abs / 20), point.x, point.y);
    return;
  }
  const horizontal = event.shiftKey && !event.deltaX;
  const dx = horizontal ? event.deltaY : event.deltaX, dy = horizontal ? 0 : event.deltaY;
  state.view = { ...state.view, scrollX: state.view.scrollX - dx / state.view.zoom, scrollY: state.view.scrollY - dy / state.view.zoom };
  requestRender();
}, { passive: false });
window.addEventListener("keydown", (event) => {
  if (event.target instanceof HTMLInputElement) return;
  const mod = event.ctrlKey || event.metaKey;
  if (mod && (event.key === "=" || event.key === "+")) { event.preventDefault(); stepZoom(1); }
  else if (mod && event.key === "-") { event.preventDefault(); stepZoom(-1); }
  else if (mod && event.key === "0") { event.preventDefault(); zoomAt(1, state.width / 2, state.height / 2); }
  else if (event.shiftKey && (event.key === "!" || event.code === "Digit1") && scene()) {
    state.view = fitTo(scene()!.getNonDeletedElements(), 0.82);
    requestRender();
  }
});
q('[data-action="zoom-out"]').addEventListener("click", () => stepZoom(-1));
q('[data-action="zoom-in"]').addEventListener("click", () => stepZoom(1));
q('[data-action="zoom-reset"]').addEventListener("click", () => zoomAt(1, state.width / 2, state.height / 2));
q('[data-action="toggle-panel"]').addEventListener("click", () => setPanelOpen(q("[data-panel]").hidden !== false));
const search = q<HTMLInputElement>("[data-search]");
const searchToggle = q('[data-action="toggle-search"]');
searchToggle.addEventListener("click", () => {
  search.hidden = !search.hidden;
  searchToggle.setAttribute("aria-expanded", String(!search.hidden));
  search.value = "";
  renderCanvasList();
  if (!search.hidden) search.focus();
});
search.addEventListener("input", () => renderCanvasList(search.value));
search.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  search.hidden = true;
  searchToggle.setAttribute("aria-expanded", "false");
  renderCanvasList();
  searchToggle.focus();
});

let warningTimer = 0;
function warn(message: string) {
  q("[data-warning-text]").textContent = message;
  q("[data-warning]").hidden = false;
  clearTimeout(warningTimer);
  warningTimer = window.setTimeout(() => (q("[data-warning]").hidden = true), 8000);
}

new ResizeObserver(() => {
  const rect = stage.getBoundingClientRect();
  state.width = Math.max(1, Math.round(rect.width));
  state.height = Math.max(1, Math.round(rect.height));
  requestRender();
}).observe(stage);

// ---------- boot ----------
async function registerFonts(payload: OfflinePayload) {
  const results = await Promise.allSettled(payload.fonts.map((font) => {
    const face = new FontFace(font.family, `url(${font.src})`, {
      display: "swap", style: font.style, weight: font.weight, unicodeRange: font.unicodeRange,
    });
    document.fonts.add(face);
    return face.load();
  }));
  if (results.some((result) => result.status === "rejected")) warn(t("fontsFailed"));
}

(async () => {
  try {
    const data = document.getElementById("easydraw-data")?.textContent ?? "";
    const payload = await decodeOfflinePayload(data);
    state.payload = payload;
    document.title = payload.name;
    // Fonts are embedded, so wait for them before the first paint (no fallback flash, no re-layout).
    await registerFonts(payload);
    state.files = binaryFiles(payload);
    for (const canvas of payload.canvases) {
      const canvasScene = new Scene();
      canvasScene.replaceAllElements(syncInvalidIndices(canvas.elements as any) as any);
      state.scenes.set(canvas.id, canvasScene);
    }
    q("[data-canvas-count]").textContent = t("canvasCount", { count: payload.canvases.length });
    renderCanvasList();
    setPanelOpen(payload.canvases.length > 1);
    const requested = new URLSearchParams(location.hash.slice(1)).get("canvas");
    const first = requested && state.scenes.has(requested) ? requested
      : payload.activeCanvasId && state.scenes.has(payload.activeCanvasId) ? payload.activeCanvasId
      : payload.canvases[0]?.id;
    if (first) {
      const rect = stage.getBoundingClientRect();
      state.width = Math.max(1, Math.round(rect.width));
      state.height = Math.max(1, Math.round(rect.height));
      activate(first);
      await loadImagesFor(first);
      render();
    } else {
      q("[data-title]").textContent = payload.name;
      warn(t("noCanvases"));
    }
    q("[data-loading]").hidden = true;
    document.body.dataset.ready = "true";
  } catch (error) {
    q("[data-loading]").hidden = true;
    q("[data-error]").hidden = false;
    q("[data-error-text]").textContent = error instanceof OfflinePayloadError ? t(error.code) : t("UNEXPECTED");
    document.body.dataset.ready = "error";
  }
})();

// Read-only inspection hooks for automated smoke tests; they expose nothing beyond the page itself.
Object.defineProperty(window, "__easydrawOfflineViewer", {
  value: Object.freeze({
    view: () => ({ canvasId: state.canvasId, ...state.view }),
    setView(view: Partial<View> & { canvasId?: string }) {
      if (view.canvasId && view.canvasId !== state.canvasId && state.scenes.has(view.canvasId)) activate(view.canvasId);
      state.view = { scrollX: view.scrollX ?? state.view.scrollX, scrollY: view.scrollY ?? state.view.scrollY, zoom: view.zoom ?? state.view.zoom };
      state.highlight = null;
      return loadImagesFor(state.canvasId).then(render);
    },
    canvases: () => state.payload?.canvases.map((c) => ({ id: c.id, name: c.name, elements: c.elements.length })) ?? [],
    linkTargets: () => {
      const current = scene();
      if (!current) return [];
      const map = current.getNonDeletedElementsMap();
      return (current.getNonDeletedElements() as SceneElement[]).filter((e) => e.link).map((e) => {
        const [x1, y1, x2, y2] = getElementAbsoluteCoords(e, map);
        return { id: e.id, x: ((x1 + x2) / 2 + state.view.scrollX) * state.view.zoom, y: ((y1 + y2) / 2 + state.view.scrollY) * state.view.zoom };
      });
    },
    missingImages: () => [...state.missing],
  }),
});
