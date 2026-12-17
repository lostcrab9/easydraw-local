import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { getPageRadius } from "@easydraw/canvas-engine/editor/renderer/page";
import type { PageElement } from "../core/protocol";
import { translate, type AppLocale } from "../core/i18n";
import type { AiActivityMode } from "../features/ai/page-activity";

export interface CanvasViewportTransform {
  zoom: number;
  scrollX: number;
  scrollY: number;
  offsetLeft: number;
  offsetTop: number;
}

export interface AiActivityPage {
  page: PageElement;
  phase: "active" | "leaving";
  mode: AiActivityMode;
}

interface AiActivityOverlayProps {
  hostRef: RefObject<HTMLDivElement | null>;
  pages: AiActivityPage[];
  viewport: CanvasViewportTransform;
  locale: AppLocale;
}

const EXIT_DURATION_MS = 220;

export function AiActivityOverlay({
  hostRef,
  pages,
  viewport,
  locale,
}: AiActivityOverlayProps) {
  const [hostOrigin, setHostOrigin] = useState({ left: 0, top: 0 });
  const [visiblePages, setVisiblePages] = useState(pages);
  const exitTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const previousPages = useRef(pages);

  // Activity end removes pages from the input immediately. Keep their last
  // geometry briefly so the outer aura can fade smoothly.
  useLayoutEffect(() => {
    const presentIds = new Set(pages.map(({ page }) => page.id));
    for (const { page } of pages) {
      clearTimeout(exitTimers.current.get(page.id));
      exitTimers.current.delete(page.id);
    }
    const removedPages = previousPages.current.filter(({ page }) => !presentIds.has(page.id));
    for (const { page } of removedPages) {
      const timer = setTimeout(() => {
        exitTimers.current.delete(page.id);
        setVisiblePages(current => current.filter(item => item.page.id !== page.id));
      }, EXIT_DURATION_MS);
      exitTimers.current.set(page.id, timer);
    }
    setVisiblePages(current => [
      ...pages,
      ...current.filter(({ page }) => !presentIds.has(page.id))
        .map(item => ({ ...item, phase: "leaving" as const })),
    ]);
    previousPages.current = pages;
  }, [pages]);

  useLayoutEffect(() => () => {
    for (const timer of exitTimers.current.values()) clearTimeout(timer);
    exitTimers.current.clear();
  }, []);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const updateOrigin = () => {
      const bounds = host.getBoundingClientRect();
      setHostOrigin({ left: bounds.left, top: bounds.top });
    };

    updateOrigin();
    const observer = new ResizeObserver(updateOrigin);
    observer.observe(host);
    return () => observer.disconnect();
  }, [hostRef]);

  if (visiblePages.length === 0 || viewport.zoom <= 0) return null;

  const activeEditingNames = pages
    .filter(({ phase, mode }) => phase === "active" && mode === "editing")
    .map(({ page }) => page.name);
  const activeReadingNames = pages
    .filter(({ phase, mode }) => phase === "active" && mode === "reading")
    .map(({ page }) => page.name);

  return (
    <div className="ai-activity-layer">
      {activeEditingNames.length > 0 && (
        <span className="visually-hidden" role="status" aria-live="polite">
          {translate(locale, "AI 正在编辑页面：{pages}", {
            pages: activeEditingNames.join(", "),
          })}
        </span>
      )}
      {activeEditingNames.length === 0 && activeReadingNames.length > 0 && (
        <span className="visually-hidden" role="status" aria-live="polite">
          {translate(locale, "AI 正在阅读页面：{pages}", {
            pages: activeReadingNames.join(", "),
          })}
        </span>
      )}
      {visiblePages.map(({ page, phase, mode }) => {
        const radius = getPageRadius(page, viewport.zoom) * viewport.zoom;
        const style = {
          "--ai-dot-spacing": `${16 * viewport.zoom}px`,
          "--ai-dot-radius": `${viewport.zoom}px`,
          width: page.width * viewport.zoom,
          height: page.height * viewport.zoom,
          borderRadius: radius,
          transform: `translate3d(${(
            (page.x + viewport.scrollX) * viewport.zoom +
            viewport.offsetLeft -
            hostOrigin.left
          ).toFixed(2)}px, ${(
            (page.y + viewport.scrollY) * viewport.zoom +
            viewport.offsetTop -
            hostOrigin.top
          ).toFixed(2)}px, 0)`,
        } satisfies CSSProperties & Record<`--${string}`, string>;

        return (
          <div
            aria-hidden="true"
            className={`ai-activity-overlay ai-activity-overlay--${phase} ai-activity-overlay--${mode}`}
            data-page-id={page.id}
            data-ai-mode={mode}
            key={page.id}
            style={style}
          >
            <span className="ai-activity-beam" />
            <span className="ai-activity-sweep" />
          </div>
        );
      })}
    </div>
  );
}
