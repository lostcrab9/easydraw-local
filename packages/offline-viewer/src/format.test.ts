import { describe, expect, it } from "vitest";
import {
  OFFLINE_BITMAP_FILE_NAME,
  OFFLINE_HTML_FORMAT,
  OFFLINE_HTML_VERSION,
  OfflinePayloadError,
  decodeOfflinePayload,
  encodeOfflinePayload,
  type OfflinePayload,
} from "./format";

const payload = (): OfflinePayload => ({
  format: OFFLINE_HTML_FORMAT, version: OFFLINE_HTML_VERSION, locale: "zh-CN", name: "项目 <script>", projectId: "project_1",
  exportedAt: "2026-11-18T00:00:00.000Z", activeCanvasId: "c1",
  canvases: [{ id: "c1", name: "画布", elements: [{ id: "a", text: "</script><!-- 你好" }] }],
  assets: { icon: { kind: "svg", mimeType: "image/svg+xml", svg: "<svg/>", created: 1 } },
  fonts: [],
});

describe("offline payload encoding", () => {
  it("round-trips through base64 deflate without characters that could end the script element", async () => {
    const encoded = await encodeOfflinePayload(payload());
    expect(encoded).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(await decodeOfflinePayload(encoded)).toEqual(payload());
  });

  it("rejects corrupt data and other versions", async () => {
    await expect(decodeOfflinePayload("not base64!")).rejects.toMatchObject({ code: "DATA_CORRUPT" });
    await expect(decodeOfflinePayload(btoa("plain text"))).rejects.toBeInstanceOf(OfflinePayloadError);
    const future = await encodeOfflinePayload({ ...payload(), version: 2 as never });
    await expect(decodeOfflinePayload(future)).rejects.toMatchObject({ code: "UNSUPPORTED_VERSION" });
  });

  it("only accepts content-addressed bitmap file names", () => {
    expect(OFFLINE_BITMAP_FILE_NAME.test(`${"a".repeat(64)}.png`)).toBe(true);
    for (const name of ["../x.png", `${"a".repeat(64)}.svg`, `${"A".repeat(64)}.png`, `${"a".repeat(64)}.png/..`]) {
      expect(OFFLINE_BITMAP_FILE_NAME.test(name), name).toBe(false);
    }
  });
});
