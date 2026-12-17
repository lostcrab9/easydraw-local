import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@easydraw/canvas-engine", () => ({ exportToBlob: vi.fn(async () => new Blob(["jpg"])) }));
vi.mock("../canvas/export-page", () => ({ blobToBase64: async () => "/9j/" }));
import { ProjectThumbnailScheduler } from "./project-thumbnail";

afterEach(() => { vi.useRealTimers(); });
const fakeApi = (elements: unknown[]) => ({
  getSceneElements: () => elements, getFiles: () => ({}), getAppState: () => ({ viewBackgroundColor: "#fff" }),
}) as never;

describe("project thumbnail scheduler", () => {
  it("throttles captures while editing and resets for another project", async () => {
    vi.useFakeTimers();
    const upload = vi.fn(async () => true);
    const scheduler = new ProjectThumbnailScheduler(() => fakeApi([{ id: "a", isDeleted: false }]), upload, () => Date.now());
    scheduler.request("/a.edw");
    await vi.advanceTimersByTimeAsync(1300);
    expect(upload).toHaveBeenCalledTimes(1);
    scheduler.request("/a.edw");
    await vi.advanceTimersByTimeAsync(5000);
    expect(upload).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(upload).toHaveBeenCalledTimes(2);
    scheduler.request("/b.edw");
    await vi.advanceTimersByTimeAsync(1300);
    expect(upload).toHaveBeenLastCalledWith(expect.objectContaining({ projectPath: "/b.edw" }));
  });

  it("clears the thumbnail of an empty canvas", async () => {
    vi.useFakeTimers();
    const upload = vi.fn(async () => true);
    new ProjectThumbnailScheduler(() => fakeApi([]), upload).request("/empty.edw");
    await vi.advanceTimersByTimeAsync(1300);
    expect(upload).toHaveBeenCalledWith({ projectPath: "/empty.edw", data: null });
  });
});
