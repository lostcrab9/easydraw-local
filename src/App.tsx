import { canvasPath, type TreeOperation } from "./features/canvases/project-tree";
import { CANVAS_CONTENT_FIT, useCanvasUi } from "./canvas/use-canvas-ui";
import { useWorkspaceInteraction } from "./canvas/workspace-interaction";
import { LibrarySidebar } from "./components/LibrarySidebar";
import { IconLibraryPopover } from "./features/assets/IconLibraryPopover";
import { PreferencesDialog } from "./components/PreferencesDialog";
import { AboutDialog } from "./components/AboutDialog";
import { readElementDefaults, saveElementDefaults } from "./features/preferences/element-defaults";
import { McpDialog } from "./components/McpDialog";
import { hasSkillUpdate, SKILL_UPDATE_STORAGE_KEY } from "./core/skill-update";
import { ApplicationMenu } from "./components/ApplicationMenu";
import { ProjectService } from "./app/project-service";
import { ProjectThumbnailScheduler } from "./app/project-thumbnail";
import { StartScreen } from "./components/StartScreen";
import { exportOfflineHtml } from "./features/offline-export/offline-export";
import { desktopOfflineExportIo } from "./features/offline-export/desktop-io";
import { useAssets } from "./features/assets/use-assets";
import { useMaterials } from "./features/materials/use-materials";
import { startAiSession } from "./features/ai/ai-session";
import type { AiActivityState } from "./features/ai/page-activity";
import { AiElementRevealQueue } from "./features/ai/element-reveal-queue";

import type { Notice } from "./app/ports";
import { CANVAS_UNSAVABLE_MESSAGE, CanvasSession } from "./canvas/canvas-session";
import { EditorSession } from "./app/editor-session";

import { isVectorElement } from "./core/element-commands";
import { AboutIcon, EasyDraw, ExportIcon, MainMenu, PreferencesIcon, type ElementDefaults } from "@easydraw/canvas-engine";

import type { EasyDrawImperativeAPI } from "@easydraw/canvas-engine/types";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { createPortal } from "react-dom";
import leftSidebarIcon from "../assets/icons/left-sidebar.svg";
import { CanvasViewportOverlay, CanvasZoomControl } from "./components/CanvasViewportUi";

const NOTICE_TOAST_TONES = {
  neutral: "info",
  warning: "info",
  success: "success",
  danger: "danger",
} as const satisfies Record<Notice["tone"], "info" | "success" | "danger">;

const DEFAULT_TEXT_FONT_FAMILY = 6;

import {
  connectionStateFromRuntime,
  type BridgeConnectionState,
  type McpRuntimeStatus,
  type McpConnectionInfo,
} from "./core/mcp-bridge";

import { createInitialDocument, getPageElements, type DrawableSceneElement } from "./core/protocol";

import {
  LOCALE_STORAGE_KEY,
  getInitialLocale,
  localizeRuntimeMessage,
  translate,
  type AppLocale,
} from "./core/i18n";

import { SceneController } from "./core/scene-controller";

type EasyDrawHotData = {
  controller?: SceneController;
};

const hotData = import.meta.hot?.data as EasyDrawHotData | undefined;
const initialLocale = getInitialLocale();
const controller =
  hotData?.controller ??
  new SceneController(createInitialDocument(undefined, initialLocale));
if (hotData) {
  hotData.controller = controller;
}

const editorSession = new EditorSession(controller);

type SaveState = "saved" | "saving" | "error";
type LeftPanelTab = "canvases" | "materials";
type AppMenuName = "file" | "edit" | "view" | "windows";

const HistoryIcon = ({ direction }: { direction: "undo" | "redo" }) => (
  <svg
    className="history-control__icon"
    viewBox="0 0 20 20"
    fill="none"
    aria-hidden="true"
  >
    <path
      d={
        direction === "undo"
          ? "M7.5 11 4.2 7.7 7.5 4.4M4.2 7.7h8.7a3.5 3.5 0 0 1 0 7H11"
          : "M12.5 11 15.8 7.7 12.5 4.4M15.8 7.7H7.1a3.5 3.5 0 0 0 0 7H9"
      }
    />
  </svg>
);

const connectionLabel: Record<BridgeConnectionState, string> = {
  disabled: "MCP 已关闭",
  connecting: "正在启动本地服务",
  connected: "AI 客户端已连接",
  disconnected: "等待客户端连接",
};
const saveLabel: Record<SaveState, string> = {
  saved: "已保存到本地",
  saving: "正在保存",
  error: "保存失败",
};

export default function App() {
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
  );
  const [api, setApi] = useState<EasyDrawImperativeAPI | null>(null);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const canHandleShortcut = useWorkspaceInteraction(workspaceRef, canvasWrapRef);
  const [locale, setLocale] = useState<AppLocale>(initialLocale);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [elementDefaults, setElementDefaults] = useState(readElementDefaults);
  const updateElementDefaults = useCallback((next: ElementDefaults) => {
    setElementDefaults(next);
    saveElementDefaults(next);
  }, []);
  const t = useCallback(
    (message: string, values?: Record<string, string | number>) =>
      translate(locale, message, values),
    [locale],
  );
  const [connection, setConnection] =
    useState<BridgeConnectionState>("connecting");
  const [mcpRuntime, setMcpRuntime] = useState<McpRuntimeStatus | null>(null);
  const [mcpConnectionInfo, setMcpConnectionInfo] = useState<McpConnectionInfo | null>(null);
  const [mcpLoading, setMcpLoading] = useState(false);
  const [skillUpdateAvailable, setSkillUpdateAvailable] = useState(false);
  const [notice, setNotice] = useState<Notice>({
    tone: "neutral",
    text: "本地画布已就绪",
  });
  const [elementReveal] = useState(() => new AiElementRevealQueue(controller));
  const [canvasSession] = useState(() => new CanvasSession(controller,
    (text) => setNotice({ tone: "danger", text }), elementReveal.finish));
  useEffect(() => elementReveal.connect(ids => api?.setHiddenElementIds(ids)), [elementReveal, api]);
  const [projectService] = useState(() => new ProjectService(editorSession, canvasSession, window.easydrawDesktop, setNotice));
  const { projectPath, saveState, startupResolved, startupAction, startupError } =
    useSyncExternalStore(projectService.subscribe, projectService.getSnapshot);
  useEffect(() => projectService.connect(), [projectService]);
  const apiRef = useRef(api);
  apiRef.current = api;
  const [thumbnails] = useState(() => new ProjectThumbnailScheduler(() => apiRef.current,
    payload => window.easydrawDesktop?.setRecentProjectThumbnail(payload) ?? Promise.resolve()));
  useEffect(() => () => thumbnails.cancel(), [thumbnails]);
  useEffect(() => {
    if (projectPath && saveState === "saved" && api) thumbnails.request(projectPath);
  }, [thumbnails, projectPath, saveState, api]);
  const newProject = () => projectService.create(locale);
  const openProject = () => projectService.open();
  const saveProject = (forceSaveAs = false) => projectService.save(forceSaveAs);
  const exportHtml = async () => {
    if (!window.easydrawDesktop) { setNotice({ tone: "warning", text: t("浏览器预览不支持导出 HTML") }); return; }
    setNotice({ tone: "neutral", text: t("正在导出 HTML…") });
    try {
      const document = await projectService.prepareExportSnapshot();
      const path = projectService.getSnapshot().projectPath;
      const result = await exportOfflineHtml({ document, projectPath: path, locale, io: desktopOfflineExportIo(path) });
      if (!result) { setNotice({ tone: "neutral", text: t("已取消导出") }); return; }
      const name = result.filePath.split(/[\\/]/).pop() ?? result.filePath;
      const folder = result.assetDirectory?.split(/[\\/]/).pop();
      const text = folder
        ? t("已导出 HTML：{name}。图片保存在同目录的「{folder}」文件夹，发送时请一并附上", { name, folder })
        : t("已导出 HTML：{name}", { name });
      setNotice(result.missingBitmaps
        ? { tone: "warning", text: `${text} ${t("{count} 张图片未能复制，导出的页面中会显示为占位图", { count: result.missingBitmaps })}` }
        : { tone: "success", text });
    } catch (error) {
      setNotice({ tone: "danger", text: localizeRuntimeMessage(locale, error) });
    }
  };
  const { selectedIds, select, getSelection, getApi, requestFit, activeCustomCanvasTool, hasPendingEdit, hasUnsavableEdit,
    canvasToolbar, handleCanvasChange, objectsSnapModeEnabled, generateLinkForSelection, handleLinkOpen,
    activateFrameTool, selectCanvasPage, setCanvasZoom, deleteUnsavableElements } =
    useCanvasUi({ editorSession, canvasSession, api, snapshot, t, setNotice, canHandleShortcut });
  // State re-renders on canvas changes; the live getter clears it as soon as the edit commits or is discarded.
  const canvasUnsavable = hasUnsavableEdit && canvasSession.hasUnsavableEdit;
  const activateCanvas = useCallback((id: string) => {
    try { canvasSession.flush(); controller.switchCanvas(id); }
    catch (error) { setNotice({ tone: "warning", text: (error as Error).message }); }
  }, [canvasSession]);
  const operateTree = useCallback((operation: TreeOperation): string | null => {
    try {
      // Renaming or reordering only touches the canvas list, so it need not wait for a
      // pointer press on the canvas — such as the click that blurs the rename input.
      // That edit still commits on pointer-up.
      const listOnly = operation.op === "rename" || operation.op === "move";
      if (!(listOnly && canvasSession.activeGesture)) canvasSession.flush();
      const id = controller.manageTree(operation);
      if (operation.op === "create" && operation.type === "canvas" && id) controller.switchCanvas(id);
      return id;
    } catch (error) { setNotice({ tone: "warning", text: (error as Error).message }); return null; }
  }, [canvasSession]);
  const rightPanelOpen = selectedIds.length > 0;
  const [leftPanelOpen, setLeftPanelOpen] = useState(false);
  const [mcpDialogOpen, setMcpDialogOpen] = useState(false);
  const [leftPanelTab, setLeftPanelTab] =
    useState<LeftPanelTab>("canvases");
  const [openAppMenu, setOpenAppMenu] =
    useState<AppMenuName | null>(null);
  const [aiActivePageIds, setAiActivePageIds] = useState<string[]>([]);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiActivity, setAiActivity] = useState<AiActivityState | null>(null);
  const [retainedAiStatusText, setRetainedAiStatusText] = useState("");
  const [iconLibraryOpen, setIconLibraryOpen] = useState(false);
  useEffect(() => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    document.documentElement.lang = locale;
    void window.easydrawDesktop?.setLocale(locale);
  }, [locale]);

  const pages = getPageElements(snapshot.document);
  const pageById = new Map(pages.map((item) => [item.id, item]));
  const effectiveAiActivity: AiActivityState | null =
    aiActivity ??
    (aiBusy || aiActivePageIds.length > 0
      ? { mode: "editing", label: null, pageIds: aiActivePageIds }
      : null);
  const aiActivityPages = (effectiveAiActivity?.pageIds ?? []).flatMap((id) => {
    const page = pageById.get(id);
    return page
      ? [{ page, phase: "active" as const, mode: effectiveAiActivity!.mode }]
      : [];
  });
  const aiActivityMode =
    connection === "connected" ? (effectiveAiActivity?.mode ?? null) : null;
  const isAiEditing = aiActivityMode === "editing";
  const isAiReading = aiActivityMode === "reading";
  const liveAiStatusText = isAiEditing
    ? t("编辑中")
    : isAiReading
      ? t("阅读中")
      : "";
  useEffect(() => {
    if (liveAiStatusText) setRetainedAiStatusText(liveAiStatusText);
  }, [liveAiStatusText]);
  const aiPillExpanded = isAiEditing || isAiReading;
  const aiPillDisplayText = liveAiStatusText || retainedAiStatusText;
  const selectedPageId =
    pages.find((item) => selectedIds.includes(item.id))?.id ?? null;
  const selectedIconElements = useMemo(() => {
    const selectedIdSet = new Set(selectedIds);
    return snapshot.document.scene.elements.filter(
      (element): element is DrawableSceneElement =>
        isVectorElement(element) && selectedIdSet.has(element.id),
    );
  }, [selectedIds, snapshot.document.scene.elements]);
  const hasIconSelection = selectedIconElements.length > 0;
  const projectFileName =
    projectPath?.split(/[\\/]/).pop() ?? snapshot.document.name;
  const sceneElements = useMemo(
    () =>
      snapshot.document.scene.elements,
    [snapshot.document.assets, snapshot.document.scene.elements],
  );
  useEffect(() => {
    const desktop = window.easydrawDesktop;
    if (!desktop) { setConnection("disabled"); return; }
    if (typeof desktop.setMcpEnabled !== "function" || typeof desktop.getMcpConnectionInfo !== "function") {
      setConnection("disabled");
      setNotice({ tone: "warning", text: "请重启 EasyDraw 以加载新版 MCP 接入功能。" });
      return;
    }
    let disposed = false, observedStatus = false;
    const update = (status: McpRuntimeStatus) => {
      if (disposed) return;
      setMcpRuntime(status);
      setConnection(connectionStateFromRuntime(status));
    };
    const unsubscribe = desktop.onMcpRuntimeStatus(status => { observedStatus = true; update(status); });
    void desktop.getMcpRuntimeStatus().then(status => { if (!observedStatus) update(status); }).catch(() => {
      if (!disposed) setNotice({ tone: "warning", text: "无法读取 MCP 状态，请稍后重试。" });
    });
    void desktop.getMcpConnectionInfo().then(info => {
      if (disposed) return;
      setMcpConnectionInfo(info);
      try {
        if (!info.skillHash) throw new Error("Skill hash unavailable");
        setSkillUpdateAvailable(hasSkillUpdate(info.skillHash, window.localStorage));
      } catch {
        setNotice({ tone: "warning", text: "无法读取 Skills 更新状态，请重启 EasyDraw 后重试。" });
      }
    }).catch(() => {
      if (!disposed) setNotice({ tone: "warning", text: "无法读取 MCP 接入信息，请稍后重试。" });
    });
    return () => { disposed = true; unsubscribe(); };
  }, []);

  const setMcpEnabled = useCallback(async (enabled: boolean) => {
    const desktop = window.easydrawDesktop;
    if (!desktop || mcpLoading) return;
    setMcpLoading(true);
    try {
      const status = await desktop.setMcpEnabled(enabled);
      setMcpRuntime(status);
      setConnection(connectionStateFromRuntime(status));
    } catch {
      // A persistence failure still revokes access. Refresh instead of assuming the old state.
      const status = await desktop.getMcpRuntimeStatus().catch(() => null);
      if (status) { setMcpRuntime(status); setConnection(connectionStateFromRuntime(status)); }
      setNotice({ tone: "danger", text: !enabled && status?.enabled === false
        ? "MCP 已关闭，但开关状态未能保存。下次启动请确认访问状态。"
        : "无法更改 MCP 开关，请稍后重试。" });
    } finally { setMcpLoading(false); }
  }, [mcpLoading]);

  const acknowledgeSkillUpdate = () => {
    if (!mcpConnectionInfo?.skillHash) throw new Error("Skill hash unavailable");
    window.localStorage.setItem(SKILL_UPDATE_STORAGE_KEY, mcpConnectionInfo.skillHash);
    setSkillUpdateAvailable(false);
  };

  const assets = useAssets({ editorSession, canvasSession, api, projectPath, snapshot, selectedIds,
    select, setNotice, iconDefaults: elementDefaults.icon });
  const materials = useMaterials({ editorSession, canvasSession, api, selectedIds, locale,
    select,
    showMaterials: () => setLeftPanelTab("materials"), setNotice });
  const { preloadInsertedAssets, importAsset, handleCanvasPasteCapture } = assets;
  const { materialLibraryItems, handleMaterialLibraryChange } = materials;
  // Host notices use the engine toast, so only one notice is ever on screen
  // and every message looks the same. A notice raised before the canvas
  // mounts shows once the engine is ready.
  useEffect(() => {
    // Any command refused by an uncommittable canvas carries this message, possibly
    // behind a prefix such as "保存失败：", so offer one click to remove the culprit.
    const unsavable = notice.text.includes(CANVAS_UNSAVABLE_MESSAGE);
    api?.setToast({
      message: localizeRuntimeMessage(locale, notice.text),
      tone: NOTICE_TOAST_TONES[notice.tone],
      ...(unsavable && {
        duration: 5000,
        action: { label: t("删除异常元素"), onClick: deleteUnsavableElements },
      }),
    });
    // Locale is left out on purpose: switching language must not replay the last notice.
  }, [api, notice]);

  useEffect(() => {
    const closeMenu = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        setOpenAppMenu(null);
        setMcpDialogOpen(false);
        setIconLibraryOpen(false);
        setAboutOpen(false);
      }
    };
    window.addEventListener("keydown", closeMenu);
    return () => window.removeEventListener("keydown", closeMenu);
  }, []);

  useEffect(() => editorSession.subscribe(() => {
    setAiActivePageIds([]); setAiBusy(false); setAiActivity(null);
  }), []);
  useEffect(() => {
    const desktop = window.easydrawDesktop;
    if (!desktop || typeof desktop.setMcpEnabled !== "function") { setConnection("disabled"); return; }
    const start = () => startAiSession(editorSession, {
      desktop,
      getApi,
      getProjectPath: () => projectService.getSnapshot().projectPath,
      isReady: () => projectService.getSnapshot().startupResolved,
      getSelection,
      setSelection: select,
      requestFit,
      flush: canvasSession.flush,
      elementReveal,
      getSaveState: () => projectService.getSnapshot().saveState,
      notify: setNotice,
      preloadAssets: preloadInsertedAssets,
      setConnection, setActivePages: setAiActivePageIds, setAiBusy, setAiActivity,
    });
    let stop = start();
    const unsubscribe = editorSession.subscribe(() => { stop?.(); stop = start(); });
    return () => { unsubscribe(); stop?.(); };
  }, [canvasSession, elementReveal, preloadInsertedAssets]);

  useEffect(() => {
    const handleShortcuts = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !canHandleShortcut(event)) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "z") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.shiftKey) redo();
        else undo();
      }
      if (key === "s") {
        event.preventDefault();
        if (startupResolved) {
          void saveProject(event.shiftKey);
        }
      }
      if (key === "o") {
        event.preventDefault();
        void openProject();
      }
      if (key === "n") {
        event.preventDefault();
        void newProject();
      }
    };
    window.addEventListener("keydown", handleShortcuts, true);
    return () => window.removeEventListener("keydown", handleShortcuts, true);
  });

  useEffect(() => {
    const desktop = window.easydrawDesktop;
    if (!desktop) return;
    return desktop.onMenuCommand((command) => {
      if (command === "new-project") {
        void newProject();
      } else if (command === "open-project") {
        void openProject();
      } else if (command === "save-project") {
        void saveProject();
      } else if (command === "save-project-as") {
        void saveProject(true);
      }
    });
  });

  useEffect(() => window.easydrawDesktop?.onOpenProjectFile(projectPath => {
    void projectService.open(projectPath);
  }), [projectService]);

  const undo = () => {
    try { canvasSession.flush(); } catch (error) {
      // An edit that can never be committed would otherwise block undo itself.
      if (canvasSession.discardUnsavable()) { setNotice({ tone: "neutral", text: "已撤销到上次保存" }); return; }
      setNotice({ tone: "warning", text: (error as Error).message }); return;
    }
    elementReveal.finish();
    setNotice(
      controller.undo()
        ? { tone: "neutral", text: `${canvasPath(controller.getSnapshot().document.tree, controller.getSnapshot().document.activeCanvasId)} / ${controller.getSnapshot().lastTransaction?.label}` }
        : { tone: "warning", text: "没有可撤销的事务" },
    );
  };
  const redo = () => {
    try { canvasSession.flush(); } catch (error) { setNotice({ tone: "warning", text: (error as Error).message }); return; }
    elementReveal.finish();
    setNotice(
      controller.redo()
        ? { tone: "neutral", text: `${canvasPath(controller.getSnapshot().document.tree, controller.getSnapshot().document.activeCanvasId)} / ${controller.getSnapshot().lastTransaction?.label}` }
        : { tone: "warning", text: "没有可重做的事务" },
    );

  };

  const startupScreen = (
    <StartScreen
      t={t}
      locale={locale}
      startupAction={startupAction}
      error={startupError && localizeRuntimeMessage(locale, startupError)}
      newProject={newProject}
      openProject={projectPath => projectService.open(projectPath)}
    />
  );

  const redesignedApp = (
    <div
      ref={workspaceRef}
      className={[
        "app-shell",
        window.easydrawDesktop ? "is-desktop-shell" : "is-web-shell",
        leftPanelOpen ? "is-left-open" : "is-left-closed",
        rightPanelOpen ? "is-right-open" : "is-right-closed",
        selectedIds.length > 0 ? "has-selection" : "has-no-selection",
        hasIconSelection ? "has-icon-selection" : "",
      ].join(" ")}
    >
      <ApplicationMenu {...{ t, openAppMenu, setOpenAppMenu, newProject, openProject, saveProject, undo, redo, leftPanelOpen, setLeftPanelOpen, setCanvasZoom }} snapshot={{ ...snapshot, canUndo: snapshot.canUndo || (hasPendingEdit && canvasSession.hasPendingEdit) }} />

      <main className="workspace">
        <div
          className="canvas-wrap"
          aria-label={t("EasyDraw 画布")}
          ref={canvasWrapRef}
          onPointerDownCapture={elementReveal.finish}
          onKeyDownCapture={elementReveal.finish}
          onPasteCapture={event => { elementReveal.finish(); handleCanvasPasteCapture(event); }}
        >
          <EasyDraw
            shouldHandleKeyboardEvent={canHandleShortcut}
            elementDefaults={elementDefaults}
            viewModeEnabled={!snapshot.document.activeCanvasId}
            documentHistory={{ undo, redo, canUndo: (snapshot.canUndo || (hasPendingEdit && canvasSession.hasPendingEdit)), canRedo: snapshot.canRedo }}
            canvasAPI={setApi}
            initialData={{
              elements: sceneElements,
              fitToContent: CANVAS_CONTENT_FIT,
              libraryItems: materialLibraryItems,
              appState: {
                viewBackgroundColor: "#eef0f3",
                currentItemRoughness: 0,
                currentItemStrokeStyle: "solid",
                currentItemFillStyle: "solid",
                currentItemFontFamily: DEFAULT_TEXT_FONT_FAMILY,
                gridSize: 8,
                objectsSnapModeEnabled,
              },
            }}
            onChange={handleCanvasChange}
            generateLinkForSelection={generateLinkForSelection}
            onLinkOpen={handleLinkOpen}
            onLibraryChange={handleMaterialLibraryChange}
            gridModeEnabled={false}
            zenModeEnabled={false}
            theme="light"
            langCode={locale}
            UIOptions={{
              tools: { image: false },
              canvasActions: {
                loadScene: false,
                saveToActiveFile: false,
                export: false,
                toggleTheme: false,
              },
            }}
          >
            <MainMenu>
              <MainMenu.Item icon={PreferencesIcon} onSelect={() => setPreferencesOpen(true)} data-testid="main-menu-preferences">
                {t("偏好设置…")}
              </MainMenu.Item>
              <MainMenu.DefaultItems.SaveAsImage />
              {window.easydrawDesktop && (
                <MainMenu.Item icon={ExportIcon} onSelect={() => void exportHtml()} data-testid="main-menu-export-html">
                  {t("导出为 HTML…")}
                </MainMenu.Item>
              )}
              <MainMenu.DefaultItems.Help />
              <MainMenu.Item icon={AboutIcon} onSelect={() => setAboutOpen(true)} data-testid="main-menu-about">
                {t("关于 EasyDraw…")}
              </MainMenu.Item>
              <MainMenu.DefaultItems.ClearCanvas />
              <MainMenu.Separator />
              <MainMenu.DefaultItems.ChangeCanvasBackground />
            </MainMenu>
          </EasyDraw>

          {!snapshot.document.activeCanvasId && <div className="canvas-empty"><p>{t("新建画布，开始绘制")}</p><button onClick={() => operateTree({ op: "create", type: "canvas", parentId: null })}>＋ {t("新建画布")}</button></div>}

          <CanvasViewportOverlay
            api={api}
            key={`${snapshot.document.projectId}:${snapshot.document.activeCanvasId}`}
            hostRef={canvasWrapRef}
            pages={aiActivityPages}
            locale={locale}
          />

          <div className="canvas-top-left">
            <button
              className="canvas-control"
              onClick={() => setLeftPanelOpen((current) => !current)}
              aria-label={t(leftPanelOpen ? "收起左侧边栏" : "展开左侧边栏")}
              aria-pressed={leftPanelOpen}
              title={t(leftPanelOpen ? "收起左侧边栏" : "展开左侧边栏")}
            >
              <img
                className="canvas-control__icon"
                src={leftSidebarIcon}
                alt=""
                aria-hidden="true"
                draggable={false}
              />
            </button>
            <span className="native-menu-space" aria-hidden="true" />
            <span className="project-file" title={projectFileName}>
              {/* Disk writes can all succeed while an unsavable canvas edit keeps every later change off disk. */}
              <span
                className={`save-indicator save-indicator--${canvasUnsavable ? "error" : saveState}`}
                aria-label={t(canvasUnsavable ? "有无法保存的元素" : saveLabel[saveState])}
                title={canvasUnsavable ? t("有无法保存的元素") : undefined}
              />
              {projectFileName}
            </span>
            <div className="history-control" aria-label={t("撤销与重做")}>
              <button
                className="canvas-control"
                onClick={undo}
                disabled={!(snapshot.canUndo || (hasPendingEdit && canvasSession.hasPendingEdit))}
                aria-label={t("撤销")}
                title={t("撤销")}
              >
                <HistoryIcon direction="undo" />
              </button>
              <button
                className="canvas-control"
                onClick={redo}
                disabled={!snapshot.canRedo}
                aria-label={t("重做")}
                title={t("重做")}
              >
                <HistoryIcon direction="redo" />
              </button>
            </div>
          </div>

          <div className="canvas-top-right">
            <button
              className={[
                "mcp-status-control",
                `mcp-status-control--${connection}`,
                aiPillExpanded ? "mcp-status-control--expanded" : "",
                isAiReading ? "mcp-status-control--reading" : "",
                isAiEditing ? "mcp-status-control--busy mcp-status-control--editing" : "",
              ].filter(Boolean).join(" ")}
              data-ai-mode={aiActivityMode ?? "idle"}
              onClick={() => setMcpDialogOpen(true)}
              aria-label={t("打开 AI 设置")}
              aria-haspopup="dialog"
              aria-expanded={mcpDialogOpen}
              title={liveAiStatusText ? `${t(connectionLabel[connection])} · ${liveAiStatusText}` : t(connectionLabel[connection])}
            >
              <span
                className={`connection-dot connection-dot--${connection}`}
                aria-hidden="true"
              />
              <span className="mcp-status-control__title">AI</span>
              <span className="mcp-status-control__detail" aria-hidden={!aiPillExpanded}>
                <span className="mcp-status-control__detail-inner">
                  <span className="mcp-status-control__divider" aria-hidden="true" />
                  <span className="mcp-status-control__label">{aiPillDisplayText}</span>
                </span>
              </span>
            </button>
            <CanvasZoomControl {...{ api, setCanvasZoom, t }} />
          </div>

      <LibrarySidebar {...{ leftPanelOpen, leftPanelTab, setLeftPanelTab, t, snapshot, activateCanvas, operateTree, materials }} />

          {canvasToolbar &&
            createPortal(
              <>
                <label
                  className="ToolIcon Shape easydraw-frame-tool"
                  title={t("页面容器（Frame）— F")}
                >
                  <input
                    id="easydraw-toolbar-frame"
                    className="ToolIcon_type_radio ToolIcon_size_medium"
                    type="radio"
                    name="editor-current-shape"
                    aria-label={t("页面容器（Frame）")}
                    aria-keyshortcuts="F"
                    data-testid="toolbar-frame"
                    checked={activeCustomCanvasTool === "frame"}
                    onChange={activateFrameTool}
                  />
                  <div className="ToolIcon__icon">
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      fill="none"
                      strokeWidth="1.5"
                      stroke="currentColor"
                    >
                      <path d="M6 3v18M18 3v18M3 6h18M3 18h18" />
                    </svg>
                    <span className="ToolIcon__keybinding">F</span>
                  </div>
                </label>
                <button
                  className="ToolIcon Shape easydraw-image-tool"
                  title={t("插入图片")}
                  aria-label={t("插入图片")}
                  onClick={() => void importAsset()}
                >
                  <span className="ToolIcon__icon">
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      fill="none"
                      strokeWidth="1.5"
                      stroke="currentColor"
                    >
                      <rect x="3" y="4" width="18" height="16" rx="2" />
                      <circle cx="8.5" cy="9" r="1.5" />
                      <path d="m4 17 5-5 4 4 2-2 5 5" />
                    </svg>
                  </span>
                </button>
                <IconLibraryPopover
                  open={iconLibraryOpen}
                  onOpenChange={setIconLibraryOpen}
                  t={t}
                  locale={locale}
                  assets={assets}
                />
              </>,
              canvasToolbar,
            )}

        </div>
      </main>

      {mcpDialogOpen && <McpDialog {...{ mcpDialogOpen, setMcpDialogOpen, t, mcpRuntime, mcpConnectionInfo, mcpLoading, setMcpEnabled, skillUpdateAvailable, acknowledgeSkillUpdate }} />}

      <AboutDialog open={aboutOpen} onClose={() => setAboutOpen(false)} t={t} locale={locale} setLocale={setLocale} />
      <PreferencesDialog open={preferencesOpen} onClose={() => setPreferencesOpen(false)} t={t}
        defaults={elementDefaults} onChange={updateElementDefaults} />

    </div>
  );

  if (window.easydrawDesktop && !startupResolved) return startupScreen;
  return redesignedApp;
}
