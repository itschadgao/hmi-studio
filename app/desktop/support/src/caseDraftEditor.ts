import { confirmedSymptom } from './intakeRecord';
import { recordSourceText } from "./packSource";
import { isDemoRecord } from "./recordSource";
import { draftChanged } from "./host";
import { createSelectMenu, type SelectMenuHandle } from "./selectMenu";
// 案例草稿编辑器（F29）：案例沉淀页编辑态与会话右侧面板"案例"标签（F28）共用的组件。
// 字段、预填规则（T15）、疑似敏感信息检查、脱敏确认、存为草稿、导出案例都在这里；
// 内容只来自本机排查记录和用户自己填写的文字，不编造型号、故障代码、参数和页码。
// 保存是手动点"存为草稿"（与 F13/T15 的现有行为一致，不自动写库）。
// 纯 DOM 操作（createElement + textContent），不拼 HTML 字符串、不用浏览器原生对话框，不加载网络资源。

import "./styles/cases-extra.css";

import { exportCase, getRecord, loadCaseDraft, saveCaseDraft } from "./api";
import { icon, Check, TriangleAlert } from "./icons";
import { localIsoNow } from "./time";
import { CaseDraft, Record as TroubleRecord } from "./types";
import { showToast } from "./ui";

export interface CaseDraftEditorOptions {
  /** 侧栏模式：单列、字号小一档、隐藏"返回列表"（本组件没有返回按钮，由调用方页面负责） */
  compact?: boolean;
  getSessionId?: () => number | null;
  getProjectSensitiveTerms?: () => string[];
  confirmReplace?: () => Promise<boolean>;
  /** "查看原排查结果"；不传就不显示 */
  onOpenRecord?: (recordId: number) => void;
  /** 保存草稿后（列表刷新用） */
  onSaved?: (recordId: number) => void;
  /** 导出成功后（列表刷新用） */
  onExported?: (recordId: number, path: string) => void;
}

export interface CaseDraftEditorHandle {
  element: HTMLElement;
  /** 载入或新建草稿（按 T15 规则从记录预填）；null 显示空状态 */
  load(recordId: number | null): Promise<void>;
  /** 是否有未保存的修改（切换记录 / 标签前提示用） */
  applyExternal(recordId: number, fields: CaseDraft): void;
  isDirty(): boolean;
  refreshSensitiveInfo(): void;
}

/** 负载类型的可选项（与 T15 的故障排查表单一致） */
const LOAD_TYPES = ["风机水泵", "传送带", "提升起重", "其他"];

/** 匹配具体风险片段，由工程师核对是否属于敏感信息。 */
function checkSensitiveInfo(texts: string[], extraTerms: string[]): string[] {
  const combined = texts.join("\n");
  const matches = new Set<string>();
  const checks: Array<[string, RegExp]> = [
    ["手机号", /(?<!\d)1[3-9]\d{9}(?!\d)/g],
    ["座机号", /(?<!\d)0\d{2,3}-?\d{7,8}(?!\d)/g],
    ["邮箱", /[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+/g],
    ["身份证号", /(?<!\d)\d{17}[\dXx](?![\dXx])/g],
    ["IPv4 地址", /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g],
    ["企业或厂区名称", /[\p{L}\p{N}（）()·-]{0,24}(?:有限公司|集团|股份|科技|重工|电厂|水务|石化|钢厂)/gu],
  ];
  for (const [label, pattern] of checks) {
    for (const match of combined.matchAll(pattern)) {
      const value = match[0];
      if (label === "IPv4 地址" && value.split(".").some(part => Number(part) > 255)) continue;
      matches.add(label + "（" + value + "）");
    }
  }
  for (const raw of extraTerms) {
    const term = raw.trim();
    if (term && combined.includes(term)) matches.add("项目客户或现场名称（" + term + "）");
  }
  return [...matches];
}

/**
 * 根据故障码与现象计算默认标题
 * 规则：故障码 + 空格 + 现象前 20 个字（去掉首尾空白）
 */
function computeDefaultTitle(faultCode: string | null, symptom: string): string {
  const code = (faultCode || "").trim();
  // Intake records start with a field name. Only its value belongs in a title.
  const first = (symptom || "").trim().split(/\r?\n/)[0].replace(/^现场现象：/, "");
  const sym = first.slice(0, 20).trim();
  if (code && sym) {
    return `${code} ${sym}`.trim();
  } else if (code) {
    return code;
  } else {
    return sym;
  }
}

/** 清空子节点（逐个移除，不拼 HTML） */
function clearChildren(el: HTMLElement): void {
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

class CaseDraftEditorController {
  private options: CaseDraftEditorOptions;
  private compact: boolean;
  private element: HTMLElement;

  // ---- 数据 ----
  private activeId: number | null = null;
  private dirty = false;
  private loadSeq = 0;
  private revision = 0;
  private extractNotice!: HTMLElement;

  // ---- DOM：头部 ----
  private titleEl!: HTMLElement;
  private subtitleEl!: HTMLElement;
  private savedPillEl!: HTMLElement;
  private savedTextEl!: HTMLElement;
  private emptyStateEl!: HTMLElement;
  private workspaceEl!: HTMLElement;

  // ---- DOM：表单 ----
  private titleInput!: HTMLInputElement;
  private modelInput!: HTMLInputElement;
  private codeInput!: HTMLInputElement;
  private loadTypeSelect!: SelectMenuHandle;
  private loadTypeValue = "";
  private symptomTextarea!: HTMLTextAreaElement;
  private rootCauseTextarea!: HTMLTextAreaElement;
  private resolutionTextarea!: HTMLTextAreaElement;
  private desensitizeCheckbox!: HTMLInputElement;
  private sensitiveWarningBox!: HTMLElement;
  private btnSaveDraft!: HTMLButtonElement;
  private btnExport!: HTMLButtonElement;
  private btnViewRecord!: HTMLButtonElement;
  private disabledReasonEl!: HTMLElement;
  private exportResultBox!: HTMLElement;

  // ---- DOM：右栏来源记录 ----
  private sourceRecordLine1!: HTMLElement;
  private sourceRecordLine2!: HTMLElement;

  constructor(options: CaseDraftEditorOptions) {
    this.options = options;
    this.compact = options.compact === true;

    this.element = document.createElement("div");
    this.element.className = "case-draft-editor";
    if (this.compact) {
      this.element.classList.add("case-draft-editor--compact");
    }
    this.element.setAttribute("aria-label", "案例草稿");

    this.buildHead();
    this.buildEmptyState();

    this.workspaceEl = document.createElement("div");
    this.workspaceEl.className = "case-page-workspace";
    this.workspaceEl.appendChild(this.buildForm());
    this.workspaceEl.appendChild(this.buildRightColumn());
    this.workspaceEl.style.display = "none";
    this.element.appendChild(this.workspaceEl);

    this.updateActions();
    this.checkSensitiveAndValidate();
  }

  /** 组件根节点 */
  public getElement(): HTMLElement {
    return this.element;
  }

  // =================== 头部 ===================

  /** 头部：案例标题（实时跟随输入框）+ 草稿已保存状态 + 来源日期 */
  private buildHead(): void {
    const head = document.createElement("div");
    head.className = "cases-edit-head case-draft-editor-head";

    const titleRow = document.createElement("div");
    titleRow.className = "case-draft-editor-head-row";

    this.titleEl = document.createElement("h1");
    this.titleEl.className = "page-title";
    this.titleEl.textContent = "未命名案例";
    titleRow.appendChild(this.titleEl);

    // "草稿已保存 · HH:MM"（原来在案例页顶部条，现在与编辑器一起走，侧栏里也能看到）
    this.savedPillEl = document.createElement("div");
    this.savedPillEl.className = "case-draft-status-pill";
    this.savedPillEl.style.display = "none";

    const checkIc = icon(Check, 14);
    checkIc.classList.add("draft-check-icon");
    this.savedPillEl.appendChild(checkIc);

    this.savedTextEl = document.createElement("span");
    this.savedTextEl.className = "draft-status-text";
    this.savedPillEl.appendChild(this.savedTextEl);

    titleRow.appendChild(this.savedPillEl);
    head.appendChild(titleRow);

    this.subtitleEl = document.createElement("div");
    this.subtitleEl.className = "cases-edit-subtitle";
    head.appendChild(this.subtitleEl);

    this.element.appendChild(head);
  }

  /** 没有指定记录时的空状态（会话右侧面板打开"案例"标签、还没选记录） */
  private buildEmptyState(): void {
    this.emptyStateEl = document.createElement("div");
    this.emptyStateEl.className = "case-draft-editor-empty";

    const emptyTitle = document.createElement("div");
    emptyTitle.className = "case-draft-editor-empty-title";
    emptyTitle.textContent = "选择一条排查记录后整理案例";

    const emptyDesc = document.createElement("p");
    emptyDesc.className = "case-draft-editor-empty-desc";
    emptyDesc.textContent =
      "从排查记录带入型号、故障代码和故障现象；补全最终原因和处理过程，核对脱敏后导出，交给审核人。";

    this.emptyStateEl.append(emptyTitle, emptyDesc);
    this.element.appendChild(this.emptyStateEl);
  }

  // =================== 表单 ===================

  /** 表单区（基本信息 / 排查经过 / 脱敏确认 + 底部操作条） */
  private buildForm(): HTMLElement {
    const formCard = document.createElement("section");
    formCard.className = "case-form-card";
    this.extractNotice = document.createElement("p");
    this.extractNotice.className = "docs-review-notice";
    this.extractNotice.setAttribute("role", "status");
    this.extractNotice.hidden = true;
    formCard.appendChild(this.extractNotice);

    // ---------- 组 1：基本信息 ----------
    const group1 = document.createElement("div");
    group1.className = "case-form-group-section";

    const group1Header = document.createElement("div");
    group1Header.className = "case-group-header-label";
    group1Header.textContent = "基本信息";
    group1.appendChild(group1Header);

    // 案例标题（必填）
    const titleGroup = document.createElement("div");
    titleGroup.className = "form-group";
    const titleLabel = document.createElement("label");
    titleLabel.className = "form-label";
    titleLabel.textContent = "案例标题 ";
    const req1 = document.createElement("span");
    req1.className = "required-star";
    req1.textContent = "*";
    titleLabel.appendChild(req1);
    titleGroup.appendChild(titleLabel);

    this.titleInput = document.createElement("input");
    this.titleInput.type = "text";
    this.titleInput.className = "input case-input";
    this.titleInput.placeholder = "简述故障核心与排查结果";
    this.titleInput.autocomplete = "off";
    titleGroup.appendChild(this.titleInput);
    group1.appendChild(titleGroup);

    // 产品型号、故障代码（等宽）、负载类型三列 grid
    const metaGrid = document.createElement("div");
    metaGrid.className = "case-meta-3grid";

    const modelGroup = document.createElement("div");
    modelGroup.className = "form-group";
    const modelLabel = document.createElement("label");
    modelLabel.className = "form-label";
    modelLabel.textContent = "产品型号";
    modelGroup.appendChild(modelLabel);
    this.modelInput = document.createElement("input");
    this.modelInput.type = "text";
    this.modelInput.className = "input case-input";
    this.modelInput.placeholder = "如 DEMO-100";
    this.modelInput.autocomplete = "off";
    modelGroup.appendChild(this.modelInput);
    metaGrid.appendChild(modelGroup);

    const codeGroup = document.createElement("div");
    codeGroup.className = "form-group";
    const codeLabel = document.createElement("label");
    codeLabel.className = "form-label";
    codeLabel.textContent = "故障代码";
    codeGroup.appendChild(codeLabel);
    this.codeInput = document.createElement("input");
    this.codeInput.type = "text";
    this.codeInput.className = "input case-input input-mono";
    this.codeInput.placeholder = "如 D.OC1";
    this.codeInput.autocomplete = "off";
    codeGroup.appendChild(this.codeInput);
    metaGrid.appendChild(codeGroup);

    const loadGroup = document.createElement("div");
    loadGroup.className = "form-group";
    const loadLabel = document.createElement("label");
    loadLabel.className = "form-label";
    loadLabel.textContent = "负载类型";
    loadGroup.appendChild(loadLabel);

    this.loadTypeSelect = createSelectMenu({ ariaLabel: "负载类型", width: "full", value: "", options: [{ value: "", label: "负载类型（可选）" }, ...LOAD_TYPES.map(value => ({ value, label: value }))], onChange: value => { this.loadTypeValue = value; this.desensitizeCheckbox.checked = false; this.checkSensitiveAndValidate(); this.titleEl.textContent = this.titleInput.value.trim() || "未命名案例"; this.setDirty(true); } });
    loadGroup.appendChild(this.loadTypeSelect.element);
    metaGrid.appendChild(loadGroup);

    group1.appendChild(metaGrid);
    formCard.appendChild(group1);

    const div1 = document.createElement("div");
    div1.className = "case-section-divider";
    formCard.appendChild(div1);

    // ---------- 组 2：排查经过 ----------
    const group2 = document.createElement("div");
    group2.className = "case-form-group-section";

    const group2Header = document.createElement("div");
    group2Header.className = "case-group-header-label";
    group2Header.textContent = "排查经过";
    group2.appendChild(group2Header);

    const symptomGroup = document.createElement("div");
    symptomGroup.className = "form-group";
    const symptomLabel = document.createElement("label");
    symptomLabel.className = "form-label";
    symptomLabel.textContent = "故障现象 ";
    const req2 = document.createElement("span");
    req2.className = "required-star";
    req2.textContent = "*";
    symptomLabel.appendChild(req2);
    symptomGroup.appendChild(symptomLabel);

    this.symptomTextarea = document.createElement("textarea");
    this.symptomTextarea.className = "textarea case-textarea";
    this.symptomTextarea.placeholder = "详细描述现场发生的故障现象、报警时机及工况";
    symptomGroup.appendChild(this.symptomTextarea);
    group2.appendChild(symptomGroup);

    const rootCauseGroup = document.createElement("div");
    rootCauseGroup.className = "form-group";
    const rootCauseLabel = document.createElement("label");
    rootCauseLabel.className = "form-label";
    rootCauseLabel.textContent = "最终原因 ";
    const req3 = document.createElement("span");
    req3.className = "required-star";
    req3.textContent = "*";
    rootCauseLabel.appendChild(req3);
    rootCauseGroup.appendChild(rootCauseLabel);

    this.rootCauseTextarea = document.createElement("textarea");
    this.rootCauseTextarea.className = "textarea case-textarea";
    this.rootCauseTextarea.placeholder =
      "现场最终查明的根本原因（例如：电机内部接线虚接造成启动瞬时过流）";
    rootCauseGroup.appendChild(this.rootCauseTextarea);
    group2.appendChild(rootCauseGroup);

    const resolutionGroup = document.createElement("div");
    resolutionGroup.className = "form-group";
    const resolutionLabel = document.createElement("label");
    resolutionLabel.className = "form-label";
    resolutionLabel.textContent = "处理过程 ";
    const req4 = document.createElement("span");
    req4.className = "required-star";
    req4.textContent = "*";
    resolutionLabel.appendChild(req4);
    resolutionGroup.appendChild(resolutionLabel);

    this.resolutionTextarea = document.createElement("textarea");
    this.resolutionTextarea.className = "textarea case-textarea";
    this.resolutionTextarea.placeholder = "详细处理步骤、参数修改及更换部件等处理手段";
    resolutionGroup.appendChild(this.resolutionTextarea);
    group2.appendChild(resolutionGroup);

    formCard.appendChild(group2);

    const div2 = document.createElement("div");
    div2.className = "case-section-divider";
    formCard.appendChild(div2);

    // ---------- 组 3：脱敏确认 ----------
    const group3 = document.createElement("div");
    group3.className = "case-form-group-section";

    const group3Header = document.createElement("div");
    group3Header.className = "case-group-header-label";
    group3Header.textContent = "脱敏确认";
    group3.appendChild(group3Header);

    this.sensitiveWarningBox = document.createElement("div");
    this.sensitiveWarningBox.className = "case-safety-alert";
    this.sensitiveWarningBox.style.display = "none";
    group3.appendChild(this.sensitiveWarningBox);

    const desensitizeBox = document.createElement("div");
    desensitizeBox.className = "case-desensitize-box";

    const checkLabel = document.createElement("label");
    checkLabel.className = "checkbox-label";

    this.desensitizeCheckbox = document.createElement("input");
    this.desensitizeCheckbox.type = "checkbox";
    this.desensitizeCheckbox.className = "case-checkbox";
    checkLabel.appendChild(this.desensitizeCheckbox);

    const checkText = document.createElement("span");
    checkText.className = "checkbox-text";
    checkText.textContent = "已删除客户名称、联系方式等敏感信息";
    checkLabel.appendChild(checkText);

    desensitizeBox.appendChild(checkLabel);

    const reviewNotice = document.createElement("p");
    reviewNotice.className = "case-review-notice";
    reviewNotice.textContent = "导出后由审核人核对，审核通过后才会加入下一版资源包。";
    desensitizeBox.appendChild(reviewNotice);

    group3.appendChild(desensitizeBox);
    formCard.appendChild(group3);

    // ---------- 底部操作条 ----------
    const actionsRow = document.createElement("div");
    actionsRow.className = "case-form-actions-row";

    this.btnSaveDraft = document.createElement("button");
    this.btnSaveDraft.type = "button";
    this.btnSaveDraft.className = "btn btn-case-draft";
    this.btnSaveDraft.textContent = "存为草稿";
    actionsRow.appendChild(this.btnSaveDraft);

    this.btnExport = document.createElement("button");
    this.btnExport.type = "button";
    this.btnExport.className = "btn btn-primary btn-case-export";
    this.btnExport.textContent = "导出案例文件";
    this.btnExport.disabled = true;
    actionsRow.appendChild(this.btnExport);

    this.disabledReasonEl = document.createElement("span");
    this.disabledReasonEl.className = "case-disabled-reason";
    actionsRow.appendChild(this.disabledReasonEl);

    // "查看原排查结果"只在调用方给了回调时显示（侧栏模式也能用）
    this.btnViewRecord = document.createElement("button");
    this.btnViewRecord.type = "button";
    this.btnViewRecord.className = "btn-link-action case-view-record-btn";
    this.btnViewRecord.textContent = "查看原排查结果";
    this.btnViewRecord.disabled = true;
    if (this.options.onOpenRecord) {
      this.btnViewRecord.addEventListener("click", () => {
        const recordId = this.activeId;
        if (recordId === null) return;
        this.options.onOpenRecord?.(recordId);
      });
    }
    if (this.options.onOpenRecord) {
      actionsRow.appendChild(this.btnViewRecord);
    }

    formCard.appendChild(actionsRow);

    this.exportResultBox = document.createElement("div");
    this.exportResultBox.className = "case-export-success-box";
    this.exportResultBox.style.display = "none";
    formCard.appendChild(this.exportResultBox);

    // 事件绑定：任何输入都重新校验，并标记"有未保存的修改"
    const handleInput = (event: Event): void => {
      if (event.target !== this.desensitizeCheckbox) this.desensitizeCheckbox.checked = false;
      this.checkSensitiveAndValidate();
      this.titleEl.textContent = this.titleInput.value.trim() || "未命名案例";
      this.setDirty(true);
    };

    this.titleInput.addEventListener("input", handleInput);
    this.modelInput.addEventListener("input", handleInput);
    this.codeInput.addEventListener("input", handleInput);
    this.symptomTextarea.addEventListener("input", handleInput);
    this.rootCauseTextarea.addEventListener("input", handleInput);
    this.resolutionTextarea.addEventListener("input", handleInput);
    this.desensitizeCheckbox.addEventListener("change", handleInput);

    this.btnSaveDraft.addEventListener("click", () => {
      void this.handleSaveDraft();
    });
    this.btnExport.addEventListener("click", () => {
      void this.handleExport();
    });

    return formCard;
  }

  // =================== 右栏 ===================

  /** 右栏：来源记录 / 经验闭环 / 导出位置（compact 模式由样式隐藏） */
  private buildRightColumn(): HTMLElement {
    const rightSide = document.createElement("aside");
    rightSide.className = "case-right-column";

    // ---------- 来源记录 ----------
    const cardSource = document.createElement("section");
    cardSource.className = "case-side-card";

    const sourceHeader = document.createElement("h2");
    sourceHeader.className = "case-side-card-title";
    sourceHeader.textContent = "来源记录";
    cardSource.appendChild(sourceHeader);

    this.sourceRecordLine1 = document.createElement("div");
    this.sourceRecordLine1.className = "source-record-line1";
    cardSource.appendChild(this.sourceRecordLine1);

    this.sourceRecordLine2 = document.createElement("div");
    this.sourceRecordLine2.className = "source-record-line2";
    cardSource.appendChild(this.sourceRecordLine2);

    rightSide.appendChild(cardSource);

    // ---------- 经验闭环 ----------
    const cardLoop = document.createElement("section");
    cardLoop.className = "case-side-card";

    const loopHeader = document.createElement("h2");
    loopHeader.className = "case-side-card-title";
    loopHeader.textContent = "经验闭环";
    cardLoop.appendChild(loopHeader);

    const stepsContainer = document.createElement("div");
    stepsContainer.className = "case-steps-container";

    const stepDefs = [
      {
        step: 1,
        title: "工程师提问",
        desc: "输入型号、故障码和现象",
        state: "done",
      },
      {
        step: 2,
        title: "检索相关资料",
        desc: "从手册、故障代码表和历史案例中检索",
        state: "done",
      },
      {
        step: 3,
        title: "现场解决后沉淀",
        desc: "整理成案例，人工核对脱敏",
        state: "current",
      },
      {
        step: 4,
        title: "审核后入库",
        desc: "审核通过后加入下一版资源包",
        state: "pending",
      },
    ];

    stepDefs.forEach((s, idx) => {
      const stepItem = document.createElement("div");
      stepItem.className = `case-step-item step-${s.state}`;

      const markerCol = document.createElement("div");
      markerCol.className = "step-marker-col";

      const dotEl = document.createElement("div");
      dotEl.className = "step-dot";

      if (s.state === "done") {
        dotEl.appendChild(icon(Check, 12));
      } else {
        dotEl.textContent = String(s.step);
      }
      markerCol.appendChild(dotEl);

      if (idx < stepDefs.length - 1) {
        const lineEl = document.createElement("div");
        lineEl.className = "step-v-line";
        markerCol.appendChild(lineEl);
      }

      stepItem.appendChild(markerCol);

      const textCol = document.createElement("div");
      textCol.className = "step-text-col";

      const titleEl = document.createElement("div");
      titleEl.className = "step-title";
      if (s.state === "current") {
        titleEl.textContent = `${s.title} · 当前`;
      } else {
        titleEl.textContent = s.title;
      }
      textCol.appendChild(titleEl);

      const descEl = document.createElement("div");
      descEl.className = "step-desc";
      descEl.textContent = s.desc;
      textCol.appendChild(descEl);

      stepItem.appendChild(textCol);
      stepsContainer.appendChild(stepItem);
    });

    cardLoop.appendChild(stepsContainer);
    rightSide.appendChild(cardLoop);

    // ---------- 导出位置 ----------
    const cardExportPath = document.createElement("section");
    cardExportPath.className = "case-side-card";

    const exportLocHeader = document.createElement("h2");
    exportLocHeader.className = "case-side-card-title";
    exportLocHeader.textContent = "导出位置";
    cardExportPath.appendChild(exportLocHeader);

    const locPath = document.createElement("div");
    locPath.className = "case-export-loc-path";
    locPath.textContent = "本项目数据目录 / 导出 / 案例导出";
    cardExportPath.appendChild(locPath);

    const locDesc = document.createElement("p");
    locDesc.className = "case-export-loc-desc";
    locDesc.textContent =
      "导出的文件交给审核人，不会自动入库。文件名重复时自动加后缀，不会覆盖已有文件。";
    cardExportPath.appendChild(locDesc);

    rightSide.appendChild(cardExportPath);

    return rightSide;
  }

  // =================== 载入 ===================

  /**
   * 载入某条排查记录的案例草稿；传 null 回到空状态。
   * 有草稿时优先用草稿，没有草稿时按 T15 规则从记录预填（最终原因、处理过程留空）。
   */
  public async load(recordId: number | null): Promise<void> {
    this.extractNotice.hidden = true;
    if (recordId === null) {
      this.loadSeq += 1;
      this.activeId = null;
      this.titleEl.textContent = "未命名案例";
      this.subtitleEl.textContent = "";
      this.savedPillEl.style.display = "none";
      this.hideExportResult();
      this.resetFields();
      this.renderSourceRecord(null);
      this.workspaceEl.style.display = "none";
      this.emptyStateEl.style.display = "flex";
      this.checkSensitiveAndValidate();
      this.updateActions();
      this.setDirty(false);
      delete this.element.dataset.recordId;
      return;
    }

    const seq = ++this.loadSeq;
    this.activeId = recordId;
    this.element.dataset.recordId = String(recordId);
    this.emptyStateEl.style.display = "none";
    this.workspaceEl.style.display = "grid";
    this.savedPillEl.style.display = "none";
    this.hideExportResult();

    // 读取记录用于预填与右侧"来源记录"
    let rec: TroubleRecord | null = null;
    try {
      rec = await getRecord(recordId);
    } catch (err) {
      console.warn("案例草稿：读取排查记录出错:", err);
    }
    if (seq !== this.loadSeq) return;

    this.subtitleEl.textContent =
      rec && rec.created_at && rec.created_at.length >= 10
        ? `来自 ${rec.created_at.slice(0, 10)} 的排查记录`
        : "";
    if (isDemoRecord(rec)) this.subtitleEl.textContent += " · 仅供演示";
    this.renderSourceRecord(rec);

    // 尝试读取已有草稿
    let draft: CaseDraft | null = null;
    try {
      draft = await loadCaseDraft(recordId);
    } catch (err) {
      console.warn("案例草稿：读取草稿出错:", err);
    }
    if (seq !== this.loadSeq) return;

    if (draft) {
      // 优先使用草稿
      this.titleInput.value = draft.title || "";
      this.modelInput.value = draft.model || "";
      this.codeInput.value = draft.fault_code || "";
      this.loadTypeValue = draft.load_type || ""; this.loadTypeSelect.setValue(this.loadTypeValue);
      this.symptomTextarea.value = draft.symptom || "";
      this.rootCauseTextarea.value = draft.root_cause || "";
      this.resolutionTextarea.value = draft.resolution || "";
      this.desensitizeCheckbox.checked = draft.desensitized || false;
    } else {
      // 从记录预填
      if (rec) {
        this.titleInput.value = computeDefaultTitle(rec.fault_code, rec.symptom);
        // AI 回答记录（mode = 'ai'）的 model 是大模型名，不是产品型号，留空让工程师填（F50）
        this.modelInput.value = rec.mode === "ai" ? "" : rec.model || "";
        this.codeInput.value = rec.fault_code || "";
        this.loadTypeValue = rec.load_type || ""; this.loadTypeSelect.setValue(this.loadTypeValue);
        this.symptomTextarea.value = confirmedSymptom(rec.symptom || "");
      } else {
        this.resetFields();
      }

      // 最终原因与处理过程留空
      this.rootCauseTextarea.value = "";
      this.resolutionTextarea.value = "";
      this.desensitizeCheckbox.checked = false;
    }

    // 大标题 = 案例标题（未填时"未命名案例"）
    this.titleEl.textContent = this.titleInput.value.trim() || "未命名案例";

    // 重新运行一次检查
    this.checkSensitiveAndValidate();
    this.updateActions();
    this.setDirty(false);
  }

  /** 是否有未保存的修改（存草稿 / 导出成功后清除） */
  public isDirty(): boolean {
    return this.dirty;
  }

  public refreshSensitiveInfo(): void {
    if (this.activeId !== null) this.checkSensitiveAndValidate();
  }

  public applyExternal(recordId: number, fields: CaseDraft): void {
      if (this.dirty || this.activeId !== recordId) throw new Error("案例已切换或有未保存修改");
      this.revision++;
      this.titleInput.value = fields.title.trim();
      this.modelInput.value = fields.model?.trim() ?? "";
      this.codeInput.value = fields.fault_code?.trim() ?? "";
      this.loadTypeValue = fields.load_type && LOAD_TYPES.includes(fields.load_type) ? fields.load_type : "";
      this.loadTypeSelect.setValue(this.loadTypeValue);
      this.symptomTextarea.value = fields.symptom.trim();
      this.rootCauseTextarea.value = fields.root_cause.trim();
      this.resolutionTextarea.value = fields.resolution.trim();
      this.desensitizeCheckbox.checked = false;
      this.titleEl.textContent = this.titleInput.value || "未命名案例";
      this.extractNotice.textContent = "外部草稿 · 请核对事实、出处和脱敏情况后再导出。";
      this.extractNotice.hidden = false;
      this.setDirty(true);
      this.checkSensitiveAndValidate();
  }

  // =================== 校验与保存 ===================

  /** 检查疑似敏感信息并更新导出校验状态（规则与 export_case 的校验一致） */
  private checkSensitiveAndValidate(): void {
    // 1. 疑似敏感信息检查
    const texts = [
      this.titleInput.value,
      this.modelInput.value,
      this.codeInput.value,
      this.symptomTextarea.value,
      this.rootCauseTextarea.value,
      this.resolutionTextarea.value,
    ];
    const sensitiveTypes = checkSensitiveInfo(texts, this.options.getProjectSensitiveTerms?.() ?? []);

    clearChildren(this.sensitiveWarningBox);
    if (sensitiveTypes.length > 0) {
      const alertIc = icon(TriangleAlert, 14);
      alertIc.classList.add("safety-alert-icon");
      this.sensitiveWarningBox.appendChild(alertIc);

      const msgSpan = document.createElement("span");
      msgSpan.textContent = `疑似敏感信息：${sensitiveTypes.join("、")}。请逐项核对并脱敏。`;
      this.sensitiveWarningBox.appendChild(msgSpan);

      this.sensitiveWarningBox.style.display = "flex";
    } else {
      this.sensitiveWarningBox.style.display = "none";
    }

    // 2. 必填字段与脱敏校验
    const titleVal = this.titleInput.value.trim();
    const symptomVal = this.symptomTextarea.value.trim();
    const rootCauseVal = this.rootCauseTextarea.value.trim();
    const resolutionVal = this.resolutionTextarea.value.trim();
    const isDesensitized = this.desensitizeCheckbox.checked;

    const missingFields: string[] = [];
    if (!titleVal) missingFields.push("案例标题");
    if (!symptomVal) missingFields.push("故障现象");
    if (!rootCauseVal) missingFields.push("最终原因");
    if (!resolutionVal) missingFields.push("处理过程");

    if (missingFields.length > 0) {
      this.btnExport.disabled = true;
      this.disabledReasonEl.textContent = `请补全必填项（缺少：${missingFields.join("、")}）`;
    } else if (!isDesensitized) {
      this.btnExport.disabled = true;
      this.disabledReasonEl.textContent = "请勾选确认已删除敏感信息";
    } else {
      this.btnExport.disabled = false;
      this.disabledReasonEl.textContent = "";
    }
  }

  /** 收集当前表单数据为 CaseDraft */
  private getCurrentDraft(): CaseDraft {
    return {
      title: this.titleInput.value.trim(),
      model: this.modelInput.value.trim() ? this.modelInput.value.trim() : null,
      fault_code: this.codeInput.value.trim() ? this.codeInput.value.trim() : null,
      load_type: this.loadTypeValue || null,
      symptom: this.symptomTextarea.value.trim(),
      root_cause: this.rootCauseTextarea.value.trim(),
      resolution: this.resolutionTextarea.value.trim(),
      desensitized: this.desensitizeCheckbox.checked,
    };
  }

  /** 存为草稿（成功后头部常驻显示"草稿已保存 · HH:MM"） */
  private async handleSaveDraft(): Promise<void> {
    const recordId = this.activeId;
    if (recordId === null) return;
    try {
      this.btnSaveDraft.disabled = true;
      const draft = this.getCurrentDraft();
      await saveCaseDraft(recordId, draft);
      if (this.activeId !== recordId || JSON.stringify(draft) !== JSON.stringify(this.getCurrentDraft())) return;

      const timeStr = localIsoNow().slice(11, 16);
      this.savedTextEl.textContent = `草稿已保存 · ${timeStr}`;
      this.savedPillEl.style.display = "inline-flex";
      this.setDirty(false);
      this.options.onSaved?.(recordId);
    } catch (err) {
      console.error("保存草稿失败:", err);
      showToast("保存草稿失败: " + err, "error");
    } finally {
      this.btnSaveDraft.disabled = this.activeId === null;
    }
  }

  /** 导出案例文件（导出内容同样要过 export_case 的校验） */
  private async handleExport(): Promise<void> {
    const recordId = this.activeId;
    if (recordId === null) return;
    const draft = this.getCurrentDraft();
    const exportedAt = localIsoNow();

    try {
      this.btnExport.disabled = true;
      const exportPath = await exportCase(recordId, draft, exportedAt);
      if (this.activeId !== recordId || JSON.stringify(draft) !== JSON.stringify(this.getCurrentDraft())) {
        showToast("导出成功，后续修改尚未导出。", "info");
        return;
      }

      clearChildren(this.exportResultBox);

      const labelDiv = document.createElement("div");
      labelDiv.className = "case-export-label";
      labelDiv.textContent = "已导出：";
      this.exportResultBox.appendChild(labelDiv);

      const pathDiv = document.createElement("div");
      pathDiv.className = "case-export-path-row";
      pathDiv.textContent = exportPath;
      this.exportResultBox.appendChild(pathDiv);

      this.exportResultBox.style.display = "block";
      // 导出文件已包含全部字段，视为内容已留存
      this.setDirty(false);
      this.options.onExported?.(recordId, exportPath);
    } catch (err) {
      console.error("导出案例文件失败:", err);
      showToast("导出案例文件失败: " + err, "error");
    } finally {
      this.checkSensitiveAndValidate();
    }
  }

  // =================== 辅助 ===================

  /** 清空表单字段（空状态时用） */
  private resetFields(): void {
    this.titleInput.value = "";
    this.modelInput.value = "";
    this.codeInput.value = "";
    this.loadTypeValue = ""; this.loadTypeSelect.setValue("");
    this.symptomTextarea.value = "";
    this.rootCauseTextarea.value = "";
    this.resolutionTextarea.value = "";
    this.desensitizeCheckbox.checked = false;
  }

  /** 隐藏并清空导出结果（切换记录时不显示上一条的导出路径） */
  private hideExportResult(): void {
    this.exportResultBox.style.display = "none";
    clearChildren(this.exportResultBox);
  }

  /** 按钮可用状态：没有载入记录时不能存草稿 / 查看原记录 */
  private updateActions(): void {
    const hasRecord = this.activeId !== null;
    this.btnSaveDraft.disabled = !hasRecord;
    this.btnViewRecord.disabled = !hasRecord;
  }

  /** 右侧"来源记录"卡片：故障代码 + 型号 · 负载类型 + 记录时间 · 资源包 */
  private renderSourceRecord(rec: TroubleRecord | null): void {
    clearChildren(this.sourceRecordLine1);
    clearChildren(this.sourceRecordLine2);

    if (!rec) {
      this.sourceRecordLine1.textContent = "—";
      return;
    }

    if (rec.fault_code) {
      const codeSpan = document.createElement("span");
      codeSpan.className = "source-code-span";
      codeSpan.textContent = rec.fault_code;
      this.sourceRecordLine1.appendChild(codeSpan);
    }

    const metaParts: string[] = [];
    if (rec.mode === "ai") metaParts.push("历史归纳记录");
    else if (rec.model) metaParts.push(rec.model);
    if (rec.load_type) metaParts.push(rec.load_type);

    if (metaParts.length > 0) {
      const metaSpan = document.createElement("span");
      metaSpan.className = "source-meta-span";
      metaSpan.textContent = rec.fault_code
        ? `  ${metaParts.join(" · ")}`
        : metaParts.join(" · ");
      this.sourceRecordLine1.appendChild(metaSpan);
    } else if (!rec.fault_code) {
      this.sourceRecordLine1.textContent = "—";
    }

    const line2Parts: string[] = [];
    if (rec.created_at && rec.created_at.length >= 16) {
      const mmdd = `${rec.created_at.slice(5, 7)}/${rec.created_at.slice(8, 10)}`;
      const hhmm = rec.created_at.slice(11, 16);
      line2Parts.push(`${mmdd} ${hhmm}`);
    }

    if (rec.pack_id) {
      line2Parts.push("资源包 " + recordSourceText(rec));
    }

    this.sourceRecordLine2.textContent = line2Parts.length > 0 ? line2Parts.join(" · ") : "";
  }

  /** 修改状态（切换记录 / 标签前由调用方检查） */
  private setDirty(value: boolean): void {
    this.dirty = value;
    draftChanged();
    if (value) this.revision += 1;
  }
}

/** 创建案例草稿编辑器（案例页编辑态、会话右侧栏"案例"共用） */
export function createCaseDraftEditor(options: CaseDraftEditorOptions): CaseDraftEditorHandle {
  const controller = new CaseDraftEditorController(options);
  return {
    element: controller.getElement(),
    load: (recordId) => controller.load(recordId),
    applyExternal: (id, fields) => controller.applyExternal(id, fields),
    isDirty: () => controller.isDirty(),
    refreshSensitiveInfo: () => controller.refreshSensitiveInfo(),
  };
}
