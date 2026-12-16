import { sectionName } from './sectionTitle';
import { confirmedSymptom } from './intakeRecord';
import { recordSourceText, sourceLabel } from "./packSource";
import { isDemoRecord } from "./recordSource";
import { createNativeSelect, replaceSelectOptions } from "./nativeSelect";
import { draftChanged } from "./host";
import { Download, FolderOpen } from './lucide';
import { exportReport, getRecord, getSession, listProjects, revealExportFile, ticketSource } from "./api";
import { aiBasisLines, parseAiResult } from "./aiAnswer";
import { readChecklist } from "./checklist";
import { icon } from "./icons";
import { formatPageLabel } from "./pageLabel";
import { localIsoNow } from "./time";
import { showToast } from "./ui";
import type {
  ChecklistItem, ExtractedDraftFields, PackInfoDto, Record as LocalRecord, ReportExportFormat,
  ReportTemplate, RetrievalResult, ServiceReportExport, SessionDetail, SessionSummary,
} from "./types";

const TEMPLATES = [
  { key: "troubleshoot", label: "故障处理", heading: "故障排查报告" },
  { key: "debug", label: "调试验收", heading: "调试服务报告" },
  { key: "inspect", label: "巡检建议", heading: "巡检服务报告" },
] as const;

const FIELDS: ReadonlyArray<readonly [keyof ExtractedDraftFields, string, boolean?]> = [
  ["title", "报告标题"], ["customer", "客户 / 现场"], ["model", "设备型号"],
  ["fault_code", "故障代码"], ["load_type", "负载类型"], ["symptom", "现象 / 结论", true],
  ["root_cause", "原因分析", true], ["resolution", "处理建议与安全提示", true], ["note", "备注", true],
];
const SAFETY = "请工程师逐项核对事实、参数和资料出处，按设备手册及现场安全规程操作。";
const SIGNATURES = ["工程师签名：_______________", "客户签名：_______________"];

export function studioEl<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string): HTMLElementTagNameMap[K] {
  const item = document.createElement(tag);
  if (cls) item.className = cls;
  if (text !== undefined) item.textContent = text;
  return item;
}

export function studioButton(label: string, run: () => void, cls = "btn"): HTMLButtonElement {
  const item = studioEl("button", cls, label);
  item.type = "button";
  item.addEventListener("click", run);
  return item;
}

export function studioField(label: string, control: HTMLElement): HTMLLabelElement {
  const field = studioEl("label", "studio-field");
  field.append(studioEl("span", "", label), control);
  return field;
}

/** 两个工坊共用导出反馈，让目录入口在 toast 消失后仍可操作。 */
export function createExportFeedback() {
  let path = "";
  const element = studioEl("div", "studio-export-feedback");
  const text = studioEl("span", "studio-export-name");
  text.setAttribute("role", "status");
  const reveal = studioButton("打开所在文件夹", () => {
    void revealExportFile(path).catch(err => showToast("打开文件夹失败：" + String(err), "error"));
  }, "btn btn-ghost");
  reveal.prepend(icon(FolderOpen, 15));
  element.append(text, reveal);
  element.hidden = true;
  return {
    element,
    show(saved: string): void {
      path = saved;
      text.textContent = saved.split(/[\\/]/).pop() ?? saved;
      text.title = saved;
      element.hidden = false;
      showToast("已导出 " + text.textContent, "success");
    },
  };
}

export function updateStudioTickets(input: HTMLSelectElement, tickets: SessionSummary[], selected: Pick<SessionSummary, "id" | "title"> | null, emptyLabel: string): void {
  const options: Pick<SessionSummary, "id" | "title">[] = [...tickets];
  if (selected && !options.some(item => item.id === selected.id)) options.unshift(selected);
  replaceSelectOptions(input, new Option(emptyLabel, ""), ...options.map(item => new Option('#' + item.id + ' · ' + item.title, String(item.id))));
  input.value = selected ? String(selected.id) : "";
}

interface StudioTicket {
  detail: SessionDetail;
  record: LocalRecord | null;
  basis: string[];
  checklist: ChecklistItem[];
  packLine: string;
  demo: boolean;
  warnings: string[];
}

export function sourceLine(parts: Array<string | null | undefined>): string {
  return parts.map(part => part?.trim()).filter(Boolean).join(" · ");
}

function readBasis(record: LocalRecord): string[] {
  if (record.mode === "ai") {
    const result = parseAiResult(record.result_json);
    if (!result) throw new Error("历史记录无法读取");
    return [...new Set(aiBasisLines(result))];
  }
  const result = JSON.parse(record.result_json) as RetrievalResult | null;
  if (!result || !Array.isArray(result.fault_codes) || !Array.isArray(result.materials)) throw new Error("检索结果无法读取");
  const faults = result.fault_codes.map(hit =>
    sourceLine([sourceLabel(hit.pack_source), hit.document_title, hit.section, formatPageLabel(hit.page, hit.page, hit.print_page, hit.print_page)]));
  const materials = result.materials.filter(hit => hit.kind !== "note").map(hit =>
    sourceLine([sourceLabel(hit.pack_source), hit.document_title, sectionName(hit.section, hit.text), formatPageLabel(hit.page_start, hit.page_end, hit.print_page_start, hit.print_page_end)]));
  return [...new Set([...faults, ...materials].filter(Boolean))];
}

export async function readStudioTicket(sessionId: number, recordId: number | null, pack: PackInfoDto | null): Promise<StudioTicket> {
  const detail = await getSession(sessionId);
  if (!detail || detail.session.kind !== "troubleshoot") throw new Error("未找到这条排查工单");
  const turns = detail.turns.filter(turn => turn.kind === "troubleshoot" && turn.record_id !== null);
  if (recordId !== null && !turns.some(turn => turn.record_id === recordId)) throw new Error("排查记录与工单不匹配");
  const latest = turns.reduce<(typeof turns)[number] | null>((best, turn) => !best || turn.seq > best.seq ? turn : best, null);
  const id = recordId ?? latest?.record_id ?? null;
  let record = id === null ? null : await getRecord(id);
  if (id !== null && !record) throw new Error("这条排查记录已不存在");

  const warnings: string[] = [];
  let checklist: ChecklistItem[] = [];
  let basis: string[] = [];
  if (record) {
    try {
      basis = readBasis(record);
    } catch {
      warnings.push("未能读取该记录的手册出处。");
    }
    try {
      checklist = await readChecklist(record.id);
    } catch {
      warnings.push("未能读取该记录的实测清单。");
    }
  }
  // A follow-up can be just a field note. Only a verified, public citation may pass
  // from the engineering context to a device report. Do not copy internal evidence.
  const device = await ticketSource(sessionId);
  let origin = record;
  if (device && record) {
    const first = turns.reduce((a, b) => a.seq < b.seq ? a : b);
    origin = first.record_id !== null && first.record_id !== id ? await getRecord(first.record_id) : record;
    basis = device.basis ? [device.basis] : [];
    warnings.push(device.basis ? '出处取自建单时选定的公开手册。请核对型号和文档页次。'
      : '这份设备工单没有已核验的公开手册出处，请由工程师补充核对。');
    const symptom = origin && origin.id !== record.id
      ? '建单现象：' + confirmedSymptom(origin.symptom) + '\n跟进记录：' + confirmedSymptom(record.symptom) : confirmedSymptom(record.symptom);
    record = { ...record, symptom, model: device.model || null, fault_code: record.fault_code || origin?.fault_code || null };
  }
  const demo = isDemoRecord(record, pack) || isDemoRecord(origin, pack) || (!record && pack?.demo === true);
  const packText = recordSourceText(origin, pack);
  const packLine = device && !device.basis ? '无已核验的公开手册出处' : packText ? "资源包来源：" + packText : "";
  return { detail, record, checklist, basis, demo, warnings, packLine };
}

interface StudioOptions {
  getPack: () => PackInfoDto | null;
  confirmReplace: (message: string) => Promise<boolean>;
}

function reportSection(title: string, contents: Node): HTMLElement {
  const section = studioEl("section", "report-paper-section");
  section.append(studioEl("h2", "", title), contents);
  return section;
}

function renderReportPaper(content: HTMLElement, report: ServiceReportExport, date: string): void {
  const template = TEMPLATES.find(item => item.key === report.template) ?? TEMPLATES[0];
  const header = studioEl("header", "report-paper-heading");
  const stamp = studioEl("div", "report-paper-stamp");
  stamp.append(studioEl("span", "", "技术支持平台 · " + template.heading), studioEl("time", "", date));
  header.append(stamp, studioEl("h1", "", report.title || "报告标题"));
  content.replaceChildren(header);
  if (report.is_demo) content.append(studioEl("p", "studio-demo report-paper-demo", "演示资源包记录，内容仅用于演示。"));

  const equipment = studioEl("dl", "report-equipment");
  for (const [label, value] of [
    ["客户 / 现场", report.customer], ["设备型号", report.model],
    ["故障代码", report.fault_code], ["负载类型", report.load_type],
  ]) {
    const entry = studioEl("div");
    entry.append(studioEl("dt", "", label), studioEl("dd", "", value || "—"));
    equipment.append(entry);
  }
  content.append(reportSection("设备铭牌", equipment));
  content.append(reportSection("故障现象 / 结论", studioEl("p", "report-paper-copy", report.symptom || "—")));
  content.append(reportSection("原因分析", studioEl("p", "report-paper-copy", report.root_cause || "—")));
  if (report.checklist.length) {
    const table = studioEl("table", "report-checklist-table");
    const headings = table.createTHead().insertRow();
    for (const label of ["步骤", "结果", "实测简注"]) {
      const th = studioEl("th", "", label);
      th.scope = "col";
      headings.append(th);
    }
    const tableBody = table.createTBody();
    const statuses = { pending: "未测", normal: "正常", abnormal: "异常" };
    for (const item of report.checklist) {
      const row = tableBody.insertRow();
      for (const value of [item.text, statuses[item.status], item.note || "—"]) row.append(studioEl("td", "", value));
    }
    content.append(reportSection("现场实测排查记录", table));
  }
  if (report.basis_lines.length) {
    const basis = studioEl("ol", "report-basis");
    for (const line of report.basis_lines) basis.append(studioEl("li", "", line));
    content.append(reportSection("排查依据索引", basis));
  }
  const measures = studioEl("div");
  measures.append(studioEl("p", "report-paper-copy", report.resolution || "—"), studioEl("p", "report-safety", SAFETY));
  content.append(reportSection("处理建议与安全提示", measures));
  if (report.note) content.append(reportSection("备注", studioEl("p", "report-paper-copy", report.note)));
  if (report.include_sign) {
    const sign = studioEl("div", "report-signatures");
    for (const label of SIGNATURES) {
      const block = studioEl("div");
      block.append(studioEl("span", "", label), studioEl("small", "", "日期：_______________"));
      sign.append(block);
    }
    content.append(reportSection("双方签字确认", sign));
  }
  if (report.pack_line) content.append(studioEl("footer", "report-paper-footer", report.pack_line));
}

export function createReportStudio(opts: StudioOptions) {
  const element = studioEl("section", "doc-studio report-studio");
  element.setAttribute("aria-label", "服务报告出具");
  const sidebar = studioEl("aside", "studio-controls");
  const stage = studioEl("div", "studio-stage report-stage");
  const ruler = studioEl("div", "studio-stage-label", "A4 打印预览");
  const scroll = studioEl("div", "report-preview-scroll");
  const paper = studioEl("article", "report-paper");
  paper.setAttribute("aria-label", "服务报告实时预览");
  const paperContent = studioEl("div", "report-paper-content");
  paperContent.tabIndex = 0;
  paper.append(paperContent);
  scroll.append(paper);
  stage.append(ruler, scroll);
  element.append(sidebar, stage);

  let template: ReportTemplate = "troubleshoot";
  let source: StudioTicket | null = null;
  let tickets: SessionSummary[] = [];
  let fieldChanged = false;
  let titleEdited = false;
  let importing = false;
  let exporting = false;
  const controls = new Map<keyof ExtractedDraftFields, HTMLInputElement | HTMLTextAreaElement>();
  const templateGroup = studioEl("div", "studio-segments report-templates");
  templateGroup.setAttribute("role", "group");
  templateGroup.setAttribute("aria-label", "报告模板");
  const templateButtons = TEMPLATES.map(item => studioButton(item.label, () => {
    if (template === item.key) return;
    const previous = defaultTitle(source?.record ?? null);
    template = item.key;
    const title = controls.get("title")!;
    if (!titleEdited || title.value === previous) title.value = defaultTitle(source?.record ?? null);
    fieldChanged = true;
    render();
  }, "studio-segment"));
  templateGroup.append(...templateButtons);
  const ticket = createNativeSelect();
  const sourceStatus = studioEl("p", "studio-notice");
  sourceStatus.setAttribute("role", "status");
  const notes = studioEl("ul", "studio-warnings");
  notes.setAttribute("aria-label", "草稿核对提示");
  const fields = studioEl("div", "report-fields");
  for (const [key, label, multiline] of FIELDS) {
    const field = multiline ? studioEl("textarea", "textarea") : studioEl("input", "input");
    field.name = key;
    if (field instanceof HTMLTextAreaElement) field.rows = 3;
    field.addEventListener("input", () => {
      if (key === "title") titleEdited = true;
      fieldChanged = true;
      render();
    });
    controls.set(key, field);
    const wrapper = studioField(label, field);
    if (multiline || key === "title") wrapper.classList.add("is-wide");
    fields.append(wrapper);
  }
  const toggles = studioEl("fieldset", "studio-options");
  toggles.append(studioEl("legend", "", "附加内容"));
  const [includeChecklist, includeBasis, includeSign] = ["附带现场实测排查清单表", "附带手册出处索引", "附带双方签字确认栏"].map(label => {
    const control = studioEl("input");
    control.type = "checkbox";
    control.checked = true;
    control.addEventListener("change", () => { fieldChanged = true; render(); });
    const line = studioEl("label", "studio-check");
    line.append(control, studioEl("span", "", label));
    toggles.append(line);
    return control;
  });
  sidebar.append(
    studioEl("h2", "studio-control-title", "报告模板"), templateGroup,
    studioField("关联工单", ticket), sourceStatus, notes,
    studioEl("h2", "studio-control-title", "报告内容"), fields, toggles,
  );

  const actions = studioEl("div", "studio-actions");
  const feedback = createExportFeedback();
  const formats: ReadonlyArray<readonly [string, ReportExportFormat]> = [
    ["导出打印 HTML", "html"], ["导出 Word (.docx)", "docx"], ["导出 Markdown", "md"],
  ];
  const exportButtons = formats.map(([label, format]) => {
    const action = studioButton(label, () => { void exportCurrent(format); },
      format === "docx" ? "btn btn-primary" : "btn");
    if (format === "docx") action.prepend(icon(Download, 15));
    return action;
  });
  actions.append(...exportButtons);

  function modelOf(record: LocalRecord | null): string {
    if (!record) return "";
    if (record.mode !== "ai") return record.model?.trim() ?? "";
    // AI 记录的 model 字段是模型名。只从当时的显式输入条件取设备型号。
    return /^型号：([^；\r\n]+)(?:；|\r?\n)/.exec(record.symptom)?.[1]?.trim() ?? "";
  }

  function defaultTitle(record: LocalRecord | null): string {
    return [modelOf(record), record?.fault_code, TEMPLATES.find(item => item.key === template)!.heading].filter(Boolean).join(" ");
  }

  function currentReport(): ServiceReportExport {
    const fields = Object.fromEntries([...controls].map(([key, input]) => [key, input.value.trim()])) as unknown as ExtractedDraftFields;
    return {
      ...fields, template, include_sign: includeSign.checked,
      basis_lines: includeBasis.checked ? source?.basis ?? [] : [],
      checklist: includeChecklist.checked ? source?.checklist ?? [] : [],
      pack_line: source?.packLine || "资料来源：未记录资源包",
      is_demo: source?.demo ?? false,
    };
  }

  function render(): void {
    draftChanged();
    const payload = currentReport();
    templateButtons.forEach((button, index) => button.setAttribute("aria-pressed", String(TEMPLATES[index].key === template)));
    exportButtons.forEach(button => { button.disabled = exporting || importing || !payload.title; });
    [...controls.values(), ...templateButtons, includeChecklist, includeBasis, includeSign].forEach(input => { input.disabled = importing; });
    ticket.disabled = importing;
    renderReportPaper(paperContent, payload, localIsoNow().slice(0, 10));
  }

  function showWarnings(items: string[]): void {
    notes.replaceChildren(...items.map(item => studioEl("li", "", item)));
    notes.hidden = items.length === 0;
  }

  function selectCurrent(): void {
    updateStudioTickets(ticket, tickets, source?.detail.session ?? null, "空白新建");
  }

  function fill(fields: Partial<ExtractedDraftFields>, replace = true): void {
    for (const [key, input] of controls) {
      const value = fields[key]?.trim();
      if (replace || value) input.value = value ?? "";
    }
  }

  async function openTicket(sessionId: number | null, recordId: number | null = null): Promise<void> {
    selectCurrent();
    if (importing) return;
    if (source && source.detail.session.id === sessionId && recordId !== null && source.record?.id === recordId) return;
    if (fieldChanged && !await opts.confirmReplace("导入或新建报告会替换当前表单中的修改。")) return;
    if (importing) return;
    importing = true;
    sourceStatus.textContent = sessionId === null ? "" : "正在读取工单及实测清单…";
    render();
    try {
      if (sessionId === null) {
        source = null;
        fill({ title: defaultTitle(null) });
        sourceStatus.textContent = "";
      } else {
        const data = await readStudioTicket(sessionId, recordId, opts.getPack());
        const projectId = data.detail.session.project_id;
        const project = projectId === null ? null : (await listProjects().catch(() => [])).find(item => item.id === projectId);
        const record = data.record;
        source = data;
        fill({
          title: defaultTitle(record),
          customer: sourceLine([project?.name, project?.site === project?.name ? null : project?.site]),
          model: modelOf(record), fault_code: record?.fault_code ?? "", load_type: record?.load_type ?? "",
          symptom: confirmedSymptom(record?.symptom ?? ""),
        });
        sourceStatus.textContent = record ? "" : "这份工单还没有排查记录，可填写后独立导出。";
      }
      paperContent.scrollTop = 0;
      fieldChanged = false;
      titleEdited = false;
      showWarnings(source?.warnings ?? []);
    } catch (err) {
      sourceStatus.textContent = "导入工单失败：" + (err instanceof Error ? err.message : String(err));
    } finally {
      importing = false;
      selectCurrent();
      render();
    }
  }

  async function exportCurrent(format: ReportExportFormat): Promise<void> {
    if (exporting || importing) return;
    const payload = currentReport();
    if (!payload.title) return;
    exporting = true;
    render();
    try {
      feedback.show(await exportReport(source?.record?.id ?? null, payload, format, localIsoNow()));
      if (JSON.stringify(payload) === JSON.stringify(currentReport())) fieldChanged = false;
    } catch (err) {
      showToast("导出服务报告失败：" + String(err), "error");
    } finally {
      exporting = false;
      render();
    }
  }

  ticket.addEventListener("change", () => { void openTicket(ticket.value ? Number(ticket.value) : null); });
  fill({ title: defaultTitle(null) });
  showWarnings([]);
  selectCurrent();
  render();
  return {
    element, actions, feedback: feedback.element, openTicket,
    isDirty: () => fieldChanged,
    async applyExternal(id: number, recordId: number, fields: Partial<ExtractedDraftFields>): Promise<void> {
      if (fieldChanged || importing || exporting) throw new Error("报告正在编辑，请先处理已有草稿");
      const data = await readStudioTicket(id, recordId, opts.getPack());
      if (fieldChanged || importing || exporting) throw new Error("报告正在编辑，请先处理已有草稿");
      source = data;
      const rec = data.record;
      fill({model: modelOf(rec), fault_code: rec?.fault_code ?? "", load_type: rec?.load_type ?? "",
        symptom: confirmedSymptom(rec?.symptom ?? ""), ...fields});
      fieldChanged = true;
      titleEdited = true;
      sourceStatus.textContent = "MCP 草稿 · 请核对内容及工单出处后再导出";
      showWarnings(data.warnings);
      selectCurrent();
      render();
      paperContent.scrollTop = 0;
    },
    updateTickets(items: SessionSummary[]): void { tickets = items; selectCurrent(); },
  };
}
