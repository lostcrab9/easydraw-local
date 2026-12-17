import { useCallback, useEffect, useState } from "react";
import type { AppLocale } from "../core/i18n";
import type { RecentProject } from "../desktop-api";
import easyDrawIconUrl from "../../assets/branding/easydraw-icon.svg";

type Translate = (key: string, values?: Record<string, string | number>) => string;

interface Props {
  t: Translate;
  locale: AppLocale;
  startupAction: "new-project" | "open-project" | null;
  error: string | null;
  newProject: () => Promise<void>;
  openProject: (projectPath?: string) => Promise<void>;
}

const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 24 * 3600], ["month", 30 * 24 * 3600], ["week", 7 * 24 * 3600],
  ["day", 24 * 3600], ["hour", 3600], ["minute", 60],
];

export function formatOpenedAt(openedAt: string, locale: AppLocale, now = Date.now()) {
  if (Math.abs(new Date(openedAt).getTime() - now) < 60_000) return locale === "en" ? "Just now" : "刚刚";
  const seconds = Math.round((new Date(openedAt).getTime() - now) / 1000);
  if (!Number.isFinite(seconds)) return "";
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  }
  return format.format(seconds < 0 ? -1 : 1, "minute");
}

export function StartScreen({ t, locale, startupAction, error, newProject, openProject }: Props) {
  const desktop = window.easydrawDesktop;
  const [recent, setRecent] = useState<RecentProject[] | null>(null);
  const [openingPath, setOpeningPath] = useState<string | null>(null);
  const refresh = useCallback(() => {
    if (!desktop?.listRecentProjects) { setRecent([]); return; }
    desktop.listRecentProjects().then(setRecent, () => setRecent([]));
  }, [desktop]);
  // Reload after every finished attempt so a failed open shows the file as missing.
  useEffect(() => { if (!startupAction) refresh(); }, [startupAction, refresh]);

  const busy = Boolean(startupAction);
  const openRecent = async (project: RecentProject) => {
    if (busy || !project.exists) return;
    setOpeningPath(project.path);
    try { await openProject(project.path); } finally { setOpeningPath(null); }
  };
  const remove = async (project: RecentProject) => {
    setRecent(items => items?.filter(item => item.path !== project.path) ?? null);
    await desktop?.removeRecentProject(project.path).catch(() => {});
    refresh();
  };
  const clear = async () => {
    setRecent([]);
    await desktop?.clearRecentProjects().catch(() => {});
    refresh();
  };

  return (
    <div className="start-screen">
      <main className="start-content" aria-labelledby="start-title">
        <div className="start-top">
          <div className="start-heading">
            <h1 id="start-title">{t("开始一个项目")}</h1>
            <p>{t("继续最近的项目，或新建、打开其他项目。")}</p>
          </div>
          <div className="start-actions" aria-busy={busy}>
            <button
              className="start-action start-action--primary"
              data-start-action="new-project"
              onClick={() => void newProject()}
              disabled={busy}
            >
              <span>{t("新建项目")}</span>
              <small>{startupAction === "new-project" ? t("正在选择保存位置") : t("创建空白画布并立即保存")}</small>
            </button>
            <button
              className="start-action start-action--secondary"
              data-start-action="open-project"
              onClick={() => void openProject()}
              disabled={busy}
            >
              <span>{t("打开项目")}</span>
              <small>{startupAction === "open-project" && !openingPath ? t("正在选择项目文件") : t("从本地继续编辑已有项目")}</small>
            </button>
          </div>
        </div>
        {error && <p className="start-error" role="alert">{error}</p>}
        <section className="start-recent" aria-labelledby="start-recent-title">
          <div className="start-recent-header">
            <h2 id="start-recent-title">{t("最近打开")}</h2>
            {Boolean(recent?.length) && (
              <button className="start-recent-clear" onClick={() => void clear()} disabled={busy}>{t("清空")}</button>
            )}
          </div>
          {recent && recent.length === 0 && (
            <p className="start-recent-empty">{t("打开或新建的项目会出现在这里，点击即可继续编辑。")}</p>
          )}
          {recent && recent.length > 0 && (
            <ul className="start-recent-grid">
              {recent.map(project => {
                const opening = openingPath === project.path;
                return (
                  <li
                    key={project.path}
                    className={["recent-card", !project.exists && "is-missing", opening && "is-opening"].filter(Boolean).join(" ")}
                  >
                    <button
                      className="recent-card-open"
                      data-recent-project={project.name}
                      onClick={() => void openRecent(project)}
                      disabled={busy || !project.exists}
                      title={project.path}
                      aria-label={project.exists ? t("打开 {name}", { name: project.name }) : t("{name}（文件已移动或删除）", { name: project.name })}
                    >
                      <span className="recent-card-preview">
                        {project.thumbnail
                          ? <img src={project.thumbnail} alt="" draggable={false} />
                          : <img className="recent-card-placeholder" src={easyDrawIconUrl} alt="" draggable={false} />}
                        {opening && <span className="recent-card-status">{t("正在打开…")}</span>}
                      </span>
                      <span className="recent-card-body">
                        <span className="recent-card-name">{project.name}</span>
                        <span className="recent-card-meta">
                          {project.exists
                            ? <><span>{formatOpenedAt(project.openedAt, locale)}</span><span aria-hidden="true"> · </span><span className="recent-card-dir">{project.directory}</span></>
                            : <span>{t("文件已移动或删除")}</span>}
                        </span>
                      </span>
                    </button>
                    <button
                      className="recent-card-remove"
                      onClick={() => void remove(project)}
                      disabled={busy}
                      aria-label={t("从最近列表移除 {name}", { name: project.name })}
                      title={t("从列表移除")}
                    >
                      ×
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        <p className="start-save-note">{t("正式项目会在停止修改 900ms 后自动保存。")}</p>
      </main>
    </div>
  );
}
