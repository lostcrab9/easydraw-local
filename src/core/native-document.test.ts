import { describe, expect, it } from "vitest";
import { createNativeElement, NativeProjectDocumentSchema, normalizeSceneElements, reconcilePageAggregates, type EasyDrawArrowElement, type LocalPoint } from "@easydraw/document-model";
import { ApplyOperationsSchema, createInitialDocument } from "./protocol";
import { executeCanvasOperations } from "./canvas-commands";
import { SceneController } from "./scene-controller";

const native = (id: string, type: "rectangle" | "frame" = "rectangle", extra = {}) =>
  createNativeElement({ id, type, x: 0, y: 0, width: 200, height: 200, ...extra });

describe("owned native document rules", () => {
  it("retains native geometry, bindings and extension data across JSON validation", () => {
    const document = createInitialDocument();
    document.scene.elements.push(native("shape", "rectangle", {
      frameId: "page-home", angle: 0.4, customData: { tag: "component" },
      boundElements: [{ id: "label", type: "text" }],
    }), createNativeElement({ id: "label", type: "text", x: 20, y: 20, width: 100, height: 30,
      text: "Hello", containerId: "shape", frameId: "page-home" }));
    expect(NativeProjectDocumentSchema.parse(JSON.parse(JSON.stringify(document)))).toEqual(document);
    expect(NativeProjectDocumentSchema.safeParse({ ...document, schemaVersion: 2 }).success).toBe(false);
  });

  it("keeps page and shape connector bindings but detaches missing or unbindable targets", () => {
    const binding = (elementId: string) => ({ elementId, focus: 0, gap: 5 });
    const elements = [
      native("page", "frame", { boundElements: [{ id: "arrow", type: "arrow" }] }),
      native("shape", "rectangle", { boundElements: [{ id: "arrow", type: "arrow" }] }),
      createNativeElement({ id: "arrow", type: "arrow", x: 0, y: 0, width: 100, height: 0, startBinding: binding("shape"), endBinding: binding("page") }),
      createNativeElement({ id: "line", type: "line", x: 0, y: 0, width: 100, height: 0, startBinding: binding("gone"), endBinding: binding("arrow") }),
    ];
    elements[2] = { ...elements[2], boundElements: [{ id: "line", type: "arrow" }] };
    const normalized = new Map(normalizeSceneElements(elements).map((element) => [element.id, element]));
    expect(normalized.get("arrow")).toMatchObject({ startBinding: binding("shape"), endBinding: binding("page"), boundElements: [] });
    expect(normalized.get("line")).toMatchObject({ startBinding: null, endBinding: null });
    expect(normalized.get("page")?.boundElements).toEqual([{ id: "arrow", type: "arrow" }]);
    expect(normalized.get("shape")?.boundElements).toEqual([{ id: "arrow", type: "arrow" }]);
  });

  it("opens projects with dangling connector bindings so later API writes are not blocked", () => {
    const document = createInitialDocument();
    document.scene.elements = [native("page", "frame", { boundElements: [{ id: "arrow", type: "arrow" }] }), native("other"),
      createNativeElement({ id: "arrow", type: "arrow", x: 0, y: 0, width: 100, height: 0,
        startBinding: { elementId: "deleted-shape", focus: 0, gap: 5 }, endBinding: { elementId: "page", focus: 0, gap: 5 } })];
    document.focusedPageElementId = "page";
    const opened = new SceneController(document).getSnapshot().document;
    expect(opened.scene.elements.find((element) => element.id === "arrow")).toMatchObject({ startBinding: null, endBinding: { elementId: "page" } });
    const { draft } = executeCanvasOperations(opened, ApplyOperationsSchema.parse({ documentId: opened.projectId, canvasId: opened.activeCanvasId!, baseRevision: 0,
      requestId: "unrelated", label: "Unrelated", hasMore: false, operations: [{ op: "update", id: "other", patch: { backgroundColor: "#abcdef" } }] }), new Map());
    expect(draft.scene.elements.find((element) => element.id === "other")).toMatchObject({ backgroundColor: "#abcdef" });
    expect(draft.scene.elements.find((element) => element.id === "page")?.boundElements).toEqual([{ id: "arrow", type: "arrow" }]);
  });

  it("normalizes page membership and stacking without adding background elements", () => {
    const elements = [native("page", "frame"), native("lower", "rectangle", { frameId: "page" }),
      native("free"), native("upper", "rectangle", { frameId: "page" })];
    const ordered = normalizeSceneElements(elements);
    expect(ordered.map((element) => element.id)).toEqual(["lower", "upper", "page", "free"]);
    expect(normalizeSceneElements(ordered)).toEqual(ordered);
    expect(ordered.every((element, i) => !i || element.index! > ordered[i - 1].index!)).toBe(true);
    expect(elements[0].index).toBeNull();
  });

  it("derives connector pages from both ends; labels follow and lines keep their page", () => {
    const page = native("page", "frame");
    const connector = createNativeElement({
      id: "connector", type: "arrow", x: 0, y: 0, width: 100, height: 20,
      frameId: page.id, boundElements: [{ id: "connector-label", type: "text" }],
    }) as EasyDrawArrowElement;
    const label = createNativeElement({
      id: "connector-label", type: "text", x: 20, y: 0, width: 60, height: 20,
      text: "Next", containerId: connector.id, frameId: page.id,
    });
    const line = createNativeElement({
      id: "line", type: "line", x: 0, y: 40, width: 100, height: 0,
      frameId: page.id,
    });

    const frameOf = (elements: readonly { id: string; frameId: string | null }[], id: string) =>
      elements.find((element) => element.id === id)?.frameId;

    // Both ends inside the page: the connector and its label join the page.
    const inside = normalizeSceneElements([page, { ...connector, frameId: null }, { ...label, frameId: null }, line]);
    expect(frameOf(inside, connector.id)).toBe(page.id);
    expect(frameOf(inside, label.id)).toBe(page.id);
    expect(frameOf(inside, line.id)).toBe(page.id);

    // One end outside: the connector stays on the canvas even if it claimed the page.
    const leaving = { ...connector, points: [[0, 0] as LocalPoint, [400, 20] as LocalPoint], width: 400 };
    const outside = normalizeSceneElements([page, leaving, label, line]);
    expect(frameOf(outside, connector.id)).toBeNull();
    expect(frameOf(outside, label.id)).toBeNull();

    // Bound ends follow the bound element's page, not the point.
    const other = native("other", "frame", { x: 1000 });
    const target = native("target", "rectangle", { x: 1050, width: 50, height: 50, frameId: other.id });
    const toOther = { ...connector, frameId: null, endBinding: { elementId: target.id, focus: 0, gap: 4 } };
    expect(frameOf(normalizeSceneElements([page, other, target, toOther, label]), connector.id)).toBeNull();
    const backHome = { ...toOther, endBinding: { elementId: page.id, focus: 0, gap: 4 } };
    expect(frameOf(normalizeSceneElements([page, other, target, backHome, label]), connector.id)).toBe(page.id);
  });

  it("deleting a page removes content even if the gesture detached it first", () => {
    const page = native("page", "frame");
    const child = native("child", "rectangle", { frameId: page.id });
    const free = native("free");
    const next = reconcilePageAggregates([{ ...child, frameId: null }, free], [page, child, free]);
    expect(next.find((element) => element.id === "child")?.isDeleted).toBe(true);
    expect(next.find((element) => element.id === "free")).toBe(free);
  });

  it("uses one transaction and undo for page movement from an AI command", () => {
    const controller = new SceneController(createInitialDocument());
    const before = structuredClone(controller.getSnapshot().document);
    expect(controller.applyBatch({ baseRevision: 0, transactionLabel: "move", operations: [
      { op: "update", id: "page-home", patch: { x: 100 } },
    ] }).ok).toBe(true);
    const oldChild = before.scene.elements.find((element) => element.id === "welcome-title")!;
    const child = controller.getSnapshot().document.scene.elements.find((element) => element.id === oldChild.id)!;
    expect(child.x).toBe(oldChild.x + 100);
    expect(child.version).toBeGreaterThan(oldChild.version);
    controller.undo();
    expect(controller.getSnapshot().document.scene).toEqual(before.scene);
    expect(controller.getSnapshot().document.revision).toBe(before.revision + 2);
    controller.redo();
    expect(controller.getSnapshot().document.scene.elements.find((element) => element.id === child.id)?.x).toBe(child.x);
  });
});
