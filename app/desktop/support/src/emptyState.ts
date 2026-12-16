// 统一空状态组件（D19 / F45）
//
// 居中一列：40px 浅色图标、15px 标题、13px 灰色说明、可选的一步操作按钮。
// 资料库、案例库、项目页、会话页共用；文字由调用方给，组件不改文案。
// 纯 DOM 操作，不使用 innerHTML，不加载网络资源。

import "./styles/polish.css";

import { BookOpen, Database, FileX, FolderOpen, Inbox, Package, SearchX, type IconNode } from './lucide';
import { icon } from "./icons";

/**
 * 允许的图标名（lucide 名 → 图标节点）。
 * 只做静态映射，不动态导入整个图标库，避免把 lucide 全量打进包里（D10）。
 * 传了表里没有的名字时退回 inbox。
 */
const EMPTY_ICONS: Record<string, IconNode> = {
  inbox: Inbox,
  package: Package,
  "folder-open": FolderOpen,
  "file-x": FileX,
  "search-x": SearchX,
  database: Database,
  "book-open": BookOpen,
};

export interface EmptyStateOptions {
  /** lucide 图标名（见 EMPTY_ICONS），默认 inbox */
  icon?: string;
  /** 一句说明（标题） */
  title: string;
  /** 补充说明，可不给 */
  description?: string;
  /** 可点的下一步 */
  action?: { label: string; onClick: () => void };
}

/**
 * 创建空状态
 * @param opts 图标名、标题、说明、可选按钮
 */
export function createEmptyState(opts: EmptyStateOptions): HTMLElement {
  const root = document.createElement("div");
  root.className = "es-root";

  const iconBox = document.createElement("div");
  iconBox.className = "es-icon";
  const node = opts.icon === undefined ? undefined : EMPTY_ICONS[opts.icon];
  iconBox.appendChild(icon(node ?? Inbox, 40));
  root.appendChild(iconBox);

  const titleEl = document.createElement("div");
  titleEl.className = "es-title";
  titleEl.textContent = opts.title;
  root.appendChild(titleEl);

  const description = opts.description === undefined ? "" : opts.description.trim();
  if (description.length > 0) {
    const descEl = document.createElement("p");
    descEl.className = "es-desc";
    descEl.textContent = description;
    root.appendChild(descEl);
  }

  if (opts.action !== undefined) {
    const action = opts.action;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn es-action";
    btn.textContent = action.label;
    btn.addEventListener("click", () => action.onClick());
    root.appendChild(btn);
  }

  return root;
}
