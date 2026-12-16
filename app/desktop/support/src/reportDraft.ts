import { sectionName } from './sectionTitle';
import { confirmedSymptom } from './intakeRecord';
import { recordSourceText, sourceLabel } from "./packSource";
import { isDemoRecord } from "./recordSource";
import { draftChanged } from "./host";
// 服务报告草稿组件（F24、F70）：从排查记录生成模板，供工程师提炼、核对并导出。
// "文档输出"页和故障排查右侧栏"报告"标签（F23）共用同一个组件，用户看到的文档输出页行为不变。
// 内容只来自本机排查记录、案例草稿，以及这条记录里保存的检索结果（出处）；
// 型号、故障代码、页码一律原样带入，不由前端补写或推测。
// 纯 DOM 操作（createElement + textContent），不用 innerHTML / alert / confirm，不加载网络资源。

import "./styles/docs.css";

import { icon, Copy, FileText } from "./icons";
import { exportReport, getCurrentPack, getRecord, loadCaseDraft, revealExportFile } from "./api";
import { readChecklist } from "./checklist";
import {
  CaseDraft,
  ExtractedDraftFields,
  ReportExportFormat,
  PackInfoDto,
  Record as TroubleRecord,
  RetrievalResult,
} from "./types";
import { formatShortDate, localIsoNow } from "./time";
import { formatPageLabel } from "./pageLabel";
import { showToast } from "./ui";
import { aiBasisLines, parseAiResult } from "./aiAnswer";

export interface ReportDraftOptions {
  /** 侧栏模式：字号小一档、单列表单、隐藏"选择记录"相关提示 */
  compact?: boolean;
  getSessionId?: () => number | null;
  confirmReplace?: () => Promise<boolean>;
  /** "查看原排查结果"按钮；不传就不显示这个按钮 */
  onOpenRecord?: (recordId: number) => void;
}

export interface ReportDraftHandle {
  element: HTMLElement;
  /** 载入某条记录生成草稿；传 null 显示空状态 */
  load(recordId: number | null): Promise<void>;
  /** 是否有未复制的修改（切换记录前提示用） */
  isDirty(): boolean;
}

/** null / undefined 统一成去空白的字符串 */
function textOf(value: string | null | undefined): string {
  return value === null || value === undefined ? "" : value.trim();
}

class ReportDraftController {
  private element: HTMLElement;
  private compact: boolean;
  private exporting = false;
  private revision = 0;
  private htmlBtn: HTMLButtonElement;
  private mdBtn: HTMLButtonElement;
  private includeChecklist: HTMLInputElement;
  private checklistOption: HTMLLabelElement;
  private exportResult: HTMLElement;

  // ---- 数据 ----
  private activeId: number | null = null;
  private record: TroubleRecord | null = null;
  private resultBroken = false;
  private basisLines: string[] = [];
  private currentPack: PackInfoDto | null = null;
  private dirty = false;
  private loadSeq = 0;

  // ---- DOM ----
  private recordMetaEl: HTMLElement;
  private dirtyTagEl: HTMLElement;
  private emptyStateEl: HTMLElement;
  private formEl: HTMLElement;
  private basisListEl: HTMLElement;
  private prefillHintEl: HTMLElement;
  private copyBtn: HTMLButtonElement;
  private viewRecordBtn: HTMLButtonElement;

  // ---- DOM：表单字段 ----
  private titleInput: HTMLInputElement;
  private customerInput: HTMLInputElement;
  private modelInput: HTMLInputElement;
  private codeInput: HTMLInputElement;
  private loadInput: HTMLInputElement;
  private symptomInput: HTMLTextAreaElement;
  private rootCauseInput: HTMLTextAreaElement;
  private resolutionInput: HTMLTextAreaElement;
  private noteInput: HTMLTextAreaElement;

  constructor(options: ReportDraftOptions) {
    this.compact = options.compact === true;
    this.element = document.createElement("section");
    this.element.className = "docs-report-col report-draft";
    if (this.compact) {
      this.element.classList.add("report-draft--compact");
    }
    this.element.setAttribute("aria-label", "服务报告草稿");

    // ============ 页头：标题 + 未保存标记 + 记录时间 ============
    const reportHead = document.createElement("div");
    reportHead.className = "docs-report-head";
    const headRow = document.createElement("div");
    headRow.className = "docs-head-row";
    const reportTitle = document.createElement("h1");
    reportTitle.className = "docs-report-title";
    reportTitle.textContent = "服务报告草稿";
    this.dirtyTagEl = document.createElement("span");
    this.dirtyTagEl.className = "docs-dirty-tag";
    this.dirtyTagEl.textContent = "未保存的修改";
    this.dirtyTagEl.hidden = true;
    headRow.append(reportTitle, this.dirtyTagEl);

    this.recordMetaEl = document.createElement("div");
    this.recordMetaEl.className = "docs-record-meta";
    this.recordMetaEl.textContent = this.compact ? "" : "未选择排查记录";
    reportHead.append(headRow, this.recordMetaEl);
    this.element.appendChild(reportHead);

    const reportScroll = document.createElement("div");
    reportScroll.className = "docs-report-scroll";

    // 未选记录时的空白状态（通用操作说明；compact 模式下由样式隐藏）
    this.emptyStateEl = document.createElement("div");
    this.emptyStateEl.className = "docs-empty-state";
    const emptyIcon = icon(FileText, 28);
    emptyIcon.classList.add("docs-empty-icon");
    const emptyTitle = document.createElement("div");
    emptyTitle.className = "docs-empty-title";
    emptyTitle.textContent = "选择一条排查记录";
    const emptyDesc = document.createElement("p");
    emptyDesc.className = "docs-empty-desc";
    emptyDesc.textContent =
      "从左栏点一条记录，会自动带入型号、故障代码、故障现象和资料出处；补全原因分析和处理措施后，复制成纯文本报告。";
    this.emptyStateEl.append(emptyIcon, emptyTitle, emptyDesc);
    reportScroll.appendChild(this.emptyStateEl);

    // 报告表单
    this.formEl = document.createElement("div");
    this.formEl.className = "docs-form";
    this.formEl.hidden = true;

    // 1. 报告标题
    this.titleInput = this.makeInput("例如：某型号 某故障代码 故障处理报告");
    this.formEl.appendChild(this.buildField("报告标题", this.titleInput));

    // 2. 客户 / 现场 + 负载类型
    this.customerInput = this.makeInput("客户 / 现场名称");
    this.loadInput = this.makeInput("例如：风机水泵");
    const rowCustomer = document.createElement("div");
    rowCustomer.className = "docs-row-2";
    rowCustomer.append(
      this.buildField("客户 / 现场", this.customerInput, "不要填写联系方式"),
      this.buildField("负载类型", this.loadInput)
    );
    this.formEl.appendChild(rowCustomer);

    // 3. 型号 + 故障代码（从记录带入，可修改，不做补全或推测）
    this.modelInput = this.makeInput("例如：型号");
    this.codeInput = this.makeInput("例如：故障代码");
    const rowCondition = document.createElement("div");
    rowCondition.className = "docs-row-2";
    rowCondition.append(
      this.buildField("型号", this.modelInput),
      this.buildField("故障代码", this.codeInput)
    );
    this.formEl.appendChild(rowCondition);

    // 4. 故障现象
    this.symptomInput = this.makeTextarea(3, "何时报警、运行状态、近期是否改过接线或参数……");
    this.formEl.appendChild(this.buildField("故障现象", this.symptomInput));

    // 5. 排查依据（只读，来自这条记录的检索结果）
    const basisSection = document.createElement("div");
    basisSection.className = "docs-section";
    const basisTitleRow = document.createElement("div");
    basisTitleRow.className = "docs-section-title";
    const basisTitleText = document.createElement("span");
    basisTitleText.textContent = "排查依据";
    const basisNote = document.createElement("span");
    basisNote.className = "docs-section-note";
    basisNote.textContent = "只读，来自这条记录保存的检索结果";
    basisTitleRow.append(basisTitleText, basisNote);
    this.basisListEl = document.createElement("div");
    this.basisListEl.className = "docs-basis-list";
    basisSection.append(basisTitleRow, this.basisListEl);
    this.formEl.appendChild(basisSection);

    // 6. 原因分析 + 处理措施（有案例草稿时带入）
    this.rootCauseInput = this.makeTextarea(4, "写清楚判断依据和最终原因");
    this.resolutionInput = this.makeTextarea(4, "写清楚处理步骤，涉及参数的注明来源");
    this.formEl.append(
      this.buildField("原因分析", this.rootCauseInput),
      this.buildField("处理措施", this.resolutionInput)
    );
    this.prefillHintEl = document.createElement("div");
    this.prefillHintEl.className = "docs-prefill-hint";
    this.prefillHintEl.textContent = "已从这条记录的案例草稿带入，请核对后再发出";
    this.prefillHintEl.hidden = true;
    this.formEl.appendChild(this.prefillHintEl);

    // 7. 备注
    this.noteInput = this.makeTextarea(3, "其他需要说明的情况（选填）");
    this.formEl.appendChild(this.buildField("备注", this.noteInput));

    this.checklistOption = document.createElement("label");
    this.checklistOption.className = "docs-checklist-option";
    this.checklistOption.hidden = true;
    this.includeChecklist = document.createElement("input");
    this.includeChecklist.type = "checkbox";
    this.includeChecklist.checked = true;
    this.checklistOption.append(this.includeChecklist, "导出时附带现场排查实测记录");
    this.formEl.append(this.checklistOption);
    this.exportResult = document.createElement("div");
    this.exportResult.className = "docs-export-result";
    this.exportResult.setAttribute("role", "status");
    this.exportResult.hidden = true;
    this.formEl.append(this.exportResult);

    reportScroll.appendChild(this.formEl);
    this.element.appendChild(reportScroll);

    // ============ 底部操作条 ============
    const actionsBar = document.createElement("div");
    actionsBar.className = "docs-actions-bar";
    const actionsHint = document.createElement("span");
    actionsHint.className = "docs-actions-hint";
    actionsHint.textContent = "核对内容后，可导出文件或复制报告";

    this.copyBtn = document.createElement("button");
    this.copyBtn.type = "button";
    this.copyBtn.className = "btn btn-primary docs-btn";
    this.copyBtn.append(icon(Copy, 14), document.createTextNode("复制报告"));
    this.copyBtn.disabled = true;
    this.copyBtn.addEventListener("click", () => {
      void this.copyReport();
    });

    this.htmlBtn = this.actionButton("导出 HTML / 打印", () => { void this.export("html"); }, true);
    this.mdBtn = this.actionButton("导出 Markdown", () => { void this.export("md"); });
    this.copyBtn.classList.remove("btn-primary");

    // "查看原排查结果"只在调用方给了回调时显示（compact 侧栏不传就不占位置）
    const onOpenRecord = options.onOpenRecord;
    this.viewRecordBtn = document.createElement("button");
    this.viewRecordBtn.type = "button";
    this.viewRecordBtn.className = "btn btn-ghost docs-btn";
    this.viewRecordBtn.textContent = "查看原排查结果";
    this.viewRecordBtn.disabled = true;
    this.viewRecordBtn.title = "在故障排查页打开这条记录";
    if (onOpenRecord) {
      this.viewRecordBtn.addEventListener("click", () => {
        const recordId = this.activeId;
        if (recordId === null) return;
        onOpenRecord(recordId);
      });
    }

    actionsBar.append(actionsHint, this.copyBtn, this.mdBtn, this.htmlBtn);
    if (onOpenRecord) {
      actionsBar.appendChild(this.viewRecordBtn);
    }
    this.element.appendChild(actionsBar);

    // 初始状态：未选记录
    this.updateActions();
  }

  /** 组件根节点 */
  public getElement(): HTMLElement {
    return this.element;
  }

  /**
   * 载入某条记录生成草稿；传 null 回到空状态。
   * 成功载入后把记录编号写在 data-record-id 上（载入失败时保留上一条），
   * 调用方（文档输出页左栏）据此只切换成功载入那一行的选中样式。
   */
  public async load(recordId: number | null): Promise<void> {
    this.checklistOption.hidden = true;
    this.includeChecklist.checked = true;
    this.exportResult.hidden = true;
    this.exportResult.replaceChildren();
    if (recordId === null) {
      this.loadSeq += 1;
      this.activeId = null;
      this.record = null;
      this.resultBroken = false;
      this.basisLines = [];
      this.recordMetaEl.textContent = this.compact ? "" : "未选择排查记录";
      this.formEl.hidden = true;
      this.emptyStateEl.hidden = false;
      this.setDirty(false);
      this.updateActions();
      delete this.element.dataset.recordId;
      return;
    }

    const seq = ++this.loadSeq;
    this.recordMetaEl.textContent = "正在读取这条排查记录…";

    let record: TroubleRecord | null = null;
    try {
      record = await getRecord(recordId);
    } catch (err) {
      console.error("报告草稿：读取排查记录失败", err);
      if (seq === this.loadSeq) {
        this.recordMetaEl.textContent = "读取这条排查记录失败";
        showToast("读取这条排查记录失败，请重试", "error");
      }
      return;
    }
    if (seq !== this.loadSeq) return;
    if (!record) {
      this.recordMetaEl.textContent = "这条排查记录已不存在";
      showToast("这条排查记录已不存在", "error");
      return;
    }

    // 解析这条记录保存的检索结果（失败时页面明确提示，不猜内容）
    let parsed: RetrievalResult | null = null;
    let aiLines: string[] | null = null;
    let broken = false;
    // AI 回答记录（mode = 'ai'）存的是 AiResult：出处取引用的原文（F50）
    if (record.mode === "ai") {
      const ai = parseAiResult(record.result_json);
      if (ai) aiLines = aiBasisLines(ai);
      else broken = true;
    } else try {
      const raw: unknown = JSON.parse(record.result_json);
      const candidate = raw as RetrievalResult | null;
      if (
        candidate &&
        typeof candidate === "object" &&
        Array.isArray(candidate.fault_codes) &&
        Array.isArray(candidate.materials)
      ) {
        parsed = candidate;
      } else {
        broken = true;
      }
    } catch (err) {
      console.warn("报告草稿：排查记录结果解析失败", err);
      broken = true;
    }

    const draft = await this.loadDraft(recordId);
    if (seq !== this.loadSeq) return;
    await this.loadCurrentPack();
    if (seq !== this.loadSeq) return;

    this.activeId = recordId;
    this.record = record;
    this.resultBroken = broken;
    this.basisLines = aiLines ?? this.buildBasisLines(parsed);
    this.fillForm(record, draft);
    this.renderBasis();
    this.recordMetaEl.textContent = `基于 ${formatShortDate(record.created_at)} 的排查记录`;
    this.emptyStateEl.hidden = true;
    this.formEl.hidden = false;
    this.setDirty(false);
    this.updateActions();
    this.element.dataset.recordId = String(recordId);
    void this.refreshChecklistOption(recordId, seq);
  }

  private actionButton(label: string, action: () => void, primary = false): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = primary ? "btn btn-primary docs-btn" : "btn docs-btn";
    button.textContent = label;
    button.addEventListener("click", action);
    return button;
  }

  private fieldControls(): Record<keyof ExtractedDraftFields, HTMLInputElement | HTMLTextAreaElement> {
    return {
      title: this.titleInput, customer: this.customerInput, model: this.modelInput, fault_code: this.codeInput,
      load_type: this.loadInput, symptom: this.symptomInput, root_cause: this.rootCauseInput,
      resolution: this.resolutionInput, note: this.noteInput,
    };
  }

  private async refreshChecklistOption(recordId: number, seq: number): Promise<void> {
    try {
      const items = await readChecklist(recordId);
      if (seq === this.loadSeq) this.checklistOption.hidden = !items.some(item => item.status !== "pending");
    } catch {
      if (seq === this.loadSeq) showToast("读取现场排查实测记录失败", "error");
    }
  }

  private async export(format: ReportExportFormat): Promise<void> {
    const id = this.activeId;
    if (id === null || this.exporting) return;
    const seq = this.loadSeq;
    const revision = this.revision;
    const fields = Object.fromEntries(Object.entries(this.fieldControls()).map(([name, input]) => [name, input.value.trim()])) as unknown as ExtractedDraftFields;
    const include = this.includeChecklist.checked;
    const isDemo = this.isDemo();
    const packLine = this.buildPackLine();
    const basis = [...this.basisLines];
    this.exporting = true;
    this.updateActions();
    try {
      const items = include ? await readChecklist(id) : [];
      if (seq !== this.loadSeq) return;
      const path = await exportReport(id, {
        ...fields, basis_lines: basis, pack_line: packLine, is_demo: isDemo,
        checklist: items.filter(item => item.status !== "pending"),
      }, format, localIsoNow());
      if (seq !== this.loadSeq || !this.element.isConnected) return;
      const pathText = document.createElement("span");
      pathText.textContent = path;
      const reveal = this.actionButton("打开所在位置", () => {
        void revealExportFile(path).catch(err => showToast(String(err), "error"));
      });
      this.exportResult.replaceChildren(pathText, reveal);
      this.exportResult.hidden = false;
      if (this.revision === revision) this.setDirty(false);
      showToast("服务报告已导出", "success");
    } catch (err) {
      showToast("导出服务报告失败：" + err, "error");
    } finally {
      this.exporting = false;
      this.updateActions();
    }
  }

  /** 是否有未复制的修改（切换记录前由调用方提示） */
  public isDirty(): boolean {
    return this.dirty;
  }

  // =================== 数据读取 ===================

  private async loadCurrentPack(): Promise<void> {
    try {
      this.currentPack = await getCurrentPack();
    } catch (err) {
      console.warn("报告草稿：读取当前资源包失败", err);
      this.currentPack = null;
    }
  }

  /** 读这条记录的案例草稿（没有草稿或用户数据库不可用时返回 null） */
  private async loadDraft(recordId: number): Promise<CaseDraft | null> {
    try {
      return await loadCaseDraft(recordId);
    } catch (err) {
      console.warn("报告草稿：读取案例草稿失败，原因分析和处理措施留空", err);
      return null;
    }
  }

  /** 带入记录和案例草稿的内容（都可再修改） */
  private fillForm(record: TroubleRecord, draft: CaseDraft | null): void {
    // AI 记录的 model 是大模型名，不是产品型号，型号留空让工程师填
    const productModel = record.mode === "ai" ? null : record.model;
    this.titleInput.value = this.defaultTitle({ ...record, model: productModel });
    this.customerInput.value = "";
    this.modelInput.value = textOf(productModel);
    this.codeInput.value = textOf(record.fault_code);
    this.loadInput.value = textOf(record.load_type);
    this.symptomInput.value = confirmedSymptom(textOf(record.symptom));
    this.rootCauseInput.value = draft ? textOf(draft.root_cause) : "";
    this.resolutionInput.value = draft ? textOf(draft.resolution) : "";
    this.noteInput.value = "";
    this.prefillHintEl.hidden = !(
      this.rootCauseInput.value.length > 0 || this.resolutionInput.value.length > 0
    );
  }

  /** 默认报告标题："{型号} {故障代码} 故障处理报告"，缺的部分省略 */
  private defaultTitle(record: TroubleRecord): string {
    const prefix = [textOf(record.model), textOf(record.fault_code)]
      .filter((part) => part.length > 0)
      .join(" ");
    return prefix ? `${prefix} 故障处理报告` : "故障处理报告";
  }

  /**
   * 排查依据：故障代码出处 + 命中原文出处，格式"{文档} · {章节} · {页码}"。
   * kind = "note" 的提示段落不算出处，直接跳过；完全相同的行只保留一次。
   */
  private buildBasisLines(result: RetrievalResult | null): string[] {
    if (!result) return [];
    const lines: string[] = [];
    const seen = new Set<string>();
    const push = (parts: Array<string | null | undefined>): void => {
      const line = parts
        .map((part) => textOf(part))
        .filter((part) => part.length > 0)
        .join(" · ");
      if (line.length === 0 || seen.has(line)) return;
      seen.add(line);
      lines.push(line);
    };

    for (const hit of result.fault_codes) {
      push([
        sourceLabel(hit.pack_source), hit.document_title,
        hit.section,
        formatPageLabel(hit.page, hit.page, hit.print_page, hit.print_page),
      ]);
    }
    for (const chunk of result.materials) {
      if (chunk.kind === "note") continue;
      push([
        sourceLabel(chunk.pack_source), chunk.document_title,
        sectionName(chunk.section, chunk.text),
        formatPageLabel(
          chunk.page_start,
          chunk.page_end,
          chunk.print_page_start,
          chunk.print_page_end
        ),
      ]);
    }
    return lines;
  }

  private renderBasis(): void {
    this.basisListEl.textContent = "";

    if (this.resultBroken) {
      const brokenEl = document.createElement("div");
      brokenEl.className = "docs-basis-empty";
      brokenEl.textContent = "这条记录的结果无法读取";
      this.basisListEl.appendChild(brokenEl);
      return;
    }

    if (this.basisLines.length === 0) {
      const emptyEl = document.createElement("div");
      emptyEl.className = "docs-basis-empty";
      emptyEl.textContent = "本次未命中资料";
      this.basisListEl.appendChild(emptyEl);
      return;
    }

    this.basisLines.forEach((line, index) => {
      const item = document.createElement("div");
      item.className = "docs-basis-item";
      const num = document.createElement("span");
      num.className = "docs-basis-num";
      num.textContent = String(index + 1);
      const text = document.createElement("span");
      text.className = "docs-basis-text";
      text.textContent = line;
      item.append(num, text);
      this.basisListEl.appendChild(item);
    });
  }

  // =================== 报告文本 ===================

  private orPlaceholder(value: string): string {
    const text = value.trim();
    return text.length > 0 ? text : "（未填写）";
  }

  /** 报告末尾的资源包一行：名称和版本来自这条记录保存的 pack_id / pack_version */
  private buildPackLine(): string {
    const source = recordSourceText(this.record);
    if (!source) return "资料来自：这条记录没有保存资源包信息";
    return `资料来自：${source}${this.isDemo() ? "【演示，内容为虚构示例】" : ""}`;
  }

  private isDemo(): boolean {
    return isDemoRecord(this.record, this.currentPack);
  }

  /** 整理成纯文本报告（复制的内容） */
  private buildReportText(): string {
    const lines: string[] = [];
    const title = this.titleInput.value.trim();
    lines.push(title || "故障处理报告", "");
    lines.push(`客户 / 现场：${this.orPlaceholder(this.customerInput.value)}`);
    lines.push(`型号：${this.orPlaceholder(this.modelInput.value)}`);
    lines.push(`故障代码：${this.orPlaceholder(this.codeInput.value)}`);
    lines.push(`负载类型：${this.orPlaceholder(this.loadInput.value)}`);
    lines.push("");
    lines.push("故障现象：");
    lines.push(this.orPlaceholder(this.symptomInput.value));
    lines.push("");
    lines.push("排查依据：");
    if (this.resultBroken) {
      lines.push("这条记录的结果无法读取");
    } else if (this.basisLines.length === 0) {
      lines.push("本次未命中资料");
    } else {
      this.basisLines.forEach((line, index) => {
        lines.push(`${index + 1}. ${line}`);
      });
    }
    lines.push("");
    lines.push("原因分析：");
    lines.push(this.orPlaceholder(this.rootCauseInput.value));
    lines.push("");
    lines.push("处理措施：");
    lines.push(this.orPlaceholder(this.resolutionInput.value));
    lines.push("");
    lines.push("备注：");
    lines.push(this.orPlaceholder(this.noteInput.value));
    lines.push("");
    lines.push("本报告由排查记录生成，发出前请工程师核对。");
    lines.push(this.buildPackLine());
    return lines.join("\n");
  }

  private async copyReport(): Promise<void> {
    if (this.activeId === null) return;
    try {
      await navigator.clipboard.writeText(this.buildReportText());
      showToast("报告已复制到剪贴板", "success");
    } catch (err) {
      console.warn("报告草稿：复制报告失败", err);
      showToast("复制失败，请重试", "error");
    }
  }

  // =================== 通用小组件 ===================

  private buildField(
    labelText: string,
    control: HTMLElement,
    hintText?: string
  ): HTMLElement {
    const field = document.createElement("label");
    field.className = "docs-field";
    const label = document.createElement("span");
    label.className = "docs-field-label";
    label.textContent = labelText;
    field.appendChild(label);
    field.appendChild(control);
    if (hintText) {
      const hint = document.createElement("span");
      hint.className = "docs-field-hint";
      hint.textContent = hintText;
      field.appendChild(hint);
    }
    return field;
  }

  private makeInput(placeholder: string): HTMLInputElement {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "input docs-input";
    input.placeholder = placeholder;
    input.autocomplete = "off";
    input.addEventListener("input", () => this.markDirty());
    return input;
  }

  private makeTextarea(rows: number, placeholder: string): HTMLTextAreaElement {
    const textarea = document.createElement("textarea");
    textarea.className = "textarea docs-textarea";
    textarea.rows = rows;
    textarea.placeholder = placeholder;
    textarea.addEventListener("input", () => this.markDirty());
    return textarea;
  }

  private updateActions(): void {
    const hasRecord = this.activeId !== null && this.record !== null;
    this.copyBtn.disabled = !hasRecord;
    this.htmlBtn.disabled = this.mdBtn.disabled = !hasRecord || this.exporting;
    this.viewRecordBtn.disabled = !hasRecord;
  }

  // =================== 修改状态 ===================

  private markDirty(): void {
    this.revision += 1;
    if (!this.dirty) this.setDirty(true);
  }

  private setDirty(value: boolean): void {
    this.dirty = value;
    draftChanged();
    this.dirtyTagEl.hidden = !value;
  }
}

/** 创建服务报告草稿组件（文档输出页、故障排查右侧栏共用） */
export function createReportDraft(options: ReportDraftOptions): ReportDraftHandle {
  const controller = new ReportDraftController(options);
  return {
    element: controller.getElement(),
    load: (recordId) => controller.load(recordId),
    isDirty: () => controller.isDirty(),
  };
}
