import type { CSSProperties } from "react";
import { useEffect, useRef } from "react";
import type { ToastAction, ToastTone } from "../types";
import { CloseIcon } from "./icons";
import "./Toast.scss";

// Matches the host notice timing.
const DEFAULT_TOAST_TIMEOUT = 3200;

export const Toast = ({
  message,
  onClose,
  closable = false,
  // To prevent autoclose, pass duration as Infinity
  duration = DEFAULT_TOAST_TIMEOUT,
  style,
  tone = "info",
  action,
}: {
  tone?: ToastTone;
  action?: ToastAction;
  message: string;
  onClose: () => void;
  closable?: boolean;
  duration?: number;
  style?: CSSProperties;
}) => {
  // The parent passes a fresh onClose on every render; keep the timer independent
  // of re-renders so it runs exactly `duration` from when the toast appeared.
  // It does not pause on hover: a toast that appears under a resting cursor
  // (for example right after clicking its button) would otherwise never close.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (duration === Infinity) {
      return;
    }
    const timer = window.setTimeout(() => onCloseRef.current(), duration);
    return () => clearTimeout(timer);
  }, [message, duration]);

  return (
    <div
      className={`Toast Toast--${tone}`}
      role="status"
      style={style}
    >
      <span className="Toast__icon" aria-hidden="true">
        {tone === "success" ? "✓" : tone === "danger" ? "!" : "i"}
      </span>
      <p className="Toast__message">{message}</p>
      {action && (
        <button
          type="button"
          className="Toast__action"
          onClick={() => {
            onClose();
            action.onClick();
          }}
        >
          {action.label}
        </button>
      )}
      {closable && (
        <button
          type="button"
          className="Toast__close"
          aria-label="close"
          onClick={onClose}
        >
          {CloseIcon}
        </button>
      )}
    </div>
  );
};
