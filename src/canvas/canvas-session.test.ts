import { afterEach, describe, expect, it, vi } from "vitest";
import { SceneController } from "../core/scene-controller";
import { createInitialDocument } from "../core/protocol";
import { CANVAS_UNSAVABLE_MESSAGE, CanvasSession } from "./canvas-session";
import * as canvasSync from "./canvas-sync";

const setup = () => {
  const controller = new SceneController(createInitialDocument());
  const onError = vi.fn();
  const canvas = new CanvasSession(controller, onError);
  const render = vi.fn();
  canvas.connect(render);
  const edit = () => {
    const elements = structuredClone(controller.getSnapshot().document.scene.elements);
    elements[1] = { ...elements[1], x: elements[1].x + 20 };
    return elements;
  };
  return { controller, canvas, render, edit, onError };
};
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
describe("canvas session commit barrier", () => {
  it("skips content comparison for viewport/selection changes with the same scene version", () => {
    const { canvas, controller } = setup();
    const elements = structuredClone(controller.getSnapshot().document.scene.elements);
    canvas.observe(elements, {}, 1);
    const signature = vi.spyOn(canvasSync, "sceneElementsSignature");
    for (let i = 0; i < 100; i++) {
      expect(canvas.observe(elements, {}, 1)).toBe(elements);
    }
    expect(signature).not.toHaveBeenCalled();
    expect(controller.getSnapshot().document.revision).toBe(0);
  });
  it("does no content comparisons during a long drag and commits its final position on release", () => {
    vi.useFakeTimers();
    const { canvas, controller, edit } = setup();
    const elements = edit();
    canvas.observe(controller.getSnapshot().document.scene.elements, {}, 1);
    const signature = vi.spyOn(canvasSync, "sceneElementsSignature");
    for (let i = 0; i < 30; i++) {
      elements[1] = { ...elements[1], x: elements[1].x + 1 };
      canvas.observe(elements, { cursorButton: "down" }, i + 2);
      vi.advanceTimersByTime(100);
    }
    expect(signature).not.toHaveBeenCalled();
    expect(controller.getSnapshot().document.revision).toBe(0);
    canvas.observe(elements, { cursorButton: "up" }, 31);
    expect(controller.getSnapshot().document.scene.elements[1].x).toBe(elements[1].x);
    expect(controller.getSnapshot().document.revision).toBe(1);
    vi.runAllTimers();
    expect(controller.getSnapshot().document.revision).toBe(1);
  });
  it("does not postpone a pending content commit when only the viewport changes", () => {
    vi.useFakeTimers();
    const { canvas, controller, edit } = setup();
    const elements = edit();
    canvas.observe(elements, {}, 2);
    vi.advanceTimersByTime(200);
    canvas.observe(elements, {}, 2);
    vi.advanceTimersByTime(80);
    expect(controller.getSnapshot().document.revision).toBe(1);
  });
  it("flushes a pending edit when a subsequent gesture ends without changing content", () => {
    vi.useFakeTimers();
    const { canvas, controller, edit } = setup();
    const elements = edit();
    canvas.observe(elements, {}, 2);
    canvas.observe(elements, { cursorButton: "down" }, 2);
    vi.advanceTimersByTime(3000);
    expect(controller.getSnapshot().document.revision).toBe(0);
    canvas.observe(elements, { cursorButton: "up" }, 2);
    expect(controller.getSnapshot().document.revision).toBe(1);
  });
  it("flushes pointer-up edits immediately and creates exactly one undo entry", () => {
    vi.useFakeTimers();
    const { controller, canvas, edit, render } = setup();
    const elements = edit();
    canvas.observe(elements, { cursorButton: "up" });
    expect(canvas.flush().scene.elements[1].x).toBe(elements[1].x);
    vi.runAllTimers();
    expect(controller.getSnapshot().document.revision).toBe(1);
    expect(controller.undo()).toBe(true);
    expect(controller.undo()).toBe(false);
    expect(render).toHaveBeenCalledTimes(1); // no gesture echo/repeated frame reconciliation
  });
  it("defers explicit actions during dragging and text editing", () => {
    const { controller, canvas, edit } = setup();
    for (const state of [{ cursorButton: "down" as const }, { editingTextElement: {} }]) {
      canvas.observe(edit(), state);
      expect(() => canvas.flush()).toThrow("结束拖拽或文字编辑");
      expect(controller.getSnapshot().document.revision).toBe(0);
    }
    canvas.observe(edit(), { cursorButton: "up", editingTextElement: null });
    expect(canvas.flush().revision).toBe(1);
  });
  it("does not save invalid or unfinished elements as if the document were current", () => {
    const { controller, canvas, edit } = setup();
    const invalid = edit(); invalid[1] = { ...invalid[1], x: NaN };
    canvas.observe(invalid, {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() => canvas.flush()).toThrow(CANVAS_UNSAVABLE_MESSAGE);
    expect(controller.getSnapshot().document.revision).toBe(0);
    canvas.reset();
  });
  it("names the elements that block saving and logs only ids, types and field paths", () => {
    const { canvas, edit } = setup();
    const invalid = edit();
    invalid[1] = { ...invalid[1], x: NaN };
    canvas.observe(invalid, {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(canvas.unsavableElementIds()).toEqual([invalid[1].id]);
    expect(() => canvas.flush()).toThrow(CANVAS_UNSAVABLE_MESSAGE);
    expect(() => canvas.flush()).toThrow(CANVAS_UNSAVABLE_MESSAGE);
    expect(warn).toHaveBeenCalledTimes(1); // repeated refusals do not spam the log
    const [, failures] = warn.mock.calls[0];
    expect(failures).toEqual([{ id: invalid[1].id, type: invalid[1].type, issues: [expect.stringMatching(/^x:/)] }]);
    expect(JSON.stringify(failures)).not.toContain("NaN");
    canvas.reset();
  });
  it("warns as soon as an unsavable edit settles, since autosave never sees it", () => {
    vi.useFakeTimers();
    const { canvas, edit, onError } = setup();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const invalid = edit(); invalid[1] = { ...invalid[1], x: NaN };
    canvas.observe(invalid, { cursorButton: "down" }, 2);
    vi.runAllTimers();
    expect(onError).not.toHaveBeenCalled(); // nothing during the gesture itself
    canvas.observe(invalid, { cursorButton: "up" }, 2);
    vi.advanceTimersByTime(279);
    expect(onError).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onError).toHaveBeenCalledExactlyOnceWith(CANVAS_UNSAVABLE_MESSAGE);
    expect(canvas.hasUnsavableEdit).toBe(true); // drives the red save indicator
    canvas.observe(invalid, {}, 2); // viewport or selection only: no repeat
    vi.runAllTimers();
    expect(onError).toHaveBeenCalledTimes(1);
    const further = structuredClone(invalid); further[0] = { ...further[0], y: further[0].y + 5 };
    canvas.observe(further, {}, 3); // the user keeps editing on top of it
    vi.runAllTimers();
    expect(onError).toHaveBeenCalledTimes(2);
    const fixed = structuredClone(further); fixed[1] = { ...fixed[1], x: 10 };
    canvas.observe(fixed, {}, 4); // once valid again it commits without warning
    vi.runAllTimers();
    expect(onError).toHaveBeenCalledTimes(2);
    expect(canvas.hasPendingEdit).toBe(false);
    expect(canvas.hasUnsavableEdit).toBe(false);
  });
  it("lets undo discard an edit that can never be saved and restores the last commit", () => {
    vi.useFakeTimers();
    const { controller, canvas, edit, render } = setup();
    const moved = edit();
    canvas.observe(moved, {}, 2);
    vi.runAllTimers();
    expect(controller.getSnapshot().document.revision).toBe(1);
    const committed = structuredClone(controller.getSnapshot().document.scene.elements);

    const invalid = structuredClone(moved);
    invalid[1] = { ...invalid[1], x: NaN };
    vi.spyOn(console, "warn").mockImplementation(() => {});
    canvas.observe(invalid, {}, 3);
    vi.runAllTimers();
    expect(() => canvas.flush()).toThrow(CANVAS_UNSAVABLE_MESSAGE);

    render.mockClear();
    expect(canvas.discardUnsavable()).toBe(true);
    expect(render).toHaveBeenCalledWith(committed);
    expect(canvas.unsavableElementIds()).toEqual([]);
    expect(canvas.hasPendingEdit).toBe(false);
    expect(canvas.hasUnsavableEdit).toBe(false);
    expect(canvas.flush().revision).toBe(1);
    expect(controller.getSnapshot().document.scene.elements).toEqual(committed);
    // The engine echoes the restored scene back; it must not become a new edit.
    canvas.observe(structuredClone(committed), {}, 4);
    expect(canvas.hasPendingEdit).toBe(false);
  });
  it("commits the rest of the edit once the unsavable element is deleted", () => {
    const { controller, canvas, edit } = setup();
    const elements = edit();
    const culprit = "culprit";
    elements.push({ ...structuredClone(elements[1]), id: culprit, x: NaN });
    canvas.observe(elements, {}, 2);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(canvas.unsavableElementIds()).toEqual([culprit]);
    expect(() => canvas.flush()).toThrow(CANVAS_UNSAVABLE_MESSAGE);
    // What the toast button does: mark the culprit deleted in the engine scene.
    elements[elements.length - 1] = { ...elements[elements.length - 1], isDeleted: true };
    canvas.observe(elements, {}, 3);
    expect(canvas.unsavableElementIds()).toEqual([]);
    const document = canvas.flush();
    expect(document.revision).toBe(1);
    expect(document.scene.elements.some(element => element.id === culprit)).toBe(false);
    expect(document.scene.elements[1].x).toBe(elements[1].x); // the valid move is kept
  });
  it("does not discard valid pending edits or an active gesture", () => {
    const { controller, canvas, edit } = setup();
    canvas.observe(edit(), {});
    expect(canvas.discardUnsavable()).toBe(false);
    expect(canvas.flush().revision).toBe(1);
    const invalid = edit(); invalid[1] = { ...invalid[1], x: NaN };
    canvas.observe(invalid, { cursorButton: "down" });
    expect(canvas.discardUnsavable()).toBe(false);
    expect(controller.getSnapshot().document.revision).toBe(1);
    canvas.reset();
  });
  it("cancels old pending edits on project switch and isolates the baseline from engine mutation", () => {
    vi.useFakeTimers();
    const { controller, canvas, edit, render } = setup();
    render.mock.calls[0][0][1].x = 999;
    canvas.observe(edit(), {});
    canvas.reset();
    const next = createInitialDocument("next");
    controller.replaceDocument(next); canvas.sync();
    vi.runAllTimers();
    expect(controller.getSnapshot().document).toMatchObject({ name: next.name, projectId: next.projectId, revision: 0 });
    expect(canvas.flush().revision).toBe(0);
  });
  it("retains AI additions arriving while a manual edit is pending", () => {
    const { controller, canvas, edit } = setup();
    canvas.observe(edit(), {});
    controller.commitProjectChange("remote addition", draft => {
      draft.scene.elements.push({ ...structuredClone(draft.scene.elements[1]), id: "remote" });
    });
    canvas.sync();
    expect(canvas.flush().scene.elements.some(element => element.id === "remote")).toBe(true);
  });
});
