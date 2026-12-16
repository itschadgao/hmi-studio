import { aiBasisLines, parseAiResult } from "./aiAnswer";
import { exportReport, getRecord, getSession, listProjects, loadCaseDraft, ticketSource } from "./api";
import { createActionMenu } from "./actionMenu";
import { readChecklist } from "./checklist";
import { draftChanged } from "./host";
import { icon } from "./icons";
import { confirmedSymptom } from "./intakeRecord";
import { Download, Plus, X } from "./lucide";
import { createNativeSelect } from "./nativeSelect";
import { recordSourceText, sourceLabel } from "./packSource";
import { formatPageLabel } from "./pageLabel";
import { isDemoRecord } from "./recordSource";
import { isTable, reportSpec, type ReportSpec, type TableSection } from "./reportTemplates";
import { sectionName } from "./sectionTitle";
import { createExportFeedback, sourceLine, studioButton, studioEl, studioField, updateStudioTickets, type StudioOptions } from "./studioKit";
import { localIsoNow } from "./time";
import { showToast } from "./ui";
import type {
  ChecklistItem, PackInfoDto, Project, Record as LocalRecord, ReportExportFormat, ReportSectionDto, ReportTemplate,
  RetrievalResult, ServiceReportExport, SessionDetail, SessionSummary,
} from "./types";

const SAFETY = "请工程师逐项核对事实、参数和资料出处，按设备手册及现场安全规程操作。";
const SIGN_LINE = "________________";
const STATUS = { pending: "未测", normal: "正常", abnormal: "异常" };

export interface StudioTicket {
  detail: SessionDetail;
  record: LocalRecord | null;
  basis: string[];
  checklist: ChecklistItem[];
  packLine: string;
  demo: boolean;
  warnings: string[];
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
  if (!detail || !["troubleshoot", "report"].includes(detail.session.kind)) throw new Error("未找到这条排查工单");
  const turns = detail.turns.filter(turn => turn.kind !== "lookup" && turn.record_id !== null);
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

/** 表格栏目的编辑器：每行一组输入框，空行不导出。 */
function createTableEditor(section: TableSection, changed: () => void) {
  const element = studioEl("div", "studio-table");
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", section.label);
  const body = studioEl("div", "studio-table-rows");
  const add = studioButton("添加一行", () => {
    append([]).querySelector("input")?.focus();
    changed();
  }, "btn btn-ghost studio-table-add");
  add.prepend(icon(Plus, 14));
  element.append(body, add);

  function append(values: readonly string[]): HTMLElement {
    const row = studioEl("div", "studio-table-row");
    row.style.setProperty("--columns", String(section.columns.length > 3 ? 2 : section.columns.length));
    section.columns.forEach((label, index) => {
      const input = studioEl("input", "input");
      input.value = values[index] ?? "";
      input.placeholder = label;
      input.title = label;
      input.setAttribute("aria-label", section.label + " · " + label);
      input.addEventListener("input", changed);
      row.append(input);
    });
    const remove = studioButton("", () => {
      const next = (row.nextElementSibling ?? row.previousElementSibling)?.querySelector("input") ?? add;
      row.remove();
      next.focus();
      changed();
    }, "studio-table-remove");
    remove.append(icon(X, 13));
    remove.title = "删除这一行";
    remove.setAttribute("aria-label", "删除这一行");
    row.append(remove);
    body.append(row);
    return row;
  }

  return {
    element,
    rows: () => [...body.children].map(row => [...row.querySelectorAll("input")].map(input => input.value.trim())),
    set(rows: readonly (readonly string[])[]): void {
      body.replaceChildren();
      rows.forEach(append);
    },
  };
}

function reportSection(title: string, contents: Node): HTMLElement {
  const section = studioEl("section", "report-paper-section");
  section.append(studioEl("h2", "", title), contents);
  return section;
}

function renderReportPaper(content: HTMLElement, report: ServiceReportExport, date: string): void {
  const header = studioEl("header", "report-paper-heading");
  const stamp = studioEl("div", "report-paper-stamp");
  stamp.append(studioEl("span", "", "技术支持平台 · " + reportSpec(report.template).heading), studioEl("time", "", date));
  header.append(stamp, studioEl("h1", "", report.title || "报告标题"));
  content.replaceChildren(header);
  if (report.is_demo) content.append(studioEl("p", "studio-demo report-paper-demo", "演示资源包记录，内容仅用于演示。"));

  const info = studioEl("dl", "report-equipment");
  for (const [label, value] of report.info) {
    const entry = studioEl("div");
    entry.append(studioEl("dt", "", label), studioEl("dd", "", value || "—"));
    info.append(entry);
  }
  content.append(reportSection("基本信息", info));
  for (const { title, body, table } of report.sections) {
    const part = studioEl("div");
    if (body) part.append(studioEl("p", "report-paper-copy", body));
    if (table) {
      const grid = studioEl("table", "report-paper-table");
      const headings = grid.createTHead().insertRow();
      for (const label of table.columns) {
        const th = studioEl("th", "", label);
        th.scope = "col";
        headings.append(th);
      }
      const rows = grid.createTBody();
      for (const values of table.rows) {
        const row = rows.insertRow();
        for (const value of values) row.append(studioEl("td", "", value));
      }
      part.append(grid);
    }
    content.append(reportSection(title, part));
  }
  if (report.basis_lines.length) {
    const basis = studioEl("ol", "report-basis");
    for (const line of report.basis_lines) basis.append(studioEl("li", "", line));
    content.append(reportSection("手册出处", basis));
  }
  content.append(reportSection("安全提示与核对", studioEl("p", "report-safety", SAFETY)));
  if (report.signers.length) {
    const sign = studioEl("div", "report-signatures");
    for (const signer of report.signers) {
      const block = studioEl("div");
      block.append(studioEl("span", "", signer + "：" + SIGN_LINE), studioEl("small", "", "日期：" + SIGN_LINE));
      sign.append(block);
    }
    content.append(reportSection("签字确认", sign));
  }
  if (report.pack_line) content.append(studioEl("footer", "report-paper-footer", report.pack_line));
}

function plainText(report: ServiceReportExport): string {
  const lines = [report.title, "", ...report.info.filter(([, value]) => value).map(([label, value]) => label + "：" + value)];
  for (const { title, body, table } of report.sections) {
    lines.push("", "【" + title + "】");
    if (body) lines.push(body);
    if (table) lines.push(table.columns.join("\t"), ...table.rows.map(row => row.join("\t")));
  }
  if (report.basis_lines.length) lines.push("", "【手册出处】", ...report.basis_lines.map((line, i) => i + 1 + ". " + line));
  lines.push("", SAFETY);
  if (report.pack_line) lines.push(report.pack_line);
  return lines.join("\n");
}

type Values = Record<string, string | string[][]>;

/** 工单里能确认的内容。原因和措施只取工程师写过的案例草稿。 */
async function ticketValues(data: StudioTicket): Promise<Values> {
  const { record, detail, checklist } = data;
  const projectId = detail.session.project_id;
  const [projects, draft] = await Promise.all([
    projectId === null ? [] : listProjects().catch((): Project[] => []),
    record ? loadCaseDraft(record.id).catch(() => null) : null,
  ]);
  const project = projects.find(item => item.id === projectId);
  return {
    customer: sourceLine([project?.name, project?.site === project?.name ? null : project?.site]),
    model: modelOf(record), fault_code: record?.fault_code ?? "", load_type: record?.load_type ?? "",
    intake_date: detail.session.created_at?.slice(0, 10) ?? "",
    symptom: confirmedSymptom(record?.symptom ?? ""),
    root_cause: draft?.root_cause ?? "", resolution: draft?.resolution ?? "",
    checklist: checklist.map(item => [item.text, STATUS[item.status], item.note]),
  };
}

function modelOf(record: LocalRecord | null): string {
  if (!record) return "";
  if (record.mode !== "ai") return record.model?.trim() ?? "";
  // AI 记录的 model 字段是模型名。只从当时的显式输入条件取设备型号。
  return /^型号：([^；\r\n]+)(?:；|\r?\n)/.exec(record.symptom)?.[1]?.trim() ?? "";
}

export function createReportStudio(opts: StudioOptions) {
  const element = studioEl("section", "doc-studio report-studio");
  element.setAttribute("aria-label", "文档编辑");
  const sidebar = studioEl("aside", "studio-controls");
  const scroll = studioEl("div", "studio-stage report-preview-scroll");
  scroll.tabIndex = 0;
  scroll.setAttribute("role", "region");
  scroll.setAttribute("aria-label", "文档实时预览");
  const paper = studioEl("article", "report-paper");
  scroll.append(paper);
  element.append(sidebar, scroll);

  let spec: ReportSpec = reportSpec("troubleshoot");
  let opened = false;
  let source: StudioTicket | null = null;
  let tickets: SessionSummary[] = [];
  let fieldChanged = false;
  let importing = false;
  let exporting = false;
  let texts = new Map<string, HTMLInputElement | HTMLTextAreaElement>();
  let tables = new Map<string, ReturnType<typeof createTableEditor>>();

  const ticket = createNativeSelect();
  const sourceStatus = studioEl("p", "studio-notice");
  sourceStatus.setAttribute("role", "status");
  const notes = studioEl("ul", "studio-warnings");
  notes.setAttribute("aria-label", "草稿核对提示");
  const title = studioEl("input", "input");
  title.name = "title";
  title.addEventListener("input", edited);
  const info = studioEl("div", "report-fields");
  const sections = studioEl("div", "report-sections");
  const toggles = studioEl("fieldset", "studio-options");
  toggles.append(studioEl("legend", "", "文末附加"));
  const [includeBasis, includeSign] = ["手册出处", "签字栏"].map(label => {
    const control = studioEl("input");
    control.type = "checkbox";
    control.checked = true;
    control.addEventListener("change", edited);
    const line = studioEl("label", "studio-check");
    line.append(control, studioEl("span", "", label));
    toggles.append(line);
    return control;
  });
  sidebar.append(
    studioField("内容来自工单", ticket), sourceStatus, notes,
    studioField("文档标题", title),
    studioEl("h2", "studio-control-title", "基本信息"), info,
    studioEl("h2", "studio-control-title", "正文"),
    studioEl("p", "studio-notice", "没有填写的栏目不会出现在导出文件里。"), sections, toggles,
  );

  const feedback = createExportFeedback();
  const actions = studioEl("div", "studio-actions");
  const primary = studioButton("导出 Word", () => { void exportCurrent("docx"); }, "btn btn-primary");
  primary.prepend(icon(Download, 15));
  const more = createActionMenu("其他格式", [
    { label: "网页（可打印为 PDF）", run: () => { void exportCurrent("html"); } },
    { label: "Markdown", run: () => { void exportCurrent("md"); } },
    { label: "复制全文", run: () => {
      void navigator.clipboard.writeText(plainText(currentReport()))
        .then(() => showToast("已复制全文", "success"), () => showToast("无法写入剪贴板，请重试。", "error"));
    } },
  ]);
  actions.append(more, primary);

  function edited(): void {
    fieldChanged = true;
    render();
  }

  /** 按文档类型重建栏目。 */
  function build(values: Values): void {
    texts = new Map();
    tables = new Map();
    info.replaceChildren();
    sections.replaceChildren();
    for (const { key, label, hint } of spec.info) {
      const input = studioEl("input", "input");
      input.name = key;
      input.placeholder = hint ?? "";
      input.value = String(values[key] ?? "");
      input.addEventListener("input", edited);
      texts.set(key, input);
      info.append(studioField(label, input));
    }
    for (const section of spec.sections) {
      if (isTable(section)) {
        const table = createTableEditor(section, edited);
        const rows = values[section.key];
        table.set(Array.isArray(rows) && rows.length ? rows : section.rows ?? []);
        tables.set(section.key, table);
        const field = studioEl("div", "studio-field");
        field.append(studioEl("span", "", section.label), table.element);
        sections.append(field);
      } else {
        const input = studioEl("textarea", "textarea");
        input.name = section.key;
        input.rows = 3;
        input.placeholder = section.hint;
        input.value = String(values[section.key] ?? "");
        input.addEventListener("input", edited);
        texts.set(section.key, input);
        sections.append(studioField(section.label, input));
      }
    }
  }

  function currentReport(): ServiceReportExport {
    return {
      title: title.value.trim(), template: spec.key,
      info: spec.info.map(({ key, label }) => [label, texts.get(key)!.value.trim()]),
      sections: spec.sections.flatMap((section): ReportSectionDto[] => {
        if (!isTable(section)) {
          const body = texts.get(section.key)!.value.trim();
          return body ? [{ title: section.label, body }] : [];
        }
        // 参加人员这类预置空行供现场手填，其余空行不输出。
        const blank = section.rows?.some(row => !row.length);
        const rows = tables.get(section.key)!.rows().filter(row => blank || row.some(Boolean));
        return rows.length ? [{ title: section.label, table: { columns: [...section.columns], rows } }] : [];
      }),
      basis_lines: includeBasis.checked ? source?.basis ?? [] : [],
      signers: includeSign.checked ? [...spec.signers] : [],
      pack_line: source?.packLine ?? "",
      is_demo: source?.demo ?? false,
    };
  }

  function render(): void {
    draftChanged();
    const payload = currentReport();
    primary.disabled = exporting || importing || !payload.title;
    sidebar.inert = importing;
    renderReportPaper(paper, payload, localIsoNow().slice(0, 10));
  }

  function selectCurrent(): void {
    updateStudioTickets(ticket, tickets, source?.detail.session ?? null, "不带入，空白填写");
  }

  /** 返回 false 表示用户选择保留现有草稿。 */
  async function open(template: ReportTemplate, sessionId: number | null, recordId: number | null = null): Promise<boolean> {
    if (importing) return false;
    const same = opened && spec.key === template && (source?.detail.session.id ?? null) === sessionId
      && (recordId === null || source?.record?.id === recordId);
    if (same && fieldChanged) return true;
    if (fieldChanged && !await opts.confirmReplace("当前文档还没有导出，打开另一份会替换它。")) {
      selectCurrent();
      return false;
    }
    if (importing) return false;
    importing = true;
    sourceStatus.textContent = sessionId === null ? "" : "正在读取工单…";
    primary.disabled = sidebar.inert = true;
    try {
      const data = sessionId === null ? null : await readStudioTicket(sessionId, recordId, opts.getPack());
      const values = data ? await ticketValues(data) : {};
      spec = reportSpec(template);
      source = data;
      opened = true;
      feedback.clear();
      title.value = [values.model, values.fault_code, spec.heading].filter(Boolean).join(" ");
      build(values);
      sourceStatus.textContent = data && !data.record ? "这张工单还没有排查记录，可直接填写。" : "";
      notes.replaceChildren(...(data?.warnings ?? []).map(item => studioEl("li", "", item)));
      notes.hidden = !data?.warnings.length;
      sidebar.scrollTop = scroll.scrollTop = 0;
      fieldChanged = false;
      return true;
    } catch (err) {
      const message = "读取工单失败：" + (err instanceof Error ? err.message : String(err));
      if (!opened) showToast(message, "error");
      sourceStatus.textContent = message;
      return opened;
    } finally {
      importing = false;
      selectCurrent();
      render();
    }
  }

  async function exportCurrent(format: ReportExportFormat): Promise<void> {
    if (exporting || importing) return;
    const payload = currentReport();
    if (!payload.title) { title.focus(); showToast("请先填写文档标题。", "info"); return; }
    exporting = true;
    render();
    try {
      feedback.show(await exportReport(source?.record?.id ?? null, payload, format, localIsoNow()));
      if (JSON.stringify(payload) === JSON.stringify(currentReport())) fieldChanged = false;
    } catch (err) {
      showToast("导出文档失败：" + String(err), "error");
    } finally {
      exporting = false;
      render();
    }
  }

  ticket.addEventListener("change", () => { void open(spec.key, ticket.value ? Number(ticket.value) : null); });
  build({});
  selectCurrent();
  render();
  return {
    element, actions, feedback, open,
    isDirty: () => fieldChanged,
    current: () => opened ? { name: spec.name, title: title.value.trim() || "未命名文档", dirty: fieldChanged } : null,
    updateTickets(items: SessionSummary[]): void { tickets = items; selectCurrent(); },
  };
}
