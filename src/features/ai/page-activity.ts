import type { EasyDrawElement } from "@easydraw/document-model";
import type { CanvasScope, ProjectDocument } from "../../core/protocol";
import { intersects } from "../../core/canvas-geometry";
import type { EditorRequestPorts } from "./request-ports";

export type AiActivityMode = "reading" | "editing";

export interface AiActivityState {
  mode: AiActivityMode;
  label: string | null;
  pageIds: string[];
}

export interface AiActivityOptions {
  timeoutMs?: number;
  readTimeoutMs?: number;
}

/** Safety fallback when an AI sets hasMore=true and never sends a follow-up batch. */
export const AI_ACTIVITY_TIMEOUT_MS = 180_000;

/** Sliding idle window keeping the lightweight reading indicator alive across read -> think -> write gaps. */
export const AI_READ_ACTIVITY_TIMEOUT_MS = 18_000;

const liveElementsMap = (doc: ProjectDocument) =>
  new Map(doc.scene.elements.filter(e => !e.isDeleted).map(e => [e.id, e]));

const pageIdOf = (element: EasyDrawElement | undefined, liveById: ReadonlyMap<string, EasyDrawElement>) => {
  if (!element) return null;
  const pageId = element.type === "frame" ? element.id : element.frameId;
  return pageId && liveById.get(pageId)?.type === "frame" ? pageId : null;
};

const scopePageIds = (doc: ProjectDocument, scope: CanvasScope): string[] => {
  const liveById = liveElementsMap(doc);
  if (scope.kind === "document") return [];
  if (scope.kind === "container") {
    return liveById.get(scope.id)?.type === "frame" ? [scope.id] : [];
  }
  const pages = new Set<string>();
  if (scope.kind === "elements") {
    for (const id of scope.ids) {
      const pageId = pageIdOf(liveById.get(id), liveById);
      if (pageId) pages.add(pageId);
    }
    return [...pages];
  }
  for (const element of liveById.values()) {
    if (element.type === "frame" && intersects(element, scope.bounds)) {
      pages.add(element.id);
    }
  }
  return [...pages];
};

/**
 * Tracks AI presentation across two modes:
 * - editing (driven by apply_operations.hasMore): warm outer aura + editing pill state with 3-minute safety timeout.
 * - reading (driven by read/inspect calls when not editing): cool subtle reading aura (for scoped pages) +
 *   reading pill state with a short sliding idle timeout. Reads never downgrade or renew an active editing session.
 */
export class AiPageActivityTracker {
  private activePages = new Set<string>();
  private readingPages = new Set<string>();
  private pendingIds: readonly string[] = [];
  private sessionActive = false;
  private finishing = false;
  private readingActive = false;
  private editingLabel: string | null = null;
  private aiMutating = false;
  private timeoutTimer?: ReturnType<typeof setTimeout>;
  private readTimer?: ReturnType<typeof setTimeout>;
  private lastPublishedPages = "";
  private lastPublishedBusy: boolean | null = null;
  private lastPublishedActivity = "";
  private readonly timeoutMs: number;
  private readonly readTimeoutMs: number;
  private stopChanges: () => void;
  private stopPlayback?: () => void;

  constructor(private readonly ports: EditorRequestPorts, options: AiActivityOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? AI_ACTIVITY_TIMEOUT_MS;
    this.readTimeoutMs = options.readTimeoutMs ?? AI_READ_ACTIVITY_TIMEOUT_MS;

    let epoch = ports.controller.getCanvasEpoch();
    let projectId = this.document.projectId;
    let revision = this.document.revision;
    let previousElements = liveElementsMap(this.document);

    this.stopChanges = ports.controller.subscribe(() => {
      const snapshot = ports.controller.getSnapshot();
      const doc = snapshot.document;
      const nextEpoch = ports.controller.getCanvasEpoch();
      const nextProjectId = doc.projectId;
      const nextRevision = doc.revision;
      const currentElements = liveElementsMap(doc);

      if (epoch !== nextEpoch || projectId !== nextProjectId) {
        this.clear();
      } else {
        if (revision !== nextRevision && !this.aiMutating) {
          this.handleHumanEdit(snapshot.lastTransaction, previousElements, currentElements);
        }
        this.refresh();
      }

      epoch = nextEpoch;
      projectId = nextProjectId;
      revision = nextRevision;
      previousElements = currentElements;
    });

    this.stopPlayback = ports.elementReveal?.subscribe(ids => {
      this.pendingIds = ids;
      this.refresh();
    });
  }

  private get document() {
    return this.ports.controller.getSnapshot().document;
  }

  runAiMutation<T>(work: () => T): T {
    this.aiMutating = true;
    try { return work(); }
    finally { this.aiMutating = false; }
  }

  recordRead(doc: ProjectDocument, scope?: CanvasScope | null) {
    if (this.sessionActive || this.finishing) return;
    if (scope) {
      this.readingPages = new Set(scopePageIds(doc, scope));
    }
    this.readingActive = true;
    clearTimeout(this.readTimer);
    this.readTimer = setTimeout(() => {
      this.clearReading();
    }, this.readTimeoutMs);
    this.refresh();
  }

  recordWrite(
    before: ProjectDocument,
    after: ProjectDocument,
    affected: { createdIds: readonly string[]; updatedIds: readonly string[]; deletedIds: readonly string[] },
    hasMore: boolean,
    maintained: ReadonlySet<string> = new Set(),
    label?: string,
  ) {
    this.clearReadingState();
    const beforeById = liveElementsMap(before);
    const afterById = liveElementsMap(after);
    const ids = [...affected.createdIds, ...affected.updatedIds, ...affected.deletedIds];
    for (const id of ids) {
      if (maintained.has(id)) continue;
      const nextPage = pageIdOf(afterById.get(id), afterById);
      if (nextPage) this.activePages.add(nextPage);
      const prevPage = pageIdOf(beforeById.get(id), afterById);
      if (prevPage) this.activePages.add(prevPage);
    }
    const nextLabel = label?.trim() || null;

    if (hasMore) {
      this.sessionActive = true;
      this.finishing = false;
      this.editingLabel = nextLabel ?? this.editingLabel;
      clearTimeout(this.timeoutTimer);
      this.timeoutTimer = setTimeout(() => {
        this.clear();
      }, this.timeoutMs);
    } else {
      this.sessionActive = false;
      clearTimeout(this.timeoutTimer);
      this.timeoutTimer = undefined;
      if (this.pendingIds.length > 0) {
        this.finishing = true;
        this.editingLabel = nextLabel ?? this.editingLabel;
      } else {
        this.finishing = false;
        this.editingLabel = null;
        this.activePages.clear();
      }
    }

    this.refresh();
  }

  clear() {
    clearTimeout(this.timeoutTimer);
    this.timeoutTimer = undefined;
    this.clearReadingState();
    this.sessionActive = false;
    this.finishing = false;
    this.editingLabel = null;
    this.activePages.clear();
    this.publish(true);
  }

  dispose() {
    this.stopChanges();
    this.stopPlayback?.();
    this.clear();
  }

  private clearReadingState() {
    clearTimeout(this.readTimer);
    this.readTimer = undefined;
    this.readingActive = false;
    this.readingPages.clear();
  }

  private clearReading() {
    if (!this.readingActive && this.readingPages.size === 0) return;
    this.clearReadingState();
    this.publish();
  }

  private handleHumanEdit(
    transaction: { createdIds: readonly string[]; updatedIds: readonly string[]; deletedIds: readonly string[] } | null,
    previousElements: ReadonlyMap<string, EasyDrawElement>,
    currentElements: ReadonlyMap<string, EasyDrawElement>,
  ) {
    if (!this.sessionActive && !this.finishing && !this.activePages.size) {
      if (this.readingActive || this.readingPages.size > 0) {
        this.clearReadingState();
      }
      return;
    }
    if (!transaction) {
      this.clear();
      return;
    }
    const hadPages = this.activePages.size > 0;
    const touchedPages = new Set<string>();
    const ids = [...transaction.createdIds, ...transaction.updatedIds, ...transaction.deletedIds];
    for (const id of ids) {
      const nextPage = pageIdOf(currentElements.get(id), currentElements);
      if (nextPage) touchedPages.add(nextPage);
      const prevPage = pageIdOf(previousElements.get(id), previousElements);
      if (prevPage) touchedPages.add(prevPage);
    }
    if (!touchedPages.size) {
      if (!hadPages) this.clear();
      return;
    }
    for (const pageId of touchedPages) this.activePages.delete(pageId);
    if (hadPages && this.activePages.size === 0) {
      this.clear();
    }
  }

  private refresh() {
    const liveById = liveElementsMap(this.document);
    const hadPages = this.activePages.size > 0;
    for (const pageId of [...this.activePages]) {
      if (liveById.get(pageId)?.type !== "frame") this.activePages.delete(pageId);
    }
    for (const pageId of [...this.readingPages]) {
      if (liveById.get(pageId)?.type !== "frame") this.readingPages.delete(pageId);
    }
    if (hadPages && this.activePages.size === 0 && !this.pendingIds.length) {
      // Every tracked page was removed from the canvas.
      clearTimeout(this.timeoutTimer);
      this.timeoutTimer = undefined;
      this.sessionActive = false;
      this.finishing = false;
      this.editingLabel = null;
    }
    if (!this.sessionActive) {
      if (this.finishing && this.pendingIds.length === 0) {
        this.finishing = false;
        this.editingLabel = null;
        this.activePages.clear();
      } else if (!this.finishing) {
        this.editingLabel = null;
        this.activePages.clear();
      }
    }
    this.publish();
  }

  private publish(force = false) {
    const busy = this.sessionActive || this.finishing;
    const pages = busy ? [...this.activePages] : [];
    const pagesSignature = JSON.stringify(pages);
    if (force || pagesSignature !== this.lastPublishedPages) {
      this.lastPublishedPages = pagesSignature;
      this.ports.setActivePages(pages);
    }
    if (force || busy !== this.lastPublishedBusy) {
      this.lastPublishedBusy = busy;
      this.ports.setAiBusy?.(busy);
    }
    const activity: AiActivityState | null = busy
      ? { mode: "editing", label: this.editingLabel, pageIds: pages }
      : this.readingActive
        ? { mode: "reading", label: null, pageIds: [...this.readingPages] }
        : null;
    const activitySignature = JSON.stringify(activity);
    if (force || activitySignature !== this.lastPublishedActivity) {
      this.lastPublishedActivity = activitySignature;
      this.ports.setAiActivity?.(activity);
    }
  }
}
