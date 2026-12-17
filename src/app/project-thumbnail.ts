import { exportToBlob } from "@easydraw/canvas-engine";
import type { EasyDrawImperativeAPI } from "@easydraw/canvas-engine/types";
import { blobToBase64 } from "../canvas/export-page";

const THUMBNAIL_EDGE = 640;
const SETTLE_DELAY = 1200;
const MIN_INTERVAL = 20_000;

/** Renders the visible canvas as a small JPEG; null when the canvas is empty. */
export async function captureProjectThumbnail(api: EasyDrawImperativeAPI): Promise<string | null> {
  const elements = api.getSceneElements().filter(element => !element.isDeleted);
  if (!elements.length) return null;
  const blob = await exportToBlob({
    elements,
    files: api.getFiles(),
    appState: { exportBackground: true, viewBackgroundColor: api.getAppState().viewBackgroundColor || "#ffffff" },
    maxWidthOrHeight: THUMBNAIL_EDGE,
    exportPadding: 32,
    mimeType: "image/jpeg",
    quality: 0.82,
  });
  return blobToBase64(blob);
}

type Upload = (payload: { projectPath: string; data: string | null }) => Promise<unknown>;

/**
 * Refreshes the recent-projects thumbnail after saves, at most once per interval,
 * so continuous editing never pays for an export on every autosave.
 */
export class ProjectThumbnailScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private projectPath: string | null = null;
  private last = 0;
  constructor(private getApi: () => EasyDrawImperativeAPI | null, private upload: Upload,
    private now: () => number = Date.now) {}

  request(projectPath: string) {
    if (projectPath !== this.projectPath) { this.cancel(); this.projectPath = projectPath; this.last = 0; }
    if (this.timer !== null) return;
    const delay = Math.max(SETTLE_DELAY, this.last + MIN_INTERVAL - this.now());
    this.timer = setTimeout(() => { this.timer = null; void this.capture(projectPath); }, delay);
  }

  cancel() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private async capture(projectPath: string) {
    const api = this.getApi();
    if (!api || projectPath !== this.projectPath) return;
    this.last = this.now();
    try {
      const data = await captureProjectThumbnail(api);
      if (projectPath === this.projectPath) await this.upload({ projectPath, data });
    } catch { /* a missing thumbnail falls back to the placeholder card */ }
  }
}
