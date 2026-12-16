import { draftChanged } from "./host";
// 现场档案：受理此现场问题、设备台账、项目会话和默认条件。
// 数据只来自本机用户数据库（listProjects / listSessions / updateProject）和当前资源包，
// 型号下拉的候选只来自资源包的 product_series，不由前端补写或推测。
// 纯 DOM 操作（createElement + textContent），删除用应用内确认框，不用 innerHTML / 原生弹窗，不加载网络资源。
// 装配（路由、左栏）在第 3 轮 F32 的 shell.ts / main.ts 里做。

import "./styles/project.css";

import {
  createProject,
  deleteProject,
  getCurrentPack,
  getSettings,
  listProjects,
  listSessions,
  setSetting,
  updateProject,
} from "./api";
import type { TicketPrefill } from "./ticketIntake";
import {
  BookOpen,
  Ellipsis,
  Folder,
  FolderArchive,
  LoaderCircle,
  Pencil,
  PenLine,
  Plus,
  Trash,
  Wrench,
} from './lucide';
import { Check, X, icon, type IconNode } from "./icons";
import { formatFeedbackTime, localIsoNow } from "./time";
import { PackInfoDto, Project, SessionKind, SessionSummary } from "./types";
import { showToast } from "./ui";
import { createEmptyState } from "./emptyState";
import { createSelectMenu, type SelectMenuHandle, type SelectOption } from "./selectMenu";

// ==================== 对外接口 ====================

export interface ProjectPageOptions {
  onNewTicket: (prefill: TicketPrefill) => void;
  /** 点开现场记录 */
  onOpenSession: (sessionId: number) => void;
  /** 改名、改默认条件、改备注后调用（外壳刷新左栏的项目和会话列表） */
  onProjectChanged: () => void;
  /** 项目被删除后调用（外壳切回工作台；现场记录移到“未归入项目”） */
  onProjectDeleted: (projectId: number) => void;
}

export interface ProjectPageHandle {
  element: HTMLElement;
  /** 打开某个项目：重新读项目和它的会话 */
  open(projectId: number): Promise<void>;
  /** 外壳打开或关闭资源包后调用（null 表示没有打开） */
  updatePack(pack: PackInfoDto | null): void;
}

/** 一个项目最多显示多少个会话 */
const SESSION_LIMIT = 100;
/** 备注 / 客户现场停止输入多久后自动保存 */
const AUTOSAVE_DELAY_MS = 1000;

/** 负载类型：与输入框组件、故障排查页的取值保持一致 */
const LOAD_TYPE_OPTIONS = ["风机水泵", "传送带", "提升起重", "其他"];

/** 会话类型的图标和短名（图标用 lucide，不用 emoji） */
const KIND_META: Record<SessionKind, { label: string; node: IconNode }> = {
  troubleshoot: { label: "排查故障", node: Wrench },
  lookup: { label: "查资料", node: BookOpen },
  report: { label: "服务报告", node: PenLine },
  case: { label: "整理案例", node: FolderArchive },
};

/** 取会话类型的图标和短名：遇到库里不认识的类型时原样显示，不让列表崩掉 */
function kindMeta(kind: SessionKind): { label: string; node: IconNode } {
  return KIND_META[kind] ?? { label: String(kind), node: Wrench };
}

/** 自动保存归属哪一块（用来只更新那一块的"已保存"提示） */
type SaveScope = "notes" | "defaults";

type SaveState = "idle" | "saving" | "saved" | "error";

/** 只改其中几项，其余沿用当前值 */
interface ProjectPatch {
  name?: string;
  model?: string | null;
  load_type?: string | null;
  site?: string | null;
  notes?: string;
}

// ==================== 工具 ====================

function div(className: string): HTMLElement {
  const el = document.createElement("div");
  el.className = className;
  return el;
}

function span(className: string): HTMLElement {
  const el = document.createElement("span");
  el.className = className;
  return el;
}

/** 去掉首尾空白；空串当没填（存 null，不存空字符串） */
function emptyToNull(value: string): string | null {
  const text = value.trim();
  return text.length === 0 ? null : text;
}

/**
 * 下拉候选：第一项是"（不设默认）"，后面是候选。
 * 当前值不在候选里时也补上（换过资源包也不会把已存的值悄悄改掉）。
 * F47：原生 <select> 换成自绘下拉后，这里只负责算候选，不再直接操作 DOM。
 */
function buildSelectOptions(values: string[], current: string | null): SelectOption[] {
  const list: SelectOption[] = [{ value: "", label: "（不设默认）" }];
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    list.push({ value, label: value });
  }
  if (current !== null && current.length > 0 && !seen.has(current)) {
    list.push({ value: current, label: `${current}（资源包里没有）` });
  }
  return list;
}

/**
 * 删除前要不要弹确认：设置里 ui.confirm_delete 为 off 时直接删（D19 / F45）。
 * 读不到设置时按"要确认"处理，避免误删。
 */
async function shouldConfirmDelete(): Promise<boolean> {
  try {
    const settings = await getSettings("ui.confirm_delete");
    return settings["ui.confirm_delete"] !== "off";
  } catch {
    return true;
  }
}

/** 应用内确认框（替代浏览器 confirm）：确认返回 true */
function confirmDialog(opts: {
  title: string;
  message: string;
  confirmText: string;
  danger?: boolean;
}): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    document.querySelectorAll(".project-confirm-overlay").forEach((node) => node.remove());

    const overlay = div("project-confirm-overlay");
    const card = document.createElement("div");
    card.className = "project-confirm-card";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");

    const titleEl = document.createElement("h2");
    titleEl.className = "project-confirm-title";
    titleEl.textContent = opts.title;

    const messageEl = document.createElement("p");
    messageEl.className = "project-confirm-message";
    messageEl.textContent = opts.message;

    const actions = div("project-confirm-actions");
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn";
    cancelBtn.textContent = "取消";
    const okBtn = document.createElement("button");
    okBtn.type = "button";
    okBtn.className = opts.danger ? "btn project-btn-danger" : "btn btn-primary";
    okBtn.textContent = opts.confirmText;
    actions.append(cancelBtn, okBtn);

    card.append(titleEl, messageEl, actions);
    overlay.appendChild(card);
    document.body.appendChild(overlay);

    const prevFocus = document.activeElement as HTMLElement | null;

    const finish = (value: boolean): void => {
      window.removeEventListener("keydown", onKeyDown);
      overlay.remove();
      if (prevFocus && typeof prevFocus.focus === "function") prevFocus.focus();
      resolve(value);
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      }
    };

    cancelBtn.addEventListener("click", () => finish(false));
    okBtn.addEventListener("click", () => finish(true));
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) finish(false);
    });
    window.addEventListener("keydown", onKeyDown);
    cancelBtn.focus();
  });
}

// ==================== 新建 / 编辑现场档案对话框 ====================

/**
 * 新建或编辑现场档案的对话框（外壳的"项目 ＋"按钮也用它）
 * @param opts project 有值时是编辑，没有时是新建；保存成功后回调保存后的项目
 */
export function openProjectDialog(opts: {
  project?: Project;
  onSaved: (p: Project) => void;
}): void {
  document.querySelectorAll(".project-dialog-overlay").forEach((node) => node.remove());

  const editing = opts.project !== undefined;
  let busy = false;

  const overlay = div("project-dialog-overlay");
  const card = document.createElement("div");
  card.className = "project-dialog-card";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-label", editing ? "编辑现场档案" : "新建现场档案");

  // ---- 顶栏 ----
  const header = div("project-dialog-header");
  const titleEl = document.createElement("h2");
  titleEl.className = "project-dialog-title";
  titleEl.textContent = editing ? "编辑现场档案" : "新建现场档案";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "btn btn-ghost btn-icon";
  closeBtn.title = "关闭 (Esc)";
  closeBtn.setAttribute("aria-label", "关闭");
  closeBtn.appendChild(icon(X, 16));
  header.append(titleEl, closeBtn);

  // ---- 表单 ----
  const body = div("project-dialog-body");

  const errorEl = div("project-dialog-error");
  errorEl.hidden = true;

  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.className = "input project-dialog-input";
  nameInput.spellcheck = false;
  nameInput.placeholder = "例如：某厂行车改造";
  nameInput.value = opts.project ? opts.project.name : "";

  // 型号：候选来自当前资源包，读到之前先显示"正在读取资源包…"并禁用
  let modelValue = opts.project && opts.project.model ? opts.project.model : "";
  let modelReady = false;
  const modelMenu: SelectMenuHandle = createSelectMenu({
    options: [{ value: "", label: "（正在读取资源包…）" }],
    value: modelValue,
    width: "full",
    ariaLabel: "型号",
    onChange: (v) => {
      modelValue = v;
    },
  });
  modelMenu.setDisabled(true);

  let loadValue = opts.project && opts.project.load_type ? opts.project.load_type : "";
  const loadMenu: SelectMenuHandle = createSelectMenu({
    options: buildSelectOptions(LOAD_TYPE_OPTIONS, loadValue),
    value: loadValue,
    width: "full",
    ariaLabel: "负载类型",
    onChange: (v) => {
      loadValue = v;
    },
  });

  const siteInput = document.createElement("input");
  siteInput.type = "text";
  siteInput.className = "input project-dialog-input";
  siteInput.spellcheck = false;
  siteInput.placeholder = "客户名称或现场，例如：某厂 2 号车间";
  siteInput.value = opts.project && opts.project.site ? opts.project.site : "";

  const notesInput = document.createElement("textarea");
  notesInput.className = "textarea project-dialog-input project-dialog-textarea";
  notesInput.spellcheck = false;
  notesInput.rows = 4;
  notesInput.placeholder = "现场条件、项目背景与注意事项";
  notesInput.value = opts.project ? opts.project.notes : "";

  const field = (labelText: string, control: HTMLElement): HTMLElement => {
    const wrap = document.createElement("label");
    wrap.className = "project-dialog-field";
    const labelEl = span("project-dialog-label");
    labelEl.textContent = labelText;
    wrap.append(labelEl, control);
    return wrap;
  };

  body.append(
    errorEl,
    field("档案名称", nameInput),
    field("型号", modelMenu.element),
    field("负载类型", loadMenu.element),
    field("客户 / 现场", siteInput),
    field("项目备注", notesInput)
  );

  // ---- 底栏 ----
  const footer = div("project-dialog-footer");
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "btn";
  cancelBtn.textContent = "取消";
  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "btn btn-primary";
  saveBtn.textContent = "保存";
  footer.append(cancelBtn, saveBtn);

  card.append(header, body, footer);
  overlay.appendChild(card);
  document.body.appendChild(overlay);

  const prevFocus = document.activeElement as HTMLElement | null;

  // ---- 行为 ----
  const close = (): void => {
    window.removeEventListener("keydown", onKeyDown);
    overlay.remove();
    if (prevFocus && typeof prevFocus.focus === "function") prevFocus.focus();
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && !busy) {
      e.preventDefault();
      close();
    }
  };

  const showError = (text: string): void => {
    errorEl.textContent = text;
    errorEl.hidden = false;
  };

  const setBusy = (value: boolean): void => {
    busy = value;
    saveBtn.disabled = value;
    cancelBtn.disabled = value;
    closeBtn.disabled = value;
    nameInput.disabled = value;
    modelMenu.setDisabled(value || !modelReady);
    loadMenu.setDisabled(value);
    siteInput.disabled = value;
    notesInput.disabled = value;
    saveBtn.textContent = value ? "保存中…" : "保存";
  };

  async function save(): Promise<void> {
    if (busy) return;
    const name = nameInput.value.trim();
    if (name.length === 0) {
      showError("请先填档案名称");
      nameInput.focus();
      return;
    }
    errorEl.hidden = true;
    setBusy(true);

    const model = emptyToNull(modelValue);
    const loadType = emptyToNull(loadValue);
    const site = emptyToNull(siteInput.value);
    const notes = notesInput.value.trim();

    try {
      const saved = opts.project
        ? await updateProject(
            opts.project.id,
            name,
            model,
            loadType,
            site,
            notes,
            localIsoNow()
          )
        : await createProject(name, model, loadType, site, notes, localIsoNow());
      close();
      opts.onSaved(saved);
    } catch (err) {
      console.warn("项目对话框：保存失败", err);
      showError(typeof err === "string" ? err : "保存失败，请稍后再试");
    } finally {
      setBusy(false);
    }
  }

  cancelBtn.addEventListener("click", () => {
    if (!busy) close();
  });
  closeBtn.addEventListener("click", () => {
    if (!busy) close();
  });
  saveBtn.addEventListener("click", () => {
    void save();
  });
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay && !busy) close();
  });
  window.addEventListener("keydown", onKeyDown);

  // 单行输入里按 Enter 直接保存（备注是多行，Enter 换行）
  for (const input of [nameInput, siteInput]) {
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void save();
      }
    });
  }

  // 型号候选来自当前资源包
  function applyModelOptions(series: string[]): void {
    modelReady = true;
    modelMenu.setDisabled(busy);
    const keep = opts.project && opts.project.model ? opts.project.model : "";
    modelMenu.setOptions(buildSelectOptions(series, keep));
    modelMenu.setValue(keep);
  }

  void getCurrentPack()
    .then((pack) => {
      if (!overlay.isConnected) return;
      applyModelOptions(pack ? pack.product_series : []);
    })
    .catch((err) => {
      console.warn("项目对话框：读取资源包失败", err);
      if (!overlay.isConnected) return;
      applyModelOptions([]);
    });

  nameInput.focus();
}

// ==================== 项目页 ====================

interface SiteDevice {
  tag: string;
  model: string;
  power: string;
  load_type: string;
  notes: string;
  [field: string]: unknown;
}

const SITE_DEVICE_FIELDS = [
  ["tag", "位号 / 设备名"], ["model", "设备型号"], ["power", "功率（含单位）"],
  ["load_type", "负载类型"], ["notes", "关键参数备忘"],
] as const;

function readSiteDevices(raw: string | undefined): SiteDevice[] {
  if (raw === undefined) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error("设备台账格式异常");
  return parsed.map((value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("设备记录格式异常");
    const row = value as Record<string, unknown>;
    const get = (key: string) => typeof row[key] === "string" ? row[key] : "";
    // 兼容此前保存的演示原型字段，同时保留台账中的其他字段。
    const tag = get("tag") || get("name");
    if (!tag.trim()) throw new Error("设备记录缺少位号 / 设备名");
    return {
      ...row, tag, model: get("model"), power: get("power"),
      load_type: get("load_type") || get("load"), notes: get("notes") || get("params"),
    };
  });
}

function deviceButton(text: string, css: string, run: () => void): HTMLButtonElement {
  const control = document.createElement("button");
  control.type = "button";
  control.className = css;
  control.textContent = text;
  control.addEventListener("click", run);
  return control;
}

class ProjectPageController implements ProjectPageHandle {
  readonly element: HTMLElement;

  private readonly opts: ProjectPageOptions;

  // ---- DOM ----
  private readonly header: { element: HTMLElement; setTitle(t: string): void };
  private readonly headTag: HTMLElement;
  private readonly editBtn: HTMLButtonElement;
  private readonly menuBtn: HTMLButtonElement;
  private readonly menuEl: HTMLElement;
  private readonly newTicketBtn: HTMLButtonElement;
  private readonly addDeviceBtn: HTMLButtonElement;
  private readonly deviceBlock: HTMLElement;
  private readonly deviceGrid: HTMLElement;
  private readonly deviceStatus: HTMLElement;
  private readonly sessionListEl: HTMLElement;
  private readonly sessionEmptyEl: HTMLElement;
  private readonly sessionTitleEl: HTMLElement;
  private readonly notesEl: HTMLTextAreaElement;
  private readonly notesStateEl: HTMLElement;
  private readonly modelMenu: SelectMenuHandle;
  private readonly loadMenu: SelectMenuHandle;
  private readonly siteInput: HTMLInputElement;
  private readonly defaultsStateEl: HTMLElement;

  // ---- 状态 ----
  private devices: SiteDevice[] = [];
  private deviceState: "loading" | "ready" | "error" = "loading";
  private deviceWrite: Promise<void> | null = null;
  private projectId: number | null = null;
  private project: Project | null = null;
  private pack: PackInfoDto | null = null;
  /** 会话列表：null 表示读不到（和"没有会话"区分开） */
  private sessions: SessionSummary[] | null = [];
  private loading = false;
  private openSeq = 0;

  /** 备注 / 客户现场的自动保存定时器 */
  private notesTimer: number | null = null;
  private siteTimer: number | null = null;
  /** 保存串行执行，避免两次修改同时写库互相覆盖 */
  private saveChain: Promise<void> = Promise.resolve();

  constructor(opts: ProjectPageOptions) {
    this.opts = opts;

    this.element = div("project-page");
    this.element.setAttribute("aria-label", "现场档案");

    // ---- 顶栏（F45 统一页面头部）：标题 = 项目名，操作"编辑现场档案"和 ⋯ ----
    this.headTag = span("project-head-tag");
    this.headTag.textContent = "现场档案";

    this.editBtn = document.createElement("button");
    this.editBtn.type = "button";
    this.editBtn.className = "btn project-edit-btn";
    this.editBtn.append(icon(Pencil, 14), document.createTextNode("编辑现场档案"));
    this.editBtn.addEventListener("click", () => {
      this.handleEdit();
    });

    const menuWrap = div("project-menu-wrap");
    this.menuBtn = document.createElement("button");
    this.menuBtn.type = "button";
    this.menuBtn.className = "btn btn-ghost btn-icon";
    this.menuBtn.title = "更多操作";
    this.menuBtn.setAttribute("aria-label", "更多操作");
    this.menuBtn.setAttribute("aria-haspopup", "menu");
    this.menuBtn.setAttribute("aria-expanded", "false");
    this.menuBtn.appendChild(icon(Ellipsis, 16));
    this.menuBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleMenu();
    });

    this.menuEl = div("project-menu");
    this.menuEl.setAttribute("role", "menu");
    this.menuEl.hidden = true;
    const deleteItem = document.createElement("button");
    deleteItem.type = "button";
    deleteItem.className = "project-menu-item project-menu-item--danger";
    deleteItem.setAttribute("role", "menuitem");
    deleteItem.append(icon(Trash, 14), document.createTextNode("删除项目"));
    deleteItem.addEventListener("click", () => {
      this.closeMenu();
      void this.handleDelete();
    });
    this.menuEl.appendChild(deleteItem);
    menuWrap.append(this.menuBtn, this.menuEl);

    // F68：头部改为与模块页同款（图标块 + 标题 + 小标签，右侧操作）
    const titleEl = document.createElement("h1");
    titleEl.className = "project-head-title";
    titleEl.textContent = "项目";
    const titleRow = div("project-head-titlerow");
    titleRow.append(titleEl, this.headTag);
    const titlesEl = div("project-head-titles");
    titlesEl.append(titleRow);
    const headIcon = div("project-head-badge");
    headIcon.setAttribute("aria-hidden", "true");
    headIcon.append(icon(Folder, 18));
    const actionsEl = div("project-head-actions");
    this.newTicketBtn = deviceButton("受理此现场问题", "btn btn-primary project-new-ticket", () => {
      const current = this.project;
      if (current) this.opts.onNewTicket({
        project_id: current.id, series: current.model ?? undefined, load_type: current.load_type ?? undefined,
      });
    });
    this.newTicketBtn.prepend(icon(Plus, 15));
    actionsEl.append(this.newTicketBtn, this.editBtn, menuWrap);
    const headEl = document.createElement("header");
    headEl.className = "project-head";
    headEl.append(headIcon, titlesEl, actionsEl);
    this.header = {
      element: headEl,
      setTitle(t: string): void {
        titleEl.textContent = t;
        titleEl.title = t;
      },
    };
    this.element.appendChild(headEl);

    // ---- 设备台账、会话列表与项目设置 ----
    const body = div("project-body");
    const main = div("project-main");
    const column = div("project-column");

    this.deviceBlock = document.createElement("section");
    this.deviceBlock.className = "project-devices";
    this.deviceBlock.setAttribute("aria-label", "现场设备台账");
    const devicesHead = div("project-devices-head");
    const devicesTitle = document.createElement("h2");
    devicesTitle.textContent = "现场设备台账";
    this.addDeviceBtn = deviceButton("登记设备", "btn project-register-device", () => this.openDeviceEditor());
    this.addDeviceBtn.prepend(icon(Plus, 14));
    devicesHead.append(devicesTitle, this.addDeviceBtn);
    this.deviceStatus = div("project-device-status");
    this.deviceStatus.setAttribute("role", "status");
    this.deviceGrid = div("project-device-grid");
    this.deviceBlock.append(devicesHead, this.deviceStatus, this.deviceGrid);
    column.append(this.deviceBlock);

    const sessionsBlock = div("project-sessions");
    const sessionsHead = div("project-sessions-head");
    this.sessionTitleEl = span("project-sessions-title");
    this.sessionTitleEl.textContent = "现场记录";
    sessionsHead.appendChild(this.sessionTitleEl);
    this.sessionListEl = div("project-session-list");
    this.sessionEmptyEl = div("project-session-empty");
    sessionsBlock.append(sessionsHead, this.sessionListEl, this.sessionEmptyEl);
    column.appendChild(sessionsBlock);

    main.appendChild(column);

    // ---- 项目设置（F55：折叠，默认收起；内容与保存逻辑不变）----
    const settingsGroup = document.createElement("details");
    settingsGroup.className = "project-settings";
    const settingsSummary = document.createElement("summary");
    settingsSummary.className = "project-settings-summary";
    settingsSummary.textContent = "现场备注与默认条件";
    const side = div("project-settings-body");

    // 项目备注
    const notesBlock = div("project-side-block");
    const notesHead = div("project-side-head");
    const notesTitle = document.createElement("h3");
    notesTitle.className = "project-side-title";
    notesTitle.textContent = "项目备注";
    this.notesStateEl = div("project-save-state");
    notesHead.append(notesTitle, this.notesStateEl);
    this.notesEl = document.createElement("textarea");
    this.notesEl.className = "textarea project-notes";
    this.notesEl.spellcheck = false;
    this.notesEl.rows = 6;
    this.notesEl.placeholder = "例如：现场是 5 t 行车提升机构，主钩电机……";
    this.notesEl.addEventListener("input", () => {
      this.setSaveState("notes", "saving");
      this.scheduleNotesSave();
    });
    this.notesEl.addEventListener("blur", () => {
      this.flushNotesSave();
    });
    const notesHint = document.createElement("p");
    notesHint.className = "project-side-hint";
    notesHint.textContent = "自动保存在本项目的现场档案中。";
    notesBlock.append(notesHead, this.notesEl, notesHint);

    // 默认条件
    const defaultsBlock = div("project-side-block");
    const defaultsHead = div("project-side-head");
    const defaultsTitle = document.createElement("h3");
    defaultsTitle.className = "project-side-title";
    defaultsTitle.textContent = "默认条件";
    this.defaultsStateEl = div("project-save-state");
    defaultsHead.append(defaultsTitle, this.defaultsStateEl);

    const condList = div("project-cond-list");

    this.modelMenu = createSelectMenu({
      options: buildSelectOptions([], null),
      value: "",
      width: "full",
      ariaLabel: "默认型号",
      onChange: (v) => {
        this.saveDefaults({ model: emptyToNull(v) });
      },
    });
    condList.appendChild(this.buildCondRow("型号", this.modelMenu.element));

    this.loadMenu = createSelectMenu({
      options: buildSelectOptions(LOAD_TYPE_OPTIONS, null),
      value: "",
      width: "full",
      ariaLabel: "默认负载类型",
      onChange: (v) => {
        this.saveDefaults({ load_type: emptyToNull(v) });
      },
    });
    condList.appendChild(this.buildCondRow("负载类型", this.loadMenu.element));

    this.siteInput = document.createElement("input");
    this.siteInput.type = "text";
    this.siteInput.className = "input project-cond-control";
    this.siteInput.spellcheck = false;
    this.siteInput.placeholder = "客户名称或现场";
    this.siteInput.setAttribute("aria-label", "客户 / 现场");
    this.siteInput.addEventListener("input", () => {
      this.setSaveState("notes", "saving");
      this.scheduleSiteSave();
    });
    this.siteInput.addEventListener("blur", () => {
      this.flushSiteSave();
    });
    condList.appendChild(this.buildCondRow("客户 / 现场", this.siteInput));

    const condHint = document.createElement("p");
    condHint.className = "project-side-hint";
    condHint.textContent = "改完自动保存，并在受理此现场问题时预填。";

    defaultsBlock.append(defaultsHead, condList, condHint);

    side.append(notesBlock, defaultsBlock);
    settingsGroup.append(settingsSummary, side);
    column.appendChild(settingsGroup);
    body.append(main);
    this.element.appendChild(body);

    // 首屏（还没打开具体项目）
    this.renderHead();
    this.renderSessions();
    this.renderSide();
    this.renderDevices();
  }

  // ==================== 对外方法 ====================

  /** 打开某个项目：读项目和它的会话 */
  async open(projectId: number): Promise<void> {
    const seq = ++this.openSeq;
    // 切项目前把还没落盘的自动保存取消，避免写到新项目上
    if (this.notesTimer !== null) {
      window.clearTimeout(this.notesTimer);
      this.notesTimer = null;
    }
    if (this.siteTimer !== null) {
      window.clearTimeout(this.siteTimer);
      this.siteTimer = null;
    }
    this.projectId = projectId;
    this.project = null;
    this.devices = [];
    this.deviceState = "loading";
    this.sessions = [];
    this.loading = true;
    this.setSaveState("notes", "idle");
    this.setSaveState("defaults", "idle");
    this.renderHead();
    this.renderSide();
    this.renderSessions();
    this.renderDevices();

    let projects: Project[];
    try {
      projects = await listProjects();
    } catch (err) {
      console.warn("项目页：读取项目失败", err);
      if (seq !== this.openSeq) return;
      this.loading = false;
      this.project = null;
      this.renderHead("读取项目失败，稍后再试");
      this.renderSessions();
      return;
    }
    if (seq !== this.openSeq) return;

    const found = projects.find((p) => p.id === projectId);
    if (!found) {
      this.loading = false;
      this.project = null;
      this.renderHead("这个现场档案已经不在了");
      this.renderSessions();
      return;
    }

    this.project = found;
    this.loading = false;
    this.renderHead();
    this.renderSide();
    await Promise.all([this.loadSessions(seq), this.loadDevices(projectId, seq)]);
  }

  /** 资源包变化：更新项目默认型号的候选。 */
  updatePack(pack: PackInfoDto | null): void {
    this.pack = pack;
    this.fillModelSelect(this.project ? this.project.model : null);
  }

  // ==================== 现场设备台账 ====================

  private async loadDevices(projectId: number, seq: number): Promise<void> {
    this.deviceState = "loading";
    this.renderDevices();
    try {
      await this.deviceWrite?.catch(() => undefined);
      if (seq !== this.openSeq) return;
      const key = "site_devices:" + projectId;
      const values = await getSettings(key);
      if (seq !== this.openSeq) return;
      this.devices = readSiteDevices(values[key]);
      this.deviceState = "ready";
    } catch (err) {
      if (seq !== this.openSeq) return;
      this.deviceState = "error";
      console.warn("现场档案：读取设备台账失败", err);
    }
    this.renderDevices();
  }

  private renderDevices(): void {
    this.deviceBlock.hidden = !this.project;
    this.addDeviceBtn.disabled = this.deviceState !== "ready" || !!this.deviceWrite;
    this.deviceGrid.replaceChildren();
    this.deviceStatus.replaceChildren();
    if (!this.project) return;
    if (this.deviceState === "loading") {
      this.deviceStatus.textContent = "正在读取现场设备…";
      return;
    }
    if (this.deviceState === "error") {
      const id = this.project.id;
      this.deviceStatus.append(
        document.createTextNode("读取设备台账失败。"),
        deviceButton("重试", "btn btn-ghost", () => { void this.loadDevices(id, this.openSeq); }),
      );
      return;
    }
    if (!this.devices.length) {
      this.deviceStatus.textContent = "还没有登记设备。";
      return;
    }

    for (const [index, device] of this.devices.entries()) {
      const card = document.createElement("article");
      card.className = "project-device-card";
      const header = div("project-device-card-head");
      const title = document.createElement("h3");
      title.textContent = device.tag;
      const actions = div("project-device-card-actions");
      const edit = deviceButton("", "btn btn-ghost project-device-icon", () => this.openDeviceEditor(index));
      edit.append(icon(Pencil, 14));
      edit.title = "编辑设备";
      edit.setAttribute("aria-label", "编辑 " + device.tag);
      const remove = deviceButton("", "btn btn-ghost project-device-icon", () => { void this.removeDevice(index); });
      remove.append(icon(Trash, 14));
      remove.title = "删除设备";
      remove.setAttribute("aria-label", "删除 " + device.tag);
      edit.disabled = remove.disabled = !!this.deviceWrite;
      actions.append(edit, remove);
      header.append(title, actions);

      const details = document.createElement("dl");
      details.className = "project-device-details";
      for (const [label, value] of [
        ["型号", device.model], ["功率", device.power], ["负载类型", device.load_type], ["关键参数备忘", device.notes],
      ]) {
        const term = document.createElement("dt");
        term.textContent = label;
        const data = document.createElement("dd");
        data.textContent = value || "—";
        details.append(term, data);
      }
      card.append(header, details);
      this.deviceGrid.append(card);
    }
  }

  private async persistDevices(id: number, seq: number, next: SiteDevice[]): Promise<void> {
    if (this.project?.id !== id || this.openSeq !== seq || this.deviceState !== "ready" || this.deviceWrite) {
      throw new Error("台账状态已变化，请重新打开后再编辑。");
    }
    const writing = setSetting("site_devices:" + id, JSON.stringify(next));
    this.deviceWrite = writing;
    this.renderDevices();
    try {
      await writing;
      if (seq === this.openSeq && this.project?.id === id) this.devices = next;
      this.opts.onProjectChanged();
    } finally {
      if (this.deviceWrite === writing) this.deviceWrite = null;
      this.renderDevices();
    }
  }

  private openDeviceEditor(index?: number): void {
    const id = this.project?.id;
    const seq = this.openSeq;
    if (id === undefined || this.deviceState !== "ready" || this.deviceWrite
      || document.querySelector(".project-device-dialog[open]")) return;
    const device = index === undefined ? undefined : this.devices[index];
    if (index !== undefined && !device) return;

    const dialog = document.createElement("dialog");
    dialog.className = "shell-dialog project-device-dialog";
    dialog.setAttribute("aria-labelledby", "project-device-dialog-title");
    const title = document.createElement("h2");
    title.id = "project-device-dialog-title";
    title.textContent = device ? "编辑设备" : "登记设备";
    const form = document.createElement("form");
    form.className = "project-device-form";
    const controls = new Map<(typeof SITE_DEVICE_FIELDS)[number][0], HTMLInputElement | HTMLTextAreaElement>();
    for (const [key, label] of SITE_DEVICE_FIELDS) {
      const field = document.createElement("label");
      field.className = "project-device-field";
      const caption = span("");
      caption.textContent = label;
      const control = key === "notes" ? document.createElement("textarea") : document.createElement("input");
      control.className = key === "notes" ? "textarea" : "input";
      control.name = key;
      control.value = device?.[key] ?? "";
      if (key === "tag") control.required = true;
      controls.set(key, control);
      field.append(caption, control);
      form.append(field);
    }

    const message = document.createElement("p");
    message.className = "project-device-error";
    message.setAttribute("role", "alert");
    const actions = div("shell-dialog-actions");
    const cancel = deviceButton("取消", "btn", () => dialog.close());
    const save = document.createElement("button");
    save.type = "submit";
    save.className = "btn btn-primary";
    save.textContent = "保存设备";
    actions.append(cancel, save);
    form.append(message, actions);
    dialog.append(title, form);
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    dialog.addEventListener("cancel", event => { if (save.disabled) event.preventDefault(); });
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (save.disabled) return;
      const value = (key: (typeof SITE_DEVICE_FIELDS)[number][0]) => controls.get(key)!.value.trim();
      if (!value("tag")) {
        message.textContent = "请填写设备位号或名称。";
        controls.get("tag")?.focus();
        return;
      }
      const nextDevice: SiteDevice = {
        ...device,
        tag: value("tag"), model: value("model"), power: value("power"),
        load_type: value("load_type"), notes: value("notes"),
      };
      // 编辑历史台账时把旧字段同步，允许真正清空对应的值。
      if ("name" in nextDevice) nextDevice.name = nextDevice.tag;
      if ("load" in nextDevice) nextDevice.load = nextDevice.load_type;
      if ("params" in nextDevice) nextDevice.params = nextDevice.notes;
      const next = [...this.devices];
      if (index === undefined) next.push(nextDevice);
      else next[index] = nextDevice;
      for (const control of controls.values()) control.disabled = true;
      save.disabled = cancel.disabled = true;
      message.textContent = "";
      void this.persistDevices(id, seq, next).then(() => {
        dialog.close();
        this.deviceGrid.querySelector<HTMLButtonElement>('button[aria-label="编辑 ' + CSS.escape(nextDevice.tag) + '"]')?.focus();
        showToast("设备已保存", "success");
      }).catch(err => {
        message.textContent = "保存设备失败：" + (err instanceof Error ? err.message : String(err));
      }).finally(() => {
        for (const control of controls.values()) control.disabled = false;
        save.disabled = cancel.disabled = false;
      });
    });

    document.body.append(dialog);
    dialog.showModal();
    controls.get("tag")?.focus();
  }

  private async removeDevice(index: number): Promise<void> {
    const id = this.project?.id;
    const seq = this.openSeq;
    const original = this.devices;
    const device = original[index];
    if (id === undefined || !device || this.deviceWrite) return;
    if (await shouldConfirmDelete() && !await confirmDialog({
      title: "删除设备",
      message: "将从此现场台账移除「" + device.tag + "」。",
      confirmText: "删除设备",
      danger: true,
    })) return;
    if (original !== this.devices || seq !== this.openSeq) return;
    try {
      await this.persistDevices(id, seq, original.filter((_, position) => position !== index));
      this.addDeviceBtn.focus();
      showToast("设备已删除", "success");
    } catch (err) {
      showToast("删除设备失败：" + (err instanceof Error ? err.message : String(err)), "error");
    }
  }

  // ==================== 渲染 ====================

  private renderHead(problem?: string): void {
    const project = this.project;
    if (this.loading) {
      this.header.setTitle("读取中…");
    } else if (project) {
      this.header.setTitle(project.name);
    } else {
      this.header.setTitle(problem ?? "项目");
    }
    // 没打开项目时不显示"项目"小标签，免得标题和标签重复
    this.headTag.hidden = project === null;
    const enabled = project !== null && !this.loading;
    this.editBtn.disabled = this.newTicketBtn.disabled = !enabled;
    this.menuBtn.disabled = !enabled;
    if (!enabled) this.closeMenu();
  }

  private renderSide(): void {
    const project = this.project;
    this.notesEl.value = project ? project.notes : "";
    this.siteInput.value = project && project.site ? project.site : "";
    const loadType = project ? project.load_type : null;
    this.loadMenu.setOptions(buildSelectOptions(LOAD_TYPE_OPTIONS, loadType));
    this.loadMenu.setValue(loadType ?? "");
    this.fillModelSelect(project ? project.model : null);

    const enabled = project !== null;
    this.notesEl.disabled = !enabled;
    this.siteInput.disabled = !enabled;
    this.loadMenu.setDisabled(!enabled);
    this.modelMenu.setDisabled(!enabled);
  }

  private fillModelSelect(current: string | null): void {
    const series = this.pack ? this.pack.product_series : [];
    this.modelMenu.setOptions(buildSelectOptions(series, current));
    this.modelMenu.setValue(current ?? "");
  }

  private renderSessions(): void {
    this.sessionListEl.textContent = "";
    this.sessionEmptyEl.hidden = true;

    if (this.loading) {
      this.showEmptyText("正在读取现场记录…");
      this.sessionTitleEl.textContent = "现场记录";
      return;
    }
    if (this.project === null) {
      this.showEmptyText("没有可显示的项目。");
      this.sessionTitleEl.textContent = "现场记录";
      return;
    }
    if (this.sessions === null) {
      this.showEmptyText("读不到这个现场的记录，稍后再试。");
      this.sessionTitleEl.textContent = "现场记录";
      return;
    }
    if (this.sessions.length === 0) {
      // 真正的空状态：换成统一空状态组件（F45），文字不变
      this.showEmptyBlock(
        "还没有关联的工单或查阅记录。",
        "在顶部受理此现场问题，新工单会自动归入此现场。"
      );
      this.sessionTitleEl.textContent = "现场记录";
      return;
    }

    this.sessionTitleEl.textContent = `现场记录 · ${this.sessions.length}`;
    for (const session of this.sessions) {
      this.sessionListEl.appendChild(this.buildSessionRow(session));
    }
  }

  /** 一行灰字状态（读取中 / 读不到），不是空状态 */
  private showEmptyText(text: string): void {
    this.sessionEmptyEl.classList.remove("project-session-empty--block");
    this.sessionEmptyEl.textContent = text;
    this.sessionEmptyEl.hidden = false;
  }

  /** 统一空状态组件（F45）：居中图标 + 一句说明 */
  private showEmptyBlock(title: string, description: string): void {
    this.sessionEmptyEl.replaceChildren(
      createEmptyState({ icon: "inbox", title, description })
    );
    this.sessionEmptyEl.classList.add("project-session-empty--block");
    this.sessionEmptyEl.hidden = false;
  }

  private buildSessionRow(session: SessionSummary): HTMLElement {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "project-session";
    row.title = session.title;

    // 列：类型图标 / 标题 / 状态（只显示真实的"待反馈"）/ 时间
    const meta = kindMeta(session.kind);
    const iconEl = span("project-session-icon");
    iconEl.title = meta.label;
    iconEl.appendChild(icon(meta.node, 14));

    const titleEl = span("project-session-title");
    titleEl.textContent = session.title;

    const statusEl = span("project-session-status");
    if (session.pending_feedback) {
      const pendingEl = span("project-session-pending");
      pendingEl.textContent = "待反馈";
      statusEl.appendChild(pendingEl);
    }

    const timeEl = span("project-session-time");
    timeEl.textContent = formatFeedbackTime(session.updated_at);

    row.append(iconEl, titleEl, statusEl, timeEl);
    row.addEventListener("click", () => {
      this.opts.onOpenSession(session.id);
    });
    return row;
  }

  /** 右栏一小行：上面是字段名，下面是控件 */
  private buildCondRow(label: string, control: HTMLElement): HTMLElement {
    const row = div("project-cond-row");
    const labelEl = document.createElement("label");
    labelEl.className = "project-cond-label";
    labelEl.textContent = label;
    row.append(labelEl, control);
    return row;
  }

  private setSaveState(scope: SaveScope, state: SaveState): void {
    const el = scope === "notes" ? this.notesStateEl : this.defaultsStateEl;
    el.className = "project-save-state";
    el.textContent = "";
    queueMicrotask(draftChanged);
    if (state === "idle") return;

    if (state === "saving") {
      el.classList.add("is-saving");
      const spin = icon(LoaderCircle, 12);
      spin.classList.add("project-spin");
      el.append(spin, document.createTextNode("保存中…"));
    } else if (state === "saved") {
      el.classList.add("is-saved");
      el.append(icon(Check, 12), document.createTextNode("已保存"));
    } else {
      el.classList.add("is-error");
      el.textContent = "保存失败";
    }
  }

  // ==================== 自动保存 ====================

  private scheduleNotesSave(): void {
    if (this.notesTimer !== null) window.clearTimeout(this.notesTimer);
    this.notesTimer = window.setTimeout(() => {
      this.notesTimer = null;
      this.save({ notes: this.notesEl.value.trim() });
    }, AUTOSAVE_DELAY_MS);
  }

  private flushNotesSave(): void {
    if (this.notesTimer === null) return;
    window.clearTimeout(this.notesTimer);
    this.notesTimer = null;
    this.save({ notes: this.notesEl.value.trim() });
  }

  private scheduleSiteSave(): void {
    if (this.siteTimer !== null) window.clearTimeout(this.siteTimer);
    this.siteTimer = window.setTimeout(() => {
      this.siteTimer = null;
      this.save({ site: emptyToNull(this.siteInput.value) });
    }, AUTOSAVE_DELAY_MS);
  }

  private flushSiteSave(): void {
    if (this.siteTimer === null) return;
    window.clearTimeout(this.siteTimer);
    this.siteTimer = null;
    this.save({ site: emptyToNull(this.siteInput.value) });
  }

  /** 默认条件修改后立即保存，供现场建单时预填。 */
  private saveDefaults(patch: ProjectPatch): void {
    const project = this.project;
    if (!project) return;
    this.save(patch);
  }

  /**
   * 保存到用户数据库：本地先改，再串行写库。
   * 写库时用当时最新的本地值，避免连续修改丢字段。
   */
  private save(patch: ProjectPatch): void {
    const project = this.project;
    if (!project) return;

    if (patch.name !== undefined) project.name = patch.name;
    if (patch.model !== undefined) project.model = patch.model;
    if (patch.load_type !== undefined) project.load_type = patch.load_type;
    if (patch.site !== undefined) project.site = patch.site;
    if (patch.notes !== undefined) project.notes = patch.notes;

    const scope: SaveScope = patch.notes !== undefined || patch.site !== undefined
      ? "notes"
      : "defaults";
    this.setSaveState(scope, "saving");

    const id = project.id;
    this.saveChain = this.saveChain.then(async () => {
      const current = this.project;
      // 已经切到别的项目，就不用再写了
      if (!current || current.id !== id) return;
      try {
        const updated = await updateProject(
          current.id,
          current.name,
          current.model,
          current.load_type,
          current.site,
          current.notes,
          localIsoNow()
        );
        if (this.project && this.project.id === updated.id) {
          this.project.session_count = updated.session_count;
          this.project.updated_at = updated.updated_at;
          this.project.created_at = updated.created_at;
        }
        this.setSaveState(scope, "saved");
        this.opts.onProjectChanged();
      } catch (err) {
        console.warn("项目页：保存失败", err);
        this.setSaveState(scope, "error");
        showToast("保存项目失败，请稍后再试", "error");
      }
    });
  }

  private async loadSessions(seq: number): Promise<void> {
    const id = this.projectId;
    if (id === null) return;
    try {
      const list = await listSessions(id, SESSION_LIMIT);
      if (seq !== this.openSeq || this.projectId !== id) return;
      this.sessions = list;
    } catch (err) {
      console.warn("项目页：读取会话失败", err);
      if (seq !== this.openSeq || this.projectId !== id) return;
      this.sessions = null;
    }
    this.renderSessions();
  }

  // ==================== 编辑 / 删除 ====================

  private handleEdit(): void {
    const project = this.project;
    if (!project) return;
    const id = project.id;
    openProjectDialog({
      project,
      onSaved: (saved) => {
        if (this.projectId !== id) return;
        this.project = saved;
        this.renderHead();
        this.renderSide();
        this.opts.onProjectChanged();
        showToast("项目已保存", "success");
      },
    });
  }

  private async handleDelete(): Promise<void> {
    const project = this.project;
    if (!project) return;
    const id = project.id;
    const name = project.name;

    // 设置里关掉"删除前确认"就不弹（D19 / F45）
    if (await shouldConfirmDelete()) {
      const confirmed = await confirmDialog({
        title: "删除项目",
        message: "删除项目会同时删除现场设备台账。这里的会话会移到“未归入项目”。",
        confirmText: "删除项目",
        danger: true,
      });
      if (!confirmed) return;
    }

    try {
      await this.deviceWrite?.catch(() => undefined);
      await deleteProject(id);
    } catch (err) {
      console.warn("项目页：删除项目失败", err);
      showToast("删除项目失败，请稍后再试", "error");
      return;
    }

    showToast(`已删除项目「${name}」`, "success");
    if (this.projectId === id) {
      this.projectId = null;
      this.project = null;
      this.sessions = [];
      this.devices = [];
      this.loading = false;
      this.renderDevices();
      this.renderHead();
      this.renderSide();
      this.renderSessions();
    }
    this.opts.onProjectDeleted(id);
  }

  private toggleMenu(): void {
    if (this.menuEl.hidden) {
      this.menuEl.hidden = false;
      this.menuBtn.setAttribute("aria-expanded", "true");
      // 点菜单外面收起（只在菜单打开期间监听，避免长期挂一个 document 监听）
      document.addEventListener("pointerdown", this.onDocumentPointerDown, true);
    } else {
      this.closeMenu();
    }
  }

  private closeMenu(): void {
    if (this.menuEl.hidden) return;
    this.menuEl.hidden = true;
    this.menuBtn.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", this.onDocumentPointerDown, true);
  }

  private readonly onDocumentPointerDown = (e: PointerEvent): void => {
    const target = e.target as Node | null;
    if (!target) return;
    if (this.menuEl.contains(target) || this.menuBtn.contains(target)) return;
    this.closeMenu();
  };
}

/**
 * 创建项目页
 * @param opts 提交回调（带项目 id）、打开会话、项目变化 / 删除通知
 */
export function createProjectPage(opts: ProjectPageOptions): ProjectPageHandle {
  return new ProjectPageController(opts);
}
