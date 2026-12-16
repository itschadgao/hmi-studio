// 许可证弹窗（F42，D19 菜单“帮助 → 查看许可证”）
// 纯 DOM 操作：只用 createElement / textContent / appendChild，不拼 HTML 字符串、不联网。
// 许可证全文用 Vite 的 ?raw 作为文本导入；文件原样复制，未做任何改动。

import "./styles/help.css";
import lucideText from "./licenses/lucide-LICENSE.txt?raw";
import tauriMitText from "./licenses/tauri-LICENSE-MIT.txt?raw";
import tauriApacheText from "./licenses/tauri-LICENSE-APACHE-2.0.txt?raw";
import { icon, X } from "./icons";

interface LicenseEntry {
  id: string;
  /** 左侧列表里的名字 */
  name: string;
  /** 许可证名称与版本 */
  license: string;
  /** 全文（?raw 导入的原文） */
  text: string;
}

const LICENSES: LicenseEntry[] = [
  {
    id: "lucide",
    name: "Lucide 图标",
    license: "ISC License",
    text: lucideText,
  },
  {
    id: "tauri-mit",
    name: "Tauri（MIT）",
    license: "MIT License",
    text: tauriMitText,
  },
  {
    id: "tauri-apache",
    name: "Tauri（Apache-2.0）",
    license: "Apache License 2.0",
    text: tauriApacheText,
  },
];

/**
 * 打开许可证弹窗：左侧列出组件，右侧用等宽字体显示所选许可证全文。
 * Esc 或点遮罩关闭。
 */
export function openLicensesDialog(): void {
  // 同时只留一个弹窗
  const opened = document.querySelectorAll<HTMLElement>(".help-dlg-overlay");
  for (const el of Array.from(opened)) {
    el.remove();
  }
  const previousFocus = document.activeElement as HTMLElement | null;

  const overlay = document.createElement("div");
  overlay.className = "help-dlg-overlay";

  const card = document.createElement("div");
  card.className = "help-dlg help-dlg-wide";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-labelledby", "help-licenses-title");

  const head = document.createElement("header");
  head.className = "help-dlg-head";

  const title = document.createElement("h2");
  title.id = "help-licenses-title";
  title.className = "help-dlg-title";
  title.textContent = "许可证";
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
  body.className = "help-dlg-body help-license-body";

  // 左列：组件名
  const list = document.createElement("nav");
  list.className = "help-license-list";
  list.setAttribute("aria-label", "组件列表");

  // 右列：许可证全文
  const pane = document.createElement("div");
  pane.className = "help-license-pane";

  const paneHead = document.createElement("div");
  paneHead.className = "help-license-pane-head";
  const paneName = document.createElement("span");
  paneName.className = "help-license-name";
  const paneLicense = document.createElement("span");
  paneLicense.className = "help-license-tag";
  paneHead.append(paneName, paneLicense);
  pane.appendChild(paneHead);

  const pre = document.createElement("pre");
  pre.className = "help-license-text";
  pane.appendChild(pre);

  body.append(list, pane);
  card.appendChild(body);

  const foot = document.createElement("footer");
  foot.className = "help-dlg-foot";
  const footHint = document.createElement("span");
  footHint.className = "help-dlg-hint";
  footHint.textContent = "Esc 关闭";
  foot.appendChild(footHint);
  card.appendChild(foot);

  overlay.appendChild(card);

  const buttons = new Map<string, HTMLButtonElement>();

  function select(entry: LicenseEntry): void {
    for (const [id, btn] of buttons) {
      const isActive = id === entry.id;
      btn.classList.toggle("is-active", isActive);
      if (isActive) {
        btn.setAttribute("aria-current", "true");
      } else {
        btn.removeAttribute("aria-current");
      }
    }
    paneName.textContent = entry.name;
    paneLicense.textContent = entry.license;
    pre.textContent = entry.text;
    pre.scrollTop = 0;
  }

  for (const entry of LICENSES) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "help-license-item";
    btn.textContent = entry.name;
    btn.title = entry.license;
    btn.addEventListener("click", () => {
      select(entry);
    });
    list.appendChild(btn);
    buttons.set(entry.id, btn);
  }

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
  select(LICENSES[0]);
  closeBtn.focus();
}
