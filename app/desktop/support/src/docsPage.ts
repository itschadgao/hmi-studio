import { listSessions } from "./api";
import { icon } from "./icons";
import { ArrowRight, ChartNoAxesColumn, ChevronLeft, FileText } from "./lucide";
import { SCENARIOS } from "./pptOutlines";
import { createPptStudio, type PptContext } from "./pptStudio";
import { createReportStudio } from "./reportStudio";
import { REPORTS } from "./reportTemplates";
import { studioButton, studioEl } from "./studioKit";
import type { AnalyticsRange, PackInfoDto, PptScenario, ReportTemplate, SessionSummary } from "./types";
import { showToast } from "./ui";
import "./styles/docs.css";

type Workshop = "report" | "ppt";

/** 文档输出：先选要做什么，再进入编辑页。两个编辑器各保留一份草稿。 */
export function createDocsPage(getPack: () => PackInfoDto | null, currentTicket: () => number | null) {
  const element = studioEl("section", "docs-studio-page");
  element.setAttribute("aria-label", "文档输出");

  const confirm = studioEl("dialog", "shell-dialog studio-confirm");
  const confirmTitle = studioEl("h2", "", "替换当前内容？");
  confirmTitle.id = "studio-confirm-title";
  confirm.setAttribute("aria-labelledby", confirmTitle.id);
  const message = studioEl("p");
  const confirmActions = studioEl("div", "shell-dialog-actions");
  const cancel = studioButton("保留当前内容", () => confirm.close("cancel"));
  const replace = studioButton("替换", () => confirm.close("replace"), "btn btn-primary");
  confirmActions.append(cancel, replace);
  confirm.append(confirmTitle, message, confirmActions);
  document.body.append(confirm);

  function confirmReplace(text: string): Promise<boolean> {
    if (confirm.open) return Promise.resolve(false);
    confirm.returnValue = "cancel";
    message.textContent = text;
    return new Promise(resolve => {
      confirm.addEventListener("close", () => resolve(confirm.returnValue === "replace"), { once: true });
      confirm.showModal();
      cancel.focus();
    });
  }

  const studios = { report: createReportStudio({ getPack, confirmReplace }), ppt: createPptStudio({ getPack, confirmReplace }) };
  let tickets: SessionSummary[] = [];
  let refreshRevision = 0;

  // ---- 选择页 ----
  const start = studioEl("div", "docs-start");
  const intro = studioEl("p", "docs-start-intro");
  const drafts = studioEl("div", "docs-drafts");
  drafts.setAttribute("role", "group");
  drafts.setAttribute("aria-label", "继续编辑");
  start.append(studioEl("h1", "", "文档输出"), intro, drafts,
    group("文档", "Word，可另存为网页或 Markdown", REPORTS.map(item => card(item.name, item.summary, FileText, () => { void openReport(item.key, item.planned ? null : ticketInUse(), null); }))),
    group("演示文稿", "PPT，可直接全屏演示", SCENARIOS.map(item => card(item.name, item.summary, ChartNoAxesColumn, () => {
      void openPpt(item.key, item.source === "ticket" ? { sessionId: ticketInUse() } : {});
    }))));

  function group(name: string, detail: string, cards: HTMLElement[]): HTMLElement {
    const section = studioEl("section", "docs-group");
    const heading = studioEl("h2", "", name);
    heading.append(studioEl("small", "", detail));
    const grid = studioEl("div", "docs-cards");
    grid.append(...cards);
    section.append(heading, grid);
    return section;
  }

  function card(name: string, summary: string, glyph: typeof FileText, run: () => void): HTMLElement {
    const button = studioButton("", run, "docs-card");
    const text = studioEl("span");
    text.append(studioEl("strong", "", name), studioEl("small", "", summary));
    button.append(icon(glyph, 18), text);
    return button;
  }

  // ---- 编辑页 ----
  const editor = studioEl("div", "docs-editor");
  const header = studioEl("header", "docs-studio-header");
  const back = studioButton("全部文档", showStart, "btn btn-ghost docs-back");
  back.prepend(icon(ChevronLeft, 16));
  const name = studioEl("h1", "docs-editor-name");
  header.append(back, name);
  const workspace = studioEl("div", "docs-studio-workspace");
  for (const studio of Object.values(studios)) {
    header.append(studio.feedback.element, studio.actions);
    workspace.append(studio.element);
  }
  editor.append(header, workspace);
  element.append(start, editor);

  const ticketInUse = () => {
    const id = currentTicket();
    return id !== null && tickets.some(item => item.id === id) ? id : null;
  };

  function showStart(): void {
    const id = ticketInUse();
    const ticket = tickets.find(item => item.id === id);
    intro.textContent = ticket ? "选择要做的文档。需要工单内容的会带入当前工单 #" + ticket.id + "「" + ticket.title + "」，打开后可以更换。"
      : tickets.length ? "选择要做的文档。打开后可以选一张工单带入内容，也可以空白填写。" : "选择要做的文档，按栏目填写后导出。";
    const open = (Object.keys(studios) as Workshop[]).flatMap(key => {
      const draft = studios[key].current();
      if (!draft) return [];
      const button = studioButton("", () => show(key), "docs-draft");
      const text = studioEl("span");
      text.append(studioEl("strong", "", draft.title), studioEl("small", "", draft.name + (draft.dirty ? " · 有改动未导出" : "")));
      button.append(text, "继续编辑", icon(ArrowRight, 14));
      return [button];
    });
    drafts.replaceChildren(...open);
    drafts.hidden = !open.length;
    start.hidden = false;
    editor.hidden = true;
  }

  function show(workshop: Workshop): void {
    start.hidden = true;
    editor.hidden = false;
    name.textContent = studios[workshop].current()?.name ?? "";
    for (const [key, studio] of Object.entries(studios)) {
      const active = key === workshop;
      studio.element.hidden = studio.actions.hidden = !active;
      studio.feedback.select(active);
    }
  }

  async function openReport(template: ReportTemplate, sessionId: number | null, recordId: number | null): Promise<void> {
    if (await studios.report.open(template, sessionId, recordId)) show("report");
  }
  async function openPpt(scenario: PptScenario, context: PptContext): Promise<void> {
    if (await studios.ppt.open(scenario, context)) show("ppt");
  }

  async function refresh(): Promise<void> {
    const revision = ++refreshRevision;
    try {
      const items = (await listSessions(null, 500)).filter(item => item.kind === "troubleshoot").slice(0, 100);
      if (revision !== refreshRevision) return;
      tickets = items;
      studios.report.updateTickets(items);
      studios.ppt.updateTickets(items);
    } catch {
      if (revision === refreshRevision) showToast("暂时无法读取工单列表，可空白填写文档。", "info");
    }
    if (revision === refreshRevision && !start.hidden) showStart();
  }

  showStart();
  return {
    element, refresh, showStart, openReport, openPpt,
    isDirty: () => studios.report.isDirty() || studios.ppt.isDirty(),
    openMonthlyPpt: (range: AnalyticsRange) => openPpt("monthly", { range }),
  };
}
