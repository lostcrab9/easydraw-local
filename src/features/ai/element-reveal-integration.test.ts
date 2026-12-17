import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("@easydraw/canvas-engine", () => ({ CaptureUpdateAction: { NEVER: "NEVER" } }));
vi.mock("./canvas-runtime", () => ({ reconcileCanvasBindings: vi.fn(), layoutCanvasText: vi.fn(async () => {}),
  renderedBounds: (elements: Array<{ id: string; x: number; y: number; width: number; height: number }>) => elements.map(e => ({ id: e.id, x: e.x, y: e.y, width: e.width, height: e.height })),
}));
vi.mock("./canvas-output", () => ({ renderCanvasScope: vi.fn(async () => ({ mimeType: "image/png" })) }));
import { createInitialDocument } from "../../core/protocol";
import { SceneController } from "../../core/scene-controller";
import { CanvasSession } from "../../canvas/canvas-session";
import { createEditorRequestHandler } from "./editor-requests";
import { AiElementRevealQueue } from "./element-reveal-queue";
import { AI_ACTIVITY_TIMEOUT_MS, AI_READ_ACTIVITY_TIMEOUT_MS } from "./page-activity";
import type { EditorRequestPorts } from "./request-ports";

const cleanups: Array<() => void> = [];
function setup() {
  vi.useFakeTimers();
  const document = createInitialDocument(); document.scene.elements = []; document.focusedPageElementId = null;
  const controller = new SceneController(document);
  const queue = new AiElementRevealQueue(controller);
  const publish = vi.fn(); cleanups.push(queue.connect(publish));
  const canvas = new CanvasSession(controller, vi.fn(), queue.finish);
  // Simulate synchronous engine onChange echoes with the entire committed scene.
  cleanups.push(canvas.connect(elements => { canvas.observe(elements, {}); }));
  const ports = { controller, elementReveal: queue, desktop: {}, getApi: () => null,
    isReady: () => true, getProjectPath: () => null, setActivePages: vi.fn(), setAiBusy: vi.fn(), preloadAssets: vi.fn(), notify: vi.fn(),
  } as unknown as EditorRequestPorts;
  const handle = createEditorRequestHandler(ports);
  cleanups.push(handle.dispose);
  const base = { documentId: document.projectId, canvasId: document.activeCanvasId!, baseRevision: 0, requestId: "batch", label: "Drawing", hasMore: false };
  return { handle, base, controller, queue, publish, canvas, ports };
}
afterEach(() => { cleanups.splice(0).reverse().forEach(stop => stop()); vi.useRealTimers(); });
const shape = (id: string) => ({ op: "create", element: { id, type: "rectangle", x: 0, y: 0, width: 100, height: 40 } });

describe("MCP display queue integration", () => {
  it("stays active across hasMore=true batches and stops immediately once hasMore=false finishes revealing", async () => {
    const { handle, base, ports, controller } = setup();
    await handle("apply_operations", { ...base, hasMore: true, operations: [
      { op: "create", element: { id: "page", type: "frame", x: 0, y: 0, width: 390, height: 100 } },
    ] });
    expect(ports.setActivePages).toHaveBeenLastCalledWith(["page"]);
    expect(ports.setAiBusy).toHaveBeenLastCalledWith(true);
    // Reveal finishes, then model thinks for 60s: aura & busy indicator stay active.
    vi.advanceTimersByTime(60_000);
    expect(ports.setActivePages).toHaveBeenLastCalledWith(["page"]);
    expect(ports.setAiBusy).toHaveBeenLastCalledWith(true);
    // Capture flushes reveal but does not stop an active hasMore=true session.
    await handle("capture", { documentId: base.documentId, canvasId: base.canvasId, scope: { kind: "container", id: "page" } });
    expect(ports.setActivePages).toHaveBeenLastCalledWith(["page"]);
    expect(ports.setAiBusy).toHaveBeenLastCalledWith(true);
    // Final batch with hasMore=false keeps active until its 2 elements reveal, then clears immediately.
    await handle("apply_operations", { ...base, baseRevision: 1, requestId: "final", hasMore: false, operations: [
      { op: "create", element: { id: "card-1", type: "rectangle", frameId: "page", x: 20, y: 20, width: 50, height: 40 } },
      { op: "create", element: { id: "card-2", type: "rectangle", frameId: "page", x: 20, y: 70, width: 50, height: 40 } },
    ] });
    expect(ports.setActivePages).toHaveBeenLastCalledWith(["page"]);
    expect(ports.setAiBusy).toHaveBeenLastCalledWith(true);
    vi.advanceTimersByTime(400);
    expect(ports.setActivePages).toHaveBeenLastCalledWith(["page"]);
    expect(ports.setAiBusy).toHaveBeenLastCalledWith(true);
    vi.advanceTimersByTime(400);
    expect(ports.setActivePages).toHaveBeenLastCalledWith([]);
    expect(ports.setAiBusy).toHaveBeenLastCalledWith(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(controller.getSnapshot().document.revision).toBe(2);
  });

  it("auto-clears after 3 minutes when hasMore=true receives no follow-up", async () => {
    const { handle, base, ports } = setup();
    await handle("apply_operations", { ...base, hasMore: true, operations: ["a", "b"].map((id, i) => ({ op: "create", element: { id, type: "frame", x: i * 200, y: 0, width: 100, height: 100 } })) });
    expect(ports.setActivePages).toHaveBeenLastCalledWith(["a", "b"]);
    expect(ports.setAiBusy).toHaveBeenLastCalledWith(true);
    vi.advanceTimersByTime(AI_ACTIVITY_TIMEOUT_MS - 1);
    expect(ports.setActivePages).toHaveBeenLastCalledWith(["a", "b"]);
    expect(ports.setAiBusy).toHaveBeenLastCalledWith(true);
    vi.advanceTimersByTime(1);
    expect(ports.setActivePages).toHaveBeenLastCalledWith([]);
    expect(ports.setAiBusy).toHaveBeenLastCalledWith(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("commits automatic height before playback and reveals grouped members one by one", async () => {
    const { handle, base, publish, controller, canvas } = setup();
    const result = await handle("apply_operations", { ...base, operations: [
      { op: "create", element: { id: "page", type: "frame", x: 0, y: 0, width: 390, height: 100 } },
      { op: "create", element: { id: "card", type: "rectangle", frameId: "page", x: 24, y: 120, width: 342, height: 100 } },
      { op: "create", element: { id: "label", type: "text", frameId: "page", x: 40, y: 140, width: 200, height: 30, text: "Content" } },
      { op: "group", ids: ["card", "label"], groupId: "block" },
    ] }) as any;
    expect(result.frameHeightChanges).toEqual([{ frameId: "page", previousHeight: 100, height: 220 }]);
    expect(publish).toHaveBeenLastCalledWith(["page", "card", "label"]);
    expect(controller.getSnapshot().document.scene.elements.find(e => e.id === "page")?.height).toBe(220);
    vi.advanceTimersByTime(400);
    expect(publish).toHaveBeenLastCalledWith(["card", "label"]);
    vi.advanceTimersByTime(400);
    expect(publish).toHaveBeenLastCalledWith(["label"]);
    vi.advanceTimersByTime(400);
    expect(publish).toHaveBeenLastCalledWith([]);
    canvas.sync();
    expect(canvas.hasPendingEdit).toBe(false);
    expect(controller.getSnapshot().document.revision).toBe(1);
    expect(controller.getHistory().undo).toHaveLength(1);
  });

  it("returns a full committed batch immediately, preserves forward bindings/grouping and replays requests without requeuing", async () => {
    const { handle, base, publish, controller, canvas } = setup();
    const input = { ...base, operations: [
      { op: "create", ref: "text", element: { id: "text", type: "text", containerId: "node", x: 10, y: 10, width: 80, height: 20, text: "Button" } },
      { ...shape("node"), ref: "node" },
      { op: "group", ids: ["text", "node"], groupId: "button" },
    ] };
    const result = await handle("apply_operations", input) as any;
    canvas.sync();
    expect(result).toMatchObject({ revision: 1, idMap: { text: "text", node: "node" } });
    expect(publish).toHaveBeenLastCalledWith(["text", "node"]);
    expect(controller.getSnapshot().document.scene.elements).toHaveLength(2);
    expect(controller.getSnapshot().document.scene.elements.every(e => e.groupIds.includes("button"))).toBe(true);
    expect(canvas.hasPendingEdit).toBe(false);
    vi.advanceTimersByTime(400);
    expect(publish).toHaveBeenLastCalledWith(["node"]);
    expect(await handle("apply_operations", input)).toEqual(result);
    expect(publish).toHaveBeenLastCalledWith(["node"]);
    expect(canvas.flush().revision).toBe(1);
    expect(controller.getHistory().undo).toHaveLength(1);
    canvas.observe(controller.getSnapshot().document.scene.elements, { cursorButton: "down" });
    expect(publish).toHaveBeenLastCalledWith([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps creation order for anonymous elements, copies and final reorder operations", async () => {
    const { handle, base, publish, controller } = setup();
    await handle("apply_operations", { ...base, operations: [
      { op: "create", element: { type: "rectangle", x: 42, y: 0, width: 100, height: 40 } },
      shape("last"), { op: "duplicate", ids: ["last"], dx: 200 },
      { op: "reorder", ids: ["last"], position: "back" },
    ] });
    const elements = controller.getSnapshot().document.scene.elements;
    const anonymous = elements.find(e => e.x === 42)!;
    const copy = elements.find(e => e.x === 200)!;
    expect(publish).toHaveBeenLastCalledWith([anonymous.id, "last", copy.id]);
    expect(elements[0].id).toBe("last");
  });

  it("does not queue dry runs or rejected transactions", async () => {
    const { handle, base, publish, controller } = setup();
    await handle("apply_operations", { ...base, dryRun: true, operations: [shape("a")] });
    await expect(handle("apply_operations", { ...base, operations: [shape("a"), { op: "move", ids: ["missing"], dx: 1, dy: 1 }] })).rejects.toThrow();
    expect(publish).toHaveBeenCalledTimes(1); // initial empty mask only
    expect(controller.getSnapshot().document.revision).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["capture", "export", "history"])("finishes playback before %s", async method => {
    const { handle, base, publish } = setup();
    const result = await handle("apply_operations", { ...base, operations: [shape("a"), shape("b")] }) as any;
    await handle(method as "capture" | "export" | "history", method === "history"
      ? { documentId: base.documentId, canvasId: base.canvasId, action: "undo", baseRevision: 1, transactionId: result.transaction.id }
      : { documentId: base.documentId, canvasId: base.canvasId, scope: { kind: "document" }, ...(method === "export" ? { format: "svg" } : {}) });
    expect(publish).toHaveBeenLastCalledWith([]);
    if (method === "capture") {
      vi.advanceTimersByTime(AI_READ_ACTIVITY_TIMEOUT_MS);
    }
    expect(vi.getTimerCount()).toBe(0);
  });
});
