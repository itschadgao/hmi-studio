// 应用内提示（Toast）工具（纯 DOM 操作）

import { icon, X } from "./icons";

export type ToastKind = "info" | "success" | "error";

let toastContainer: HTMLDivElement | null = null;

function getToastContainer(): HTMLDivElement {
  if (!toastContainer) {
    toastContainer = document.createElement("div");
    toastContainer.className = "toast-container";
    toastContainer.setAttribute("role", "status");
    toastContainer.setAttribute("aria-live", "polite");
    document.body.appendChild(toastContainer);
  }
  return toastContainer;
}

/**
 * 弹出一条右下角轻提示
 * @param message 提示内容文字（仅通过 textContent 插入）
 * @param kind 类型：info | success | error，默认 info
 */
export function showToast(message: string, kind: ToastKind = "info"): void {
  const container = getToastContainer();

  // 最多同时保留 3 条，超过时移除最早的
  while (container.childElementCount >= 3) {
    const oldest = container.firstElementChild;
    if (oldest) {
      container.removeChild(oldest);
    }
  }

  const toastEl = document.createElement("div");
  toastEl.className = `toast-item toast-${kind}`;

  const textSpan = document.createElement("span");
  textSpan.className = "toast-text";
  textSpan.textContent = message;
  toastEl.appendChild(textSpan);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "btn btn-ghost btn-icon toast-close-btn";
  closeBtn.setAttribute("aria-label", "关闭");
  closeBtn.appendChild(icon(X, 14));

  let timerId: number | null = null;

  const dismiss = () => {
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
    if (toastEl.parentNode === container) {
      container.removeChild(toastEl);
    }
  };

  closeBtn.addEventListener("click", dismiss);
  toastEl.appendChild(closeBtn);

  container.appendChild(toastEl);

  // info / success 4 秒，error 8 秒后自动消失
  const timeoutMs = kind === "error" ? 8000 : 4000;
  timerId = window.setTimeout(dismiss, timeoutMs);
}
