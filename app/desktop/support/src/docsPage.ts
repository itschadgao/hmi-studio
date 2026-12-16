import { listSessions } from "./api";
import { createPptStudio } from "./pptStudio";
import { createReportStudio, studioButton, studioEl } from "./reportStudio";
import type { AnalyticsRange, PackInfoDto } from "./types";
import { showToast } from "./ui";
import "./styles/docs.css";

type Workshop = "report" | "ppt";

export function createDocsPage(getPack: () => PackInfoDto | null, currentTicket: () => number | null) {
  const element = studioEl("section", "docs-studio-page");
  element.setAttribute("aria-label", "文档输出");
  const header = studioEl("header", "docs-studio-header");
  const tabs = studioEl("div", "studio-segments docs-workshops");
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", "文档工坊");
  const toolbar = studioEl("div", "docs-studio-toolbar");
  const results = studioEl("div", "docs-studio-results");
  const workspace = studioEl("div", "docs-studio-workspace");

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

  const report = createReportStudio({ getPack, confirmReplace });
  const ppt = createPptStudio({ getPack, confirmReplace });
  const studios = { report, ppt };
  const tabButtons = {
    report: studioButton("服务报告出具", () => show("report"), "studio-segment"),
    ppt: studioButton("PPT 生成", () => show("ppt"), "studio-segment"),
  };
  tabs.append(tabButtons.report, tabButtons.ppt);
  toolbar.append(report.actions, ppt.actions);
  for (const [key, studio] of Object.entries(studios)) {
    const wrapper = studioEl("div", "docs-result-panel");
    wrapper.dataset.workshop = key;
    wrapper.append(studio.feedback);
    results.append(wrapper);
    workspace.append(studio.element);
  }
  const importCurrent = studioButton("从当前工单填写", () => {
    const id = currentTicket();
    if (id !== null) void report.openTicket(id);
  }, "btn use-current-ticket");
  importCurrent.hidden = true;
  header.append(tabs, importCurrent, toolbar);
  element.append(header, results, workspace);
  let refreshRevision = 0;

  function show(workshop: Workshop): void {
    importCurrent.hidden = workshop !== "report" || currentTicket() === null;
    for (const [key, studio] of Object.entries(studios) as [Workshop, typeof studios[Workshop]][]) {
      const active = key === workshop;
      tabButtons[key].setAttribute("aria-pressed", String(active));
      studio.element.hidden = studio.actions.hidden = !active;
      results.querySelector<HTMLElement>('[data-workshop="' + key + '"]')!.hidden = !active;
    }
  }

  async function refresh(): Promise<void> {
    const revision = ++refreshRevision;
    try {
      const tickets = (await listSessions(null, 500)).filter(item => item.kind === "troubleshoot").slice(0, 100);
      if (revision !== refreshRevision) return;
      const id = currentTicket();
      importCurrent.hidden = report.element.hidden || id === null;
      importCurrent.textContent = id === null ? '' : '从工单 #' + id + ' 填写';
      report.updateTickets(tickets);
      ppt.updateTickets(tickets);
    } catch {
      if (revision === refreshRevision) showToast("暂时无法读取工单列表，可继续编辑独立文档。", "info");
    }
  }

  show("report");
  return {
    element, refresh,
    isDirty: () => report.isDirty() || ppt.isDirty(),
    async fillReport(...args: Parameters<typeof report.applyExternal>): Promise<void> {
      await report.applyExternal(...args);
      show("report");
    },
    async fillPpt(...args: Parameters<typeof ppt.applyExternal>): Promise<void> {
      await ppt.applyExternal(...args);
      show("ppt");
    },
    async openReport(sessionId: number | null, recordId: number | null): Promise<void> {
      show("report");
      await report.openTicket(sessionId, recordId);
    },
    async openEightD(sessionId: number | null): Promise<void> {
      show("ppt");
      await ppt.openContext("8d", { sessionId });
    },
    async openMonthlyPpt(range: AnalyticsRange): Promise<void> {
      show("ppt");
      await ppt.openContext("monthly", { range, sessionId: null });
    },
  };
}
