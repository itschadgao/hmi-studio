// 统一页面头部组件（D19 / F45）
//
// 会话、项目、资料库、案例库四个页面共用同一个头部：高 52px、左右内边距与页面内容一致、
// 标题衬线 20px 单行省略、副标题 12px 灰色紧跟在标题右侧（不另起一行）、小标签在副标题后、
// 操作按钮靠右，底部一条 1px 细线。工作台没有页面头部，不使用本组件。
//
// 纯 DOM 操作（createElement + textContent），不使用 innerHTML，不加载网络资源。

import "./styles/page-header.css";
import { icon, type IconNode } from "./icons";

/** 列表、检索和统计页面的整宽页头。 */
export function createWorkspaceHeading(title: string, node: IconNode, subtitle?: string): {
  element: HTMLElement;
  titleRow: HTMLElement;
  subtitle: HTMLElement;
  actions: HTMLElement;
} {
  const element = document.createElement("header");
  element.className = "ws-head";
  const badge = document.createElement("span");
  badge.className = "ws-badge";
  badge.setAttribute("aria-hidden", "true");
  badge.append(icon(node, 18));
  const main = document.createElement("div");
  main.className = "ws-head-main";
  const titleRow = document.createElement("div");
  titleRow.className = "ws-title-row";
  const heading = document.createElement("h1");
  heading.textContent = title;
  titleRow.append(heading);
  const description = document.createElement("p");
  description.className = "ws-subtitle";
  description.textContent = subtitle ?? "";
  main.append(titleRow, description);
  const actions = document.createElement("div");
  actions.className = "ws-head-actions";
  element.append(badge, main, actions);
  return { element, titleRow, subtitle: description, actions };
}

export interface PageHeaderOptions {
  /** 标题文字；editableTitle 为 true 时作为输入框的初始值 */
  title: string;
  /** 副标题（版本、说明一行字），没有就不显示 */
  subtitle?: string;
  /** 标题后的小标签（演示、类型、项目等），由调用方建好节点 */
  badges?: HTMLElement[];
  /** 右侧操作按钮，由调用方建好节点（次要按钮样式：图标 + 文字） */
  actions?: HTMLElement[];
  /** 标题可编辑（会话页的会话标题）；此时 titleInput 有值，读写由调用方控制 */
  editableTitle?: boolean;
}

export interface PageHeaderHandle {
  /** 头部根节点（<header class="ph-head">） */
  element: HTMLElement;
  /** 换标题（同时更新悬停提示） */
  setTitle(t: string): void;
  /** 换副标题；传空值则隐藏 */
  setSubtitle(s?: string): void;
  /** 整体换右侧操作按钮 */
  setActions(a: HTMLElement[]): void;
  /** 可编辑标题的输入框（editableTitle 为 false 时是 undefined） */
  titleInput?: HTMLInputElement;
}

/**
 * 创建页面头部
 * @param opts 标题、副标题、标签、操作按钮；editableTitle 时标题渲染成输入框
 */
export function createPageHeader(opts: PageHeaderOptions): PageHeaderHandle {
  const element = document.createElement("header");
  element.className = "ph-head";

  const main = document.createElement("div");
  main.className = "ph-main";

  let titleEl: HTMLElement;
  let titleInput: HTMLInputElement | undefined;

  if (opts.editableTitle === true) {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "ph-title ph-title-input";
    input.spellcheck = false;
    input.value = opts.title;
    input.title = opts.title;
    input.setAttribute("aria-label", "标题");
    // 默认只读：点一下才进入编辑（会话页沿用 F38 的行为）
    input.readOnly = true;
    titleInput = input;
    titleEl = input;
  } else {
    const heading = document.createElement("h1");
    heading.className = "ph-title";
    heading.textContent = opts.title;
    heading.title = opts.title;
    titleEl = heading;
  }

  const subtitleEl = document.createElement("span");
  subtitleEl.className = "ph-subtitle";
  subtitleEl.hidden = true;

  const badgesEl = document.createElement("div");
  badgesEl.className = "ph-badges";

  const actionsEl = document.createElement("div");
  actionsEl.className = "ph-actions";

  main.append(titleEl, subtitleEl, badgesEl);
  element.append(main, actionsEl);

  if (opts.badges !== undefined && opts.badges.length > 0) {
    badgesEl.append(...opts.badges);
  }
  if (opts.actions !== undefined && opts.actions.length > 0) {
    actionsEl.append(...opts.actions);
  }

  function writeSubtitle(value?: string): void {
    const text = value === undefined ? "" : value.trim();
    subtitleEl.textContent = text;
    subtitleEl.hidden = text.length === 0;
  }
  writeSubtitle(opts.subtitle);

  const handle: PageHeaderHandle = {
    element,
    setTitle(t: string): void {
      const text = t;
      if (titleInput) {
        // 正在编辑时不要打断用户输入的内容
        if (titleInput.readOnly) titleInput.value = text;
        titleInput.title = text;
      } else {
        titleEl.textContent = text;
        titleEl.title = text;
      }
    },
    setSubtitle(s?: string): void {
      writeSubtitle(s);
    },
    setActions(a: HTMLElement[]): void {
      actionsEl.replaceChildren(...a);
    },
  };
  if (titleInput) handle.titleInput = titleInput;
  return handle;
}
