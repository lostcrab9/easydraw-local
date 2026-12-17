import type { Dispatch, SetStateAction } from "react";
import easyDrawIconUrl from "../../assets/branding/easydraw-icon.svg";
import { APP_LOCALES, type AppLocale } from "../core/i18n";
import pkg from "../../package.json";

type Translate = (key: string, values?: Record<string, string | number>) => string;

interface Props {
  open: boolean;
  onClose: () => void;
  t: Translate;
  locale: AppLocale;
  setLocale: Dispatch<SetStateAction<AppLocale>>;
}

export function AboutDialog({ open, onClose, t, locale, setLocale }: Props) {
  if (!open) return null;

  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <section className="settings-dialog about-dialog" role="dialog" aria-modal="true" aria-labelledby="about-dialog-title">
        <button className="dialog-close about-dialog__close" onClick={onClose} aria-label={t("关闭关于")}>×</button>
        <header className="about-dialog__identity">
          <img src={easyDrawIconUrl} width={64} height={64} alt="" draggable={false} />
          <h2 id="about-dialog-title">EasyDraw Local</h2>
          <p>{t("版本 {version}", { version: pkg.version })}</p>
        </header>

        <div className="settings-section about-dialog__language">
          <div className="settings-section__copy">
            <h3>{t("界面语言")}</h3>
          </div>
          <div className="language-options about-dialog__policies" role="radiogroup" aria-label={t("语言")}>
            {APP_LOCALES.map((option) => {
              const selected = locale === option.code;
              return (
                <label className={selected ? "language-option is-selected" : "language-option"} key={option.code}>
                  <input
                    type="radio"
                    name="app-locale"
                    value={option.code}
                    checked={selected}
                    onChange={() => setLocale(option.code)}
                  />
                  <span>
                    <strong>{option.nativeLabel}</strong>
                    <small>{t(option.descriptionKey)}</small>
                  </span>
                  <span className="language-option__check" aria-hidden="true">{selected ? "✓" : ""}</span>
                </label>
              );
            })}
          </div>
        </div>

        <footer className="about-dialog__footer">© 2026 EasyDraw</footer>
      </section>
    </div>
  );
}
