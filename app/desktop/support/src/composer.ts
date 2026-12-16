// 会话输入框组件（F27）：四种会话类型 + 条件小标签
// 新建会话、工作台、会话底部共用同一个组件（D15）。本卡只做组件，不接进页面，
// 提交后的检索 / 建会话由调用方在 onSubmit 里处理。
// 下拉内容只来自当前资源包（product_series、故障代码表）和本机排查记录，前端不补写、不推测。
// 纯 DOM 操作（createElement + textContent），不写 HTML 字符串、不用浏览器原生弹窗，不加载网络资源。

import "./styles/composer.css";

import "./styles/ai-answer.css";

import {
  ArrowUp,
  BookOpen,
  ChevronDown,
  FolderArchive,
  Loader2,
  PenLine,
  Wrench,
} from './lucide';
import { Check, X, icon, type IconNode } from "./icons";
import { listFaultCodes, listProjects, listRecords } from "./api";
import { FaultCodeHit, Project, RecordSummary } from "./types";
import { formatShortDate } from "./time";
import { hideAiModelNames } from "./aiRuntime";
import { mountDropdownPopup, placeDropdownPopup } from "./dropdownPopup";

// ==================== 对外接口 ====================

export type ComposerKind = "troubleshoot" | "lookup" | "report" | "case";

export interface ComposerParams {
  model: string | null;
  fault_code: string | null;
  load_type: string | null; // troubleshoot
  doc_type: string | null;
  product_series: string | null; // lookup
  record_id: number | null; // report / case：基于哪次排查
}

export interface ComposerSubmit {
  searchSymptom?: string;
  ticketTitle?: string;
  kind: ComposerKind;
  text: string;
  params: ComposerParams;
  /** 归入的项目（只有 projectPicker 为 true 时可能不为 null，其余情况总是 null） */
  project_id: number | null;
}

export interface ComposerOptions {
  /** 可选的会话类型；会话底部通常只给当前会话的类型 */
  kinds?: ComposerKind[];
  initialKind?: ComposerKind;
  /** 项目的默认条件，显示成"项目默认条件"小标签，可以临时去掉 */
  defaults?: Partial<ComposerParams>;
  placeholder?: string;
  /** 显示"＋ 归入项目"（F63，只有工作台用）：选了项目后带入该项目的默认型号 / 负载类型 */
  projectPicker?: boolean;
  onSubmit: (s: ComposerSubmit) => void | Promise<void>;
}

export interface ComposerHandle {
  element: HTMLElement;
  focus(): void;
  setBusy(busy: boolean): void; // 提交中禁用并显示转圈
  setDefaults(d: Partial<ComposerParams>): void;
  setPackSeries(series: string[]): void; // 资源包的 product_series，供型号下拉
  clear(): void;
  /** 把正文换成这段文字，光标放到末尾（F51） */
  setText(text: string): void;
  /** 切换会话类型；不在可选类型里就忽略（F51） */
  setKind(kind: ComposerKind): void;
}

// ==================== 常量与工具 ====================

const ALL_KINDS: ComposerKind[] = ["troubleshoot", "lookup", "report", "case"];

/** 会话类型的名称、图标、默认占位文字（图标用 lucide，不用 emoji） */
const KIND_META: Record<ComposerKind, { label: string; icon: IconNode; placeholder: string }> = {
  troubleshoot: {
    label: "故障排查",
    icon: Wrench,
    placeholder: "描述现象、输入故障代码，或者问一个问题……",
  },
  lookup: {
    label: "资料查询",
    icon: BookOpen,
    placeholder: "输入关键词，查资源包里的原文",
  },
  report: {
    label: "服务报告",
    icon: PenLine,
    placeholder: "补充说明（可选）",
  },
  case: {
    label: "案例编写",
    icon: FolderArchive,
    placeholder: "补充说明（可选）",
  },
};

/** 负载类型：与故障排查页的取值保持一致 */
const LOAD_TYPE_OPTIONS: PopOption[] = ["风机水泵", "传送带", "提升起重", "其他"].map((v) => ({
  value: v,
  label: v,
}));

/** 文档类型：取值来自资源包，中文名与资料查找页保持一致（见 docs/TSKB_FORMAT.md） */
const DOC_TYPE_OPTIONS: PopOption[] = [
  { value: "manual", label: "手册" },
  { value: "fault_table", label: "代码表" },
  { value: "app_note", label: "应用说明" },
  { value: "faq", label: "常见问题" },
  { value: "case", label: "案例" },
];

/** 故障代码提示：停顿多久再查（沿用 F20） */
const FAULT_CODE_DEBOUNCE_MS = 200;
/** 故障代码提示最多几条（沿用 F20） */
const FAULT_CODE_LIMIT = 20;
/** 记录选择器一次取多少条 */
const RECORD_LIMIT = 50;

type ParamKey = keyof ComposerParams;

interface PopOption {
  value: string;
  label: string;
}

type FieldEditor = "select" | "fault_code" | "record";

/** 一个条件字段（小标签）的定义 */
interface FieldDef {
  key: ParamKey;
  /** 小标签上的字段名 */
  label: string;
  editor: FieldEditor;
  /** editor === "select" 时的候选 */
  options?: PopOption[];
  /** editor === "select" 且没有候选时的提示 */
  emptyText?: string;
}

function emptyParams(): ComposerParams {
  return {
    model: null,
    fault_code: null,
    load_type: null,
    doc_type: null,
    product_series: null,
    record_id: null,
  };
}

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

/** 去掉首尾空白；空串当没填 */
function cleanText(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

// ==================== 组件实现 ====================

class ComposerController implements ComposerHandle {
  readonly element: HTMLElement;

  private options: ComposerOptions;
  private kind: ComposerKind;
  private kinds: ComposerKind[];
  private busy = false;

  /** 当前生效的条件值 */
  private values: ComposerParams = emptyParams();
  /** 值来自项目默认条件的字段（小标签上标"项目默认"） */
  private defaultKeys = new Set<ParamKey>();
  /** 资源包的 product_series */
  private packSeries: string[] = [];
  /** 本机排查记录（record_id → 摘要），用于小标签和选择器 */
  private recordCache = new Map<number, RecordSummary>();
  /** 归入的项目（projectPicker 才会用到）；null 表示不归入 */
  private projectId: number | null = null;
  private projectName = "";

  // ---- DOM ----
  private textarea: HTMLTextAreaElement;
  private kindsEl: HTMLElement;
  private kindButtons = new Map<ComposerKind, HTMLButtonElement>();
  private condEl: HTMLElement;
  private hintEl: HTMLElement;
  private sendBtn: HTMLButtonElement;
  /** 发送按钮现在画的是哪个图标（避免重复重建 SVG） */
  private sendIconBusy: boolean | "stop" | null = null;
  private popoverEl: HTMLElement;

  // ---- 浮层状态 ----
  /** 当前浮层挂在哪个小标签上（再点同一个标签就收起来） */
  private popoverAnchorEl: HTMLElement | null = null;
  private popoverCleanup: (() => void) | null = null;

  // ---- 故障代码提示状态 ----
  private fcInput: HTMLInputElement | null = null;
  private fcListEl: HTMLElement | null = null;
  private fcHits: FaultCodeHit[] = [];
  private fcIndex = -1;
  private fcTimer: number | null = null;
  private fcSeq = 0;

  constructor(options: ComposerOptions) {
    this.options = options;
    this.kinds =
      options.kinds && options.kinds.length > 0 ? options.kinds.slice() : ALL_KINDS.slice();
    const wanted = options.initialKind;
    this.kind = wanted && this.kinds.includes(wanted) ? wanted : this.kinds[0];

    this.element = div("cmp-root cmp-root--compact");
    this.element.setAttribute("aria-label", "会话输入框");

    const box = div("cmp-box");

    // ---- 正文 ----
    this.textarea = document.createElement("textarea");
    this.textarea.className = "cmp-textarea";
    this.textarea.rows = 1;
    this.textarea.spellcheck = false;
    this.textarea.placeholder = options.placeholder ?? KIND_META[this.kind].placeholder;
    this.textarea.setAttribute("aria-label", "会话内容");
    box.appendChild(this.textarea);

    // ---- 类型小标签 + 发送 ----
    const bar = div("cmp-bar");
    this.kindsEl = div("cmp-kinds");
    this.kindsEl.setAttribute("role", "group");
    this.kindsEl.setAttribute("aria-label", "会话类型");
    for (const kind of this.kinds) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cmp-kind";
      btn.dataset.kind = kind;
      btn.append(icon(KIND_META[kind].icon, 13), document.createTextNode(KIND_META[kind].label));
      btn.title = KIND_META[kind].label;
      btn.addEventListener("click", () => {
        this.setKind(kind);
      });
      this.kindButtons.set(kind, btn);
      this.kindsEl.appendChild(btn);
    }
    bar.appendChild(this.kindsEl);

    const actions = div("cmp-actions");
    this.hintEl = div("cmp-hint");
    this.sendBtn = document.createElement("button");
    this.sendBtn.type = "button";
    this.sendBtn.className = "cmp-send";
    this.sendBtn.title = "发送（Ctrl+Enter）";
    this.sendBtn.setAttribute("aria-label", "发送（Ctrl+Enter）");
    this.sendBtn.addEventListener("click", () => {
      this.submit();
    });


    actions.append(this.hintEl, this.sendBtn);
    bar.appendChild(actions);
    box.appendChild(bar);

    // ---- 条件小标签 ----
    this.condEl = div("cmp-cond");
    box.appendChild(this.condEl);

    this.element.appendChild(box);

    // ---- 条件浮层（点小标签时出现） ----
    this.popoverEl = div("cmp-popover");
    this.popoverEl.hidden = true;
    this.popoverEl.tabIndex = -1;

    this.bindEvents();
    this.applyDefaults(options.defaults ?? {});
    this.renderKinds();
    this.renderConditions();
    this.updateSendState();
    this.autoGrow();
    // 挂到页面后再算一次高度（挂载前取不到真实的行高和内边距）
    if (typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(() => {
        this.autoGrow();
        if (this.element.isConnected) this.element.dataset.mounted = "1";
      });
    }
  }

  // ==================== 对外方法 ====================

  focus(): void {
    this.textarea.focus();
  }

  setBusy(busy: boolean): void {
    this.busy = busy;
    this.updateSendState();
  }

  /**
   * 设置项目默认条件：清掉当前全部条件值，改为这份默认值（切项目时用）。
   * 用户这次手动去掉的默认条件，下次再调用本方法会重新出现。
   */
  setDefaults(d: Partial<ComposerParams>): void {
    this.applyDefaults(d);
    this.closePopover();
    this.renderConditions();
    this.updateSendState();
  }

  /** 设置资源包的产品系列（型号 / 系列下拉的来源） */
  setPackSeries(series: string[]): void {
    const previous = this.packSeries;
    this.packSeries = series.map((s) => s.trim()).filter((s) => s.length > 0);
    for (const key of ['model', 'product_series'] as const) {
      const selected = this.values[key];
      if (selected && previous.includes(selected) && !this.packSeries.includes(selected)) {
        this.values[key] = null;
        this.defaultKeys.delete(key);
      }
    }
    this.closePopover();
    this.renderConditions();
  }

  /** 把正文换成这段文字（工作台快捷入口用），光标放到末尾 */
  setText(text: string): void {
    this.textarea.value = text;
    this.textarea.dispatchEvent(new Event("input", { bubbles: true }));
    this.autoGrow();
    this.updateSendState();
    this.textarea.focus();
    this.textarea.setSelectionRange(text.length, text.length);
  }

  /** 清空正文，保留已选条件（提交成功后调用） */
  clear(): void {
    this.textarea.value = "";
    this.closePopover();
    this.autoGrow();
    this.updateSendState();
    this.textarea.focus();
  }

  // ==================== 初始化 ====================

  private bindEvents(): void {
    this.textarea.addEventListener("input", () => {
      this.autoGrow();
      this.updateSendState();
    });

    this.textarea.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        this.submit();
        return;
      }
      if (e.key === "Escape") {
        this.closePopover();
      }
    });
  }

  /**
   * 套用默认条件：先把值清空，再逐项写入，并记下哪些来自默认（打"项目默认"标记）。
   * 不做任何 DOM 渲染，由调用方接着 renderConditions。
   */
  private applyDefaults(d: Partial<ComposerParams>): void {
    this.values = emptyParams();
    this.defaultKeys.clear();

    const textKeys: Array<[ParamKey, string | null | undefined]> = [
      ["model", d.model],
      ["fault_code", d.fault_code],
      ["load_type", d.load_type],
      ["doc_type", d.doc_type],
      ["product_series", d.product_series],
    ];
    for (const [key, raw] of textKeys) {
      const text = cleanText(raw);
      if (text.length === 0) continue;
      // 逐个赋值（联合键不能直接下标赋值）
      if (key === "model") this.values.model = text;
      else if (key === "fault_code") this.values.fault_code = text;
      else if (key === "load_type") this.values.load_type = text;
      else if (key === "doc_type") this.values.doc_type = text;
      else if (key === "product_series") this.values.product_series = text;
      this.defaultKeys.add(key);
    }

    const recordId = typeof d.record_id === "number" && d.record_id > 0 ? d.record_id : null;
    if (recordId !== null) {
      this.values.record_id = recordId;
      this.defaultKeys.add("record_id");
      // 没有摘要时后台补一次，让小标签显示时间而不是记录编号
      if (!this.recordCache.has(recordId)) {
        void this.loadRecords()
          .then(() => {
            this.renderConditions();
          })
          .catch(() => {
            /* 读不到记录时小标签显示"记录 #id"，不影响使用 */
          });
      }
    }
  }

  // ==================== 类型 ====================

  setKind(kind: ComposerKind): void {
    if (this.kind === kind || !this.kinds.includes(kind)) return;
    this.kind = kind;
    this.closePopover();
    this.renderKinds();
    this.renderConditions();
    this.textarea.placeholder = this.options.placeholder ?? KIND_META[kind].placeholder;
    this.updateSendState();
  }

  private renderKinds(): void {
    for (const [kind, btn] of this.kindButtons) {
      const active = kind === this.kind;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    }
  }

  /** 当前类型可用的条件字段 */
  private fieldsFor(kind: ComposerKind): FieldDef[] {
    if (kind === "troubleshoot") {
      return [
        {
          key: "model",
          label: "型号",
          editor: "select",
          options: this.seriesOptions(),
          emptyText: "暂无可选型号，请在设置中核对当前资源包",
        },
        { key: "fault_code", label: "故障代码", editor: "fault_code" },
        { key: "load_type", label: "负载类型", editor: "select", options: LOAD_TYPE_OPTIONS },
      ];
    }
    if (kind === "lookup") {
      return [
        { key: "doc_type", label: "文档类型", editor: "select", options: DOC_TYPE_OPTIONS },
        {
          key: "product_series",
          label: "系列",
          editor: "select",
          options: this.seriesOptions(),
          emptyText: "暂无可选型号，请在设置中核对当前资源包",
        },
      ];
    }
    return [{ key: "record_id", label: "基于哪次排查", editor: "record" }];
  }

  private seriesOptions(): PopOption[] {
    return this.packSeries.map((s) => ({ value: s, label: s }));
  }

  // ==================== 条件小标签 ====================

  private renderConditions(): void {
    this.condEl.textContent = "";
    const fields = this.fieldsFor(this.kind);

    // 归入项目（只有工作台的输入框有）：放在条件最前面
    if (this.options.projectPicker) this.condEl.appendChild(this.buildProjectChip());

    // 已设置的条件：显示值，可编辑、可去掉
    for (const field of fields) {
      const value = this.values[field.key];
      if (value === null) continue;
      this.condEl.appendChild(this.buildValueChip(field));
    }

    // 还没设置的条件：一个虚线小标签，点开选
    for (const field of fields) {
      if (this.values[field.key] !== null) continue;
      this.condEl.appendChild(this.buildAddChip(field));
    }

    this.condEl.hidden = this.condEl.childElementCount === 0;
  }

  private buildValueChip(field: FieldDef): HTMLElement {
    const chip = div("cmp-chip");
    const isDefault = this.defaultKeys.has(field.key);
    if (isDefault) chip.classList.add("cmp-chip--default");

    const main = document.createElement("button");
    main.type = "button";
    main.className = "cmp-chip-main";
    main.title = `修改${field.label}`;
    main.setAttribute("aria-label", `修改${field.label}`);

    if (isDefault) {
      const src = span("cmp-chip-src");
      src.textContent = "已带入";
      main.appendChild(src);
    }
    const labelEl = span("cmp-chip-label");
    labelEl.textContent = field.label;
    const valueEl = span("cmp-chip-value");
    valueEl.textContent = this.valueLabel(field, this.values[field.key]);
    main.append(labelEl, valueEl, icon(ChevronDown, 12));
    main.setAttribute("aria-expanded", "false");
    main.setAttribute("aria-haspopup", "dialog");
    main.addEventListener("click", () => {
      this.openPopover(field, main);
    });

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "cmp-chip-x";
    removeBtn.title = isDefault ? "这一次先不用这个默认条件" : `去掉${field.label}`;
    removeBtn.setAttribute("aria-label", removeBtn.title);
    removeBtn.appendChild(icon(X, 11));
    removeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.clearValue(field.key);
    });

    chip.append(main, removeBtn);
    return chip;
  }

  /** 归入项目：未选时是虚线"＋ 归入项目"，选了后是实线"项目 · 名称 ×" */
  private buildProjectChip(): HTMLElement {
    if (this.projectId === null) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cmp-chip cmp-chip--add";
      btn.textContent = "＋ 归入项目";
      btn.append(icon(ChevronDown, 12));
      btn.setAttribute("aria-expanded", "false");
      btn.setAttribute("aria-haspopup", "dialog");
      btn.title = "把这次会话归入一个项目";
      btn.addEventListener("click", () => {
        this.openProjectPicker(btn);
      });
      return btn;
    }

    const chip = div("cmp-chip");
    const main = document.createElement("button");
    main.type = "button";
    main.className = "cmp-chip-main";
    main.title = "更换项目";
    main.setAttribute("aria-label", "更换项目");
    const labelEl = span("cmp-chip-label");
    labelEl.textContent = "项目";
    const valueEl = span("cmp-chip-value");
    valueEl.textContent = this.projectName;
    main.append(labelEl, valueEl, icon(ChevronDown, 12));
    main.setAttribute("aria-expanded", "false");
    main.setAttribute("aria-haspopup", "dialog");
    main.addEventListener("click", () => {
      this.openProjectPicker(main);
    });

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "cmp-chip-x";
    removeBtn.title = "不归入这个项目";
    removeBtn.setAttribute("aria-label", removeBtn.title);
    removeBtn.appendChild(icon(X, 11));
    removeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.clearProject();
    });

    chip.append(main, removeBtn);
    return chip;
  }

  /** 选了项目：带入它的默认型号 / 负载类型（项目没有的那一项不动；同项目页的默认条件逻辑） */
  private pickProject(project: Project): void {
    this.projectId = project.id;
    this.projectName = project.name;
    const model = cleanText(project.model);
    const loadType = cleanText(project.load_type);
    if (model.length > 0) {
      this.values.model = model;
      this.defaultKeys.add("model");
    }
    if (loadType.length > 0) {
      this.values.load_type = loadType;
      this.defaultKeys.add("load_type");
    }
    this.finishPick();
  }

  /** 去掉归入的项目：它带进来的默认条件一并去掉 */
  private clearProject(): void {
    this.projectId = null;
    this.projectName = "";
    for (const key of ["model", "load_type"] as const) {
      if (this.defaultKeys.has(key)) {
        this.values[key] = null;
        this.defaultKeys.delete(key);
      }
    }
    this.closePopover();
    this.renderConditions();
    this.updateSendState();
  }

  private buildAddChip(field: FieldDef): HTMLElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cmp-chip cmp-chip--add";
    btn.textContent = `+ ${field.label}`;
    btn.append(icon(ChevronDown, 12));
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-haspopup", "dialog");
    btn.title = `添加${field.label}`;
    btn.addEventListener("click", () => {
      this.openPopover(field, btn);
    });
    return btn;
  }

  private valueLabel(field: FieldDef, value: string | number | null): string {
    if (value === null) return "";
    if (field.key === "record_id" && typeof value === "number") return this.recordLabel(value);
    return String(value);
  }

  /** 记录小标签的显示文字：时间 · 型号 · 代码 · 现象（过长的由 CSS 截断） */
  private recordLabel(id: number): string {
    const rec = this.recordCache.get(id);
    if (!rec) return `记录 #${id}`;
    const bits = [formatShortDate(rec.created_at)];
    if (rec.model) bits.push(rec.model);
    if (rec.fault_code) bits.push(rec.fault_code);
    bits.push(rec.symptom);
    return bits.filter((s) => s.length > 0).join(" · ");
  }

  /** 记录的时间 · 型号 · 代码（不编造，没填的项不显示） */
  private recordMetaLine(rec: RecordSummary): string {
    const bits = [formatShortDate(rec.created_at)];
    if (rec.model) bits.push(rec.model);
    if (rec.fault_code) bits.push(rec.fault_code);
    return bits.join(" · ");
  }

  private clearValue(key: ParamKey): void {
    this.closePopover();
    if (key === "record_id") this.values.record_id = null;
    else if (key === "model") this.values.model = null;
    else if (key === "fault_code") this.values.fault_code = null;
    else if (key === "load_type") this.values.load_type = null;
    else if (key === "doc_type") this.values.doc_type = null;
    else if (key === "product_series") this.values.product_series = null;
    this.defaultKeys.delete(key);
    this.renderConditions();
    this.updateSendState();
  }

  private setValue(field: FieldDef, value: string | number | null): void {
    if (field.key === "record_id") {
      this.values.record_id = typeof value === "number" ? value : null;
    } else if (field.key === "model") {
      this.values.model = typeof value === "string" ? value : null;
    } else if (field.key === "fault_code") {
      this.values.fault_code = typeof value === "string" ? value : null;
    } else if (field.key === "load_type") {
      this.values.load_type = typeof value === "string" ? value : null;
    } else if (field.key === "doc_type") {
      this.values.doc_type = typeof value === "string" ? value : null;
    } else if (field.key === "product_series") {
      this.values.product_series = typeof value === "string" ? value : null;
    }
    // 用户手动选过，就不再算"项目默认"
    this.defaultKeys.delete(field.key);
  }

  // ==================== 条件浮层 ====================

  private openPopover(field: FieldDef, anchor: HTMLElement): void {
    this.showPopover(anchor, field.label, () => {
      if (field.editor === "fault_code") this.buildFaultCodePopover();
      else if (field.editor === "record") this.buildRecordPopover(field);
      else this.buildSelectPopover(field);
    });
  }

  /** 归入项目的下拉（列出 listProjects()） */
  private openProjectPicker(anchor: HTMLElement): void {
    this.showPopover(anchor, "归入项目", () => this.buildProjectPopover());
  }

  /** 统一的浮层打开：再点同一个锚点就收起来；build 负责往浮层里填内容 */
  private showPopover(anchor: HTMLElement, label: string, build: () => void): void {
    // 再点同一个标签就收起来
    if (this.popoverAnchorEl === anchor && !this.popoverEl.hidden) {
      this.closePopover();
      return;
    }
    this.closePopover();
    this.popoverAnchorEl = anchor;

    const pop = this.popoverEl;
    pop.textContent = "";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", label);
    mountDropdownPopup(pop, anchor, this.element);
    anchor.setAttribute("aria-expanded", "true");

    build();

    this.positionPopover(anchor);
    const first = this.fcInput ?? pop.querySelector<HTMLElement>('[aria-selected="true"]') ??
      pop.querySelector<HTMLElement>(".cmp-pop-item");
    (first ?? pop).focus({ preventScroll: true });

    // 点浮层外面或窗口缩放时收起
    const onOutside = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (pop.contains(target)) return;
      if (anchor.contains(target)) return;
      this.closePopover();
    };
    const onViewportChange = (event: Event) => {
      if (event.type === "scroll" && event.target instanceof Node && pop.contains(event.target)) return;
      this.closePopover();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === "Escape" || event.key === "Tab") {
        if (event.key === "Escape") event.preventDefault();
        event.stopPropagation();
        const returnTo = event.key === "Escape" && this.fcInput ? this.textarea : anchor;
        this.closePopover();
        returnTo.focus({ preventScroll: true });
      } else if (!this.fcInput && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        const choices = [...pop.querySelectorAll<HTMLButtonElement>(".cmp-pop-item")];
        if (choices.length === 0) return;
        const index = choices.findIndex(item => item === document.activeElement);
        const direction = event.key === "ArrowDown" ? 1 : -1;
        const base = index < 0 && direction < 0 ? 0 : index;
        event.preventDefault();
        event.stopPropagation();
        choices[(base + direction + choices.length) % choices.length].focus();
      }
    };
    document.addEventListener("pointerdown", onOutside, true);
    pop.addEventListener("keydown", onKeyDown);
    anchor.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    window.addEventListener("blur", onViewportChange);
    window.addEventListener("pagehide", onViewportChange);
    this.popoverCleanup = () => {
      document.removeEventListener("pointerdown", onOutside, true);
      pop.removeEventListener("keydown", onKeyDown);
      anchor.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
      window.removeEventListener("blur", onViewportChange);
      window.removeEventListener("pagehide", onViewportChange);
    };
  }

  private closePopover(): void {
    if (this.fcTimer !== null) {
      window.clearTimeout(this.fcTimer);
      this.fcTimer = null;
    }
    // 让在途的故障代码查询结果作废
    this.fcSeq++;
    if (this.popoverCleanup) {
      this.popoverCleanup();
      this.popoverCleanup = null;
    }
    this.popoverEl.hidden = true;
    this.popoverEl.remove();
    this.popoverEl.textContent = "";
    this.popoverEl.removeAttribute("role");
    this.popoverEl.removeAttribute("aria-label");
    this.popoverAnchorEl?.setAttribute("aria-expanded", "false");
    this.popoverAnchorEl = null;
    this.fcInput = null;
    this.fcListEl = null;
    this.fcHits = [];
    this.fcIndex = -1;
  }

  private positionPopover(anchor = this.popoverAnchorEl): void {
    if (anchor) placeDropdownPopup(this.popoverEl, anchor.closest(".cmp-chip") ?? anchor);
  }

  /** 项目下拉：第一项"不归入项目"（已归入时才有），然后是本机的项目；读取失败如实说 */
  private buildProjectPopover(): void {
    const list = div("cmp-pop-list");
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "选择项目");
    this.popoverEl.appendChild(list);

    const loading = div("cmp-pop-empty");
    loading.textContent = "正在读取项目…";
    list.appendChild(loading);

    void listProjects()
      .then((projects) => {
        if (!list.isConnected) return;
        list.textContent = "";
        if (this.projectId !== null) {
          list.appendChild(
            this.buildOptionItem("不归入项目", false, () => {
              this.clearProject();
            })
          );
        }
        if (projects.length === 0) {
          list.appendChild(this.emptyEl("还没有现场档案，先在左栏建档"));
          this.positionPopover();
          return;
        }
        for (const project of projects) {
          list.appendChild(
            this.buildOptionItem(project.name, project.id === this.projectId, () => {
              this.pickProject(project);
            })
          );
        }
        this.positionPopover();
      })
      .catch(() => {
        if (!list.isConnected) return;
        list.textContent = "";
        list.appendChild(this.emptyEl("读取项目失败，请稍后再试"));
        this.positionPopover();
      });
  }

  /** 单选浮层：候选列表（第一项"不限"用来清空） */
  private buildSelectPopover(field: FieldDef): void {
    const list = div("cmp-pop-list");
    list.setAttribute("role", "listbox");

    const current = this.values[field.key];
    list.appendChild(
      this.buildOptionItem("不限", current === null, () => {
        this.setValue(field, null);
        this.finishPick();
      })
    );

    const opts = field.options ?? [];
    if (opts.length === 0) {
      const empty = div("cmp-pop-empty");
      empty.textContent = field.emptyText ?? "没有可选项";
      list.appendChild(empty);
    }
    for (const opt of opts) {
      list.appendChild(
        this.buildOptionItem(opt.label, current === opt.value, () => {
          this.setValue(field, opt.value);
          this.finishPick();
        })
      );
    }

    this.popoverEl.appendChild(list);
  }

  private buildOptionItem(label: string, selected: boolean, onClick: () => void): HTMLElement {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "cmp-pop-item";
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", selected ? "true" : "false");

    const labelEl = span("cmp-pop-item-label");
    labelEl.textContent = label;
    item.appendChild(labelEl);
    if (selected) item.appendChild(icon(Check, 13));

    item.addEventListener("click", onClick);
    return item;
  }

  // ---- 记录选择器 ----

  private buildRecordPopover(field: FieldDef): void {
    const list = div("cmp-pop-list");
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "选择一次排查记录");
    const loading = div("cmp-pop-empty");
    loading.textContent = "正在读取本机排查记录…";
    list.appendChild(loading);
    this.popoverEl.appendChild(list);

    void this.loadRecords()
      .then((records) => {
        // 浮层已经关了或换了别的字段，就不再画
        if (!this.popoverEl.contains(list)) return;
        list.textContent = "";
        if (records.length === 0) {
          const empty = div("cmp-pop-empty");
          empty.textContent = "本机还没有排查记录，先在“排查故障”里问一次";
          list.appendChild(empty);
          this.positionPopover();
          return;
        }
        const current = this.values[field.key];
        for (const rec of records) {
          list.appendChild(this.buildRecordItem(rec, current === rec.id, () => {
            this.setValue(field, rec.id);
            this.finishPick();
          }));
        }
        this.positionPopover();
      })
      .catch(() => {
        if (!this.popoverEl.contains(list)) return;
        list.textContent = "";
        const err = div("cmp-pop-empty");
        err.textContent = "读取排查记录失败，请稍后再试";
        list.appendChild(err);
        this.positionPopover();
      });
  }

  private buildRecordItem(rec: RecordSummary, selected: boolean, onClick: () => void): HTMLElement {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "cmp-pop-item cmp-pop-record";
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", selected ? "true" : "false");

    const meta = span("cmp-pop-record-meta");
    meta.textContent = this.recordMetaLine(rec);
    const symptom = span("cmp-pop-record-symptom");
    symptom.textContent = rec.symptom;
    const text = span("cmp-pop-record-text");
    text.append(meta, symptom);
    item.append(text);
    if (selected) item.appendChild(icon(Check, 13));
    item.title = `${meta.textContent} · ${rec.symptom}`;
    item.addEventListener("click", onClick);
    return item;
  }

  /** 从本机读排查记录（每次打开选择器都重读，保证是新的） */
  private async loadRecords(): Promise<RecordSummary[]> {
    const records = await hideAiModelNames(await listRecords(RECORD_LIMIT), this.packSeries);
    this.recordCache.clear();
    for (const rec of records) this.recordCache.set(rec.id, rec);
    return records;
  }

  // ---- 故障代码提示（规则沿用 F20） ----

  private buildFaultCodePopover(): void {
    const wrap = div("cmp-pop-wrap");

    const input = document.createElement("input");
    input.type = "text";
    input.className = "cmp-pop-input";
    input.spellcheck = false;
    input.placeholder = "输入故障代码";
    input.setAttribute("aria-label", "故障代码");
    wrap.appendChild(input);

    const listEl = div("cmp-pop-list");
    listEl.setAttribute("role", "listbox");
    listEl.setAttribute("aria-label", "资源包里的故障代码");
    wrap.appendChild(listEl);

    const hintRow = div("cmp-pop-hint");
    hintRow.textContent = "↑↓ 选择 · Enter 选中 · Esc 关闭";
    wrap.appendChild(hintRow);

    this.popoverEl.appendChild(wrap);
    this.fcInput = input;
    this.fcListEl = listEl;
    this.fcHits = [];
    this.fcIndex = -1;

    input.addEventListener("input", () => {
      if (this.fcTimer !== null) {
        window.clearTimeout(this.fcTimer);
        this.fcTimer = null;
      }
      const text = input.value.trim();
      if (text.length === 0) {
        this.fcSeq++;
        this.fcHits = [];
        this.fcIndex = -1;
        this.renderFaultCodeList();
        return;
      }
      this.fcTimer = window.setTimeout(() => {
        this.fcTimer = null;
        void this.queryFaultCodes(text);
      }, FAULT_CODE_DEBOUNCE_MS);
    });

    input.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        this.moveFaultCodeSelection(1);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        this.moveFaultCodeSelection(-1);
        return;
      }
      if (e.key === "Enter") {
        // Enter 只选中代码，不提交（提交用 Ctrl+Enter）
        e.preventDefault();
        if (this.fcIndex >= 0 && this.fcIndex < this.fcHits.length) {
          this.pickFaultCode(this.fcHits[this.fcIndex].code);
        }
        return;
      }
    });

    // 带出已有的代码并立刻查一次
    const existing = this.values.fault_code ?? "";
    input.value = existing;
    if (existing.trim().length > 0) {
      void this.queryFaultCodes(existing.trim());
    } else {
      this.renderFaultCodeList();
    }
  }

  /** 当前是否按型号筛代码（型号来自项目条件且在资源包系列里） */
  private faultCodeSeries(): string | null {
    const model = this.values.model;
    if (model !== null && this.packSeries.includes(model)) return model;
    return null;
  }

  private async queryFaultCodes(queryText: string): Promise<void> {
    const listEl = this.fcListEl;
    if (!listEl) return;
    const seq = ++this.fcSeq;

    try {
      const hits = await listFaultCodes(this.faultCodeSeries(), queryText, FAULT_CODE_LIMIT);
      if (seq !== this.fcSeq || this.fcListEl !== listEl) return;
      if (!this.fcInput || this.fcInput.value.trim() !== queryText) return;
      this.fcHits = hits.slice(0, FAULT_CODE_LIMIT);
      this.fcIndex = -1;
      this.renderFaultCodeList();
    } catch {
      if (seq !== this.fcSeq || this.fcListEl !== listEl) return;
      this.fcHits = [];
      this.fcIndex = -1;
      this.renderFaultCodeList("读不到资源包的代码表，可以手动输入代码");
    }
  }

  private renderFaultCodeList(errorText?: string): void {
    const listEl = this.fcListEl;
    if (!listEl) return;
    listEl.textContent = "";

    if (errorText) {
      listEl.appendChild(this.emptyEl(errorText));
      this.positionPopover();
      return;
    }
    if (this.fcHits.length === 0) {
      const typed = this.fcInput ? this.fcInput.value.trim().length > 0 : false;
      listEl.appendChild(
        this.emptyEl(typed ? "资源包里没有匹配的代码，仍可以手动输入" : "输入代码的一部分，从资源包的代码表里选")
      );
      this.positionPopover();
      return;
    }

    const showSeries = this.faultCodeSeries() === null;
    this.fcHits.forEach((hit, index) => {
      const item = div("cmp-fc-item");
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", "false");

      const codeEl = span("cmp-fc-code");
      codeEl.textContent = hit.code;
      item.appendChild(codeEl);

      if (hit.name && hit.name.trim().length > 0) {
        const sep = span("cmp-fc-sep");
        sep.textContent = "·";
        const nameEl = span("cmp-fc-name");
        nameEl.textContent = hit.name.trim();
        item.append(sep, nameEl);
      }
      if (showSeries && hit.product_series && hit.product_series.trim().length > 0) {
        const seriesEl = span("cmp-fc-series");
        seriesEl.textContent = hit.product_series.trim();
        item.appendChild(seriesEl);
      }

      item.addEventListener("mouseenter", () => {
        this.fcIndex = index;
        this.updateFaultCodeActive();
      });
      item.addEventListener("click", () => {
        this.pickFaultCode(hit.code);
      });
      listEl.appendChild(item);
    });
    this.positionPopover();
    this.updateFaultCodeActive();
  }

  private emptyEl(text: string): HTMLElement {
    const el = div("cmp-pop-empty");
    el.textContent = text;
    return el;
  }

  private moveFaultCodeSelection(delta: number): void {
    if (this.fcHits.length === 0) return;
    const next = this.fcIndex + delta;
    if (next < 0) this.fcIndex = this.fcHits.length - 1;
    else if (next >= this.fcHits.length) this.fcIndex = 0;
    else this.fcIndex = next;
    this.updateFaultCodeActive();
  }

  private updateFaultCodeActive(): void {
    const listEl = this.fcListEl;
    if (!listEl) return;
    const items = listEl.children;
    for (let i = 0; i < items.length; i++) {
      const item = items[i] as HTMLElement;
      if (!item.classList.contains("cmp-fc-item")) continue;
      const active = i === this.fcIndex;
      item.classList.toggle("is-active", active);
      item.setAttribute("aria-selected", active ? "true" : "false");
      if (active && typeof item.scrollIntoView === "function") {
        item.scrollIntoView({ block: "nearest" });
      }
    }
  }

  private pickFaultCode(code: string): void {
    const field = this.fieldsFor(this.kind).find((f) => f.key === "fault_code");
    if (field) this.setValue(field, code);
    this.closePopover();
    this.renderConditions();
    this.updateSendState();
    this.textarea.focus();
  }

  /** 选好一个条件后收起浮层，交回正文 */
  private finishPick(): void {
    this.closePopover();
    this.renderConditions();
    this.updateSendState();
    this.textarea.focus();
  }

  // ==================== 正文高度 ====================

  /** 会话输入框按内容自动增高，最多显示六行。 */
  private autoGrow(): void {
    const el = this.textarea;
    el.style.height = "auto";

    const styles = window.getComputedStyle(el);
    const lineHeight = parseFloat(styles.lineHeight);
    const padTop = parseFloat(styles.paddingTop);
    const padBottom = parseFloat(styles.paddingBottom);
    const lh = Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight : 22;
    const pt = Number.isFinite(padTop) ? padTop : 0;
    const pb = Number.isFinite(padBottom) ? padBottom : 0;
    const borderY = Math.max(0, el.offsetHeight - el.clientHeight);

    const minLines = 1;
    const maxLines = 6;

    const contentH = Math.max(0, el.scrollHeight - pt - pb);
    const lines = Math.round(contentH / lh);
    const usedLines = Math.min(maxLines, Math.max(minLines, lines));

    el.style.height = `${usedLines * lh + pt + pb + borderY}px`;
    el.style.overflowY = lines > maxLines ? "auto" : "hidden";
  }

  // ==================== 提交 ====================

  /** 还缺什么（返回提示文字；null 表示可以发送） */
  private missingReason(): string | null {
    if (this.kind === "report" || this.kind === "case") {
      if (this.values.record_id === null) return "先选一次排查记录";
      return null; // 正文可选，作为补充说明
    }
    if (this.textarea.value.trim().length === 0) {
      return this.kind === "troubleshoot" ? "写一句故障现象再发送" : "输入要查的关键词再发送";
    }
    return null;
  }

  private updateSendState(): void {
    const missing = this.missingReason();
    const blocked = this.busy || missing !== null;

    this.sendBtn.disabled = blocked;
    this.sendBtn.setAttribute("aria-disabled", blocked ? "true" : "false");
    this.element.classList.toggle("is-busy", this.busy);
    const hint = this.busy ? "正在检索…" : (missing ?? "");
    this.hintEl.textContent = hint;
    this.hintEl.hidden = hint.length === 0;

    this.renderSendIcon();
  }

  private renderSendIcon(): void {
    const state = this.busy;
    if (this.sendIconBusy === state) return;
    this.sendIconBusy = state;
    this.sendBtn.textContent = "";
    const svg = icon(this.busy ? Loader2 : ArrowUp, 16);
    if (state === true) svg.classList.add("cmp-spinning");
    this.sendBtn.appendChild(svg);
  }

  private submit(): void {
    if (this.busy) return;
    if (this.missingReason() !== null) {
      // 提示缺什么，不发出去
      this.updateSendState();
      return;
    }
    this.closePopover();

    const v = this.values;
    const params = emptyParams();
    if (this.kind === "troubleshoot") {
      params.model = v.model;
      params.fault_code = v.fault_code;
      params.load_type = v.load_type;
    } else if (this.kind === "lookup") {
      params.doc_type = v.doc_type;
      params.product_series = v.product_series;
    } else {
      params.record_id = v.record_id;
    }

    const result = this.options.onSubmit({
      kind: this.kind,
      text: this.textarea.value.trim(),
      params,
      project_id: this.options.projectPicker ? this.projectId : null,
    });
    if (result instanceof Promise) {
      // 失败的提示由调用方在 onSubmit 里处理，这里只避免未处理的 rejection
      void result.catch(() => {
        /* 由调用方处理 */
      });
    }
  }
}

/**
 * 创建一个会话输入框
 * @param opts 可选的会话类型、项目默认条件、提交回调
 */
export function createComposer(opts: ComposerOptions): ComposerHandle {
  return new ComposerController(opts);
}
