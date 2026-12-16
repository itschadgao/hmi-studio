// 键盘快捷键弹窗（F42）
// 纯 DOM 操作：只用 createElement / textContent / appendChild，不拼 HTML 字符串、不联网。
// 快捷键数据 SHORTCUT_GROUPS 是唯一来源：使用指南第 7 节按同一份数据渲染表格，
// 第 2 轮 F44 按同一份数据实现按键处理（见任务卡 F42 第 2 节）。

import "./styles/help.css";
import { icon, X } from "./icons";

/** 一条快捷键：keys 里每一项渲染成一个键帽，action 是作用说明 */
export interface ShortcutItem {
  keys: string[];
  action: string;
}

/** 一组快捷键 */
export interface ShortcutGroup {
  group: string;
  items: ShortcutItem[];
}

/**
 * 全部快捷键（按组列出）。
 * 输入框一行以 composer.ts 的实际行为为准：Ctrl + Enter 发送，Enter 换行。
 */
export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    group: "常用",
    items: [
      { keys: ["Ctrl", "N"], action: "受理新工单" },
      { keys: ["Ctrl", ","], action: "设置" },
      { keys: ["F1"], action: "使用指南" },
      { keys: ["Ctrl", "/"], action: "键盘快捷键" },
    ],
  },
  {
    group: "页面",
    items: [
      { keys: ["Ctrl", "1 / 2 / 3"], action: "支持工单 / 知识与速查 / 案例库" },
      { keys: ["Ctrl", "4"], action: "成果复盘" },
    ],
  },
  {
    group: "缩放",
    items: [
      { keys: ["Ctrl", "+"], action: "放大" },
      { keys: ["Ctrl", "−"], action: "缩小" },
      { keys: ["Ctrl", "0"], action: "实际大小" },
    ],
  },
  {
    group: "输入框",
    items: [
      { keys: ["Ctrl", "Enter"], action: "发送" },
      { keys: ["Enter"], action: "换行" },
    ],
  },
  {
    group: "弹窗",
    items: [{ keys: ["Esc"], action: "关闭" }],
  },
];

/** 生成一组键帽（Ctrl + Enter 这种按空格挨着排，不加加号） */
export function buildKeycaps(keys: string[]): HTMLElement {
  const wrap = document.createElement("span");
  wrap.className = "help-keys";
  for (const key of keys) {
    const cap = document.createElement("kbd");
    cap.className = "help-keycap";
    cap.textContent = key;
    wrap.appendChild(cap);
  }
  return wrap;
}

/**
 * 打开键盘快捷键弹窗（约 480 宽），Esc 或点遮罩关闭。
 */
export function openShortcutsDialog(): void {
  // 同时只留一个弹窗（可能和许可证弹窗互相覆盖）
  const opened = document.querySelectorAll<HTMLElement>(".help-dlg-overlay");
  for (const el of Array.from(opened)) {
    el.remove();
  }
  const previousFocus = document.activeElement as HTMLElement | null;

  const overlay = document.createElement("div");
  overlay.className = "help-dlg-overlay";

  const card = document.createElement("div");
  card.className = "help-dlg help-dlg-narrow";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-labelledby", "help-shortcuts-title");

  const head = document.createElement("header");
  head.className = "help-dlg-head";

  const title = document.createElement("h2");
  title.id = "help-shortcuts-title";
  title.className = "help-dlg-title";
  title.textContent = "键盘快捷键";
  head.appendChild(title);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "help-dlg-close";
  closeBtn.setAttribute("aria-label", "关闭");
  closeBtn.title = "关闭（Esc）";
  closeBtn.appendChild(icon(X, 15));
  head.appendChild(closeBtn);
  card.appendChild(head);

  const body = document.createElement("div");
  body.className = "help-dlg-body help-shortcut-body";
  for (const group of SHORTCUT_GROUPS) {
    const groupEl = document.createElement("section");
    groupEl.className = "help-shortcut-group";

    const groupLabel = document.createElement("div");
    groupLabel.className = "help-shortcut-group-label";
    groupLabel.textContent = group.group;
    groupEl.appendChild(groupLabel);

    for (const item of group.items) {
      const row = document.createElement("div");
      row.className = "help-shortcut-row";

      const action = document.createElement("span");
      action.className = "help-shortcut-action";
      action.textContent = item.action;
      row.appendChild(action);

      row.appendChild(buildKeycaps(item.keys));
      groupEl.appendChild(row);
    }
    body.appendChild(groupEl);
  }
  card.appendChild(body);

  const foot = document.createElement("footer");
  foot.className = "help-dlg-foot";
  const footHint = document.createElement("span");
  footHint.className = "help-dlg-hint";
  footHint.textContent = "Esc 关闭";
  foot.appendChild(footHint);
  card.appendChild(foot);

  overlay.appendChild(card);

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  };

  function close(): void {
    window.removeEventListener("keydown", onKeyDown);
    overlay.remove();
    if (previousFocus && previousFocus.isConnected) {
      previousFocus.focus();
    }
  }

  closeBtn.addEventListener("click", close);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) {
      close();
    }
  });
  window.addEventListener("keydown", onKeyDown);

  document.body.appendChild(overlay);
  closeBtn.focus();
}
