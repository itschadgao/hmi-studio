import { draftChanged } from "./host";
import "./styles/checklist.css";
import { getSettings, setSetting } from "./api";
import type { AiResult, ChecklistItem, ChecklistStatus } from "./types";
import { showToast } from "./ui";

const statuses: ReadonlyArray<[ChecklistStatus, string]> = [
  ["pending", "未测"], ["normal", "正常"], ["abnormal", "异常"],
];

export function extractChecklistSteps(result: AiResult): string[] {
  const steps = new Set<string>();
  let listSection = false;
  for (const segment of result.segments) {
    if (segment.kind === "safety" || segment.kind === "question") {
      listSection = false;
      continue;
    }
    for (const raw of segment.text.split(/\r?\n/)) {
      const line = raw.replace(/\[#\d+\]/g, "").replace(/\*\*/g, "").trim();
      if (!line) continue;
      const ordered = /^\d+[.、)]\s+(.+)$/.exec(line);
      const bullet = /^[-*+]\s+(.+)$/.exec(line);
      if (ordered || bullet) {
        const step = (ordered ?? (listSection ? bullet : null))?.[1].trim();
        if (step) steps.add(step);
        if (steps.size > 15) return [];
      } else if (segment.kind === "heading" || /^#{1,6}\s/.test(line) || /[：:]$/.test(line)) {
        listSection = /排查|检查|步骤|建议/.test(line);
      }
    }
  }
  return steps.size >= 2 ? [...steps] : [];
}

export function buildFollowUpPrompt(items: ChecklistItem[]): string {
  const groups: string[] = ["【现场排查实测反馈】"];
  for (const [status, title] of [statuses[1], statuses[2], statuses[0]]) {
    const lines = items.filter(item => item.status === status).map(item =>
      "- " + item.text + (item.note.trim() ? "（实测简注：" + item.note.trim() + "）" : ""));
    if (lines.length) groups.push(title + "：\n" + lines.join("\n"));
  }
  return groups.join("\n\n");
}

interface PendingWrite {
  value: string;
  timer?: number;
  write?: Promise<void>;
}
const pendingWrites = new Map<number, PendingWrite>();
export const hasPendingChecklist = () => pendingWrites.size > 0;
const checklistKey = (recordId: number) => "checklist:" + recordId;

export async function flushChecklist(recordId: number): Promise<void> {
  const pending = pendingWrites.get(recordId);
  if (!pending) return;
  window.clearTimeout(pending.timer);
  if (!pending.write) {
    const value = pending.value;
    pending.write = setSetting(checklistKey(recordId), value).then(() => {
      if (pending.value === value) pendingWrites.delete(recordId);
      draftChanged();
    }).finally(() => { pending.write = undefined; });
  }
  await pending.write;
  // 若写入期间又发生编辑，等上一笔结束后再提交最新快照。
  if (pendingWrites.get(recordId) === pending) await flushChecklist(recordId);
}

function queueChecklist(recordId: number, items: ChecklistItem[]): void {
  const pending = pendingWrites.get(recordId) ?? { value: "" };
  pendingWrites.set(recordId, pending);
  draftChanged();
  pending.value = JSON.stringify(items);
  window.clearTimeout(pending.timer);
  pending.timer = window.setTimeout(() => {
    void flushChecklist(recordId).catch(() => showToast("保存现场排查清单失败，请重试", "error"));
  }, 300);
}

export async function readChecklist(recordId: number): Promise<ChecklistItem[]> {
  const key = checklistKey(recordId);
  const value = pendingWrites.get(recordId)?.value ?? (await getSettings(key))[key];
  const latest = pendingWrites.get(recordId)?.value ?? value;
  if (!latest) return [];
  const raw: unknown = JSON.parse(latest);
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is ChecklistItem =>
    item && typeof item.text === "string" && typeof item.note === "string" &&
    statuses.some(([status]) => status === item.status));
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, name: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = name;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text: string, name: string, action: () => void): HTMLButtonElement {
  const node = el("button", name, text);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

export function renderChecklist(
  recordId: number,
  steps: string[],
  actions: { followUp?: (prompt: string) => Promise<void>; insert?: (prompt: string) => void },
): HTMLElement {
  const items = steps.map<ChecklistItem>(text => ({ text, status: "pending", note: "" }));
  const section = el("section", "checklist");
  section.setAttribute("aria-label", "现场实测清单");
  const header = el("header", "checklist-head");
  const title = el("h3", "checklist-title", "现场实测清单");
  const progress = el("span", "checklist-progress");
  const meter = el("progress", "checklist-meter");
  meter.max = items.length;
  meter.setAttribute("aria-label", "实测完成进度");
  const message = el("p", "checklist-message", "正在读取实测记录…");
  message.setAttribute("role", "status");
  const rows = el("ol", "checklist-rows");
  const toolbar = el("div", "checklist-actions");
  let sending = false;
  let commitActiveNote: (() => void) | null = null;
  const follow = button("带入实测反馈", "btn btn-primary", () => { void sendSnapshot(); });
  const reset = button("重置", "btn btn-ghost", () => {
    commitActiveNote?.();
    for (const item of items) {
      item.status = "pending";
      item.note = "";
    }
    renderRows();
    changed();
  });
  toolbar.append(reset, follow);
  toolbar.hidden = true;
  const summary = el("div", "checklist-caption");
  summary.append(title, progress);
  header.append(summary, toolbar);
  section.append(header, meter, message, rows);

  async function sendSnapshot(): Promise<void> {
    commitActiveNote?.();
    const prompt = buildFollowUpPrompt(items);
    sending = true;
    updateProgress();
    try {
      await flushChecklist(recordId);
      if (!section.isConnected) return;
      if (actions.followUp) await actions.followUp(prompt);
      else actions.insert?.(prompt);
    } catch {
      if (section.isConnected) actions.insert?.(prompt);
      showToast("暂时无法发送实测反馈，请从输入框重试", "error");
    } finally {
      sending = false;
      updateProgress();
    }
  }

  function updateProgress(): void {
    const tested = items.filter(item => item.status !== "pending").length;
    const issues = items.filter(item => item.status === "abnormal").length;
    const hasNotes = items.some(item => item.note.trim());
    progress.textContent = "已测 " + tested + " / " + items.length + (issues ? " · " + issues + " 项异常" : "");
    meter.value = tested;
    follow.disabled = sending || (!tested && !hasNotes) || (!actions.followUp && !actions.insert);
    reset.disabled = sending || (!tested && !hasNotes);
  }

  function changed(): void {
    queueChecklist(recordId, items);
    updateProgress();
  }

  function renderRows(): void {
    rows.replaceChildren();
    for (const item of items) {
      const row = el("li", "checklist-row");
      const step = el("span", "checklist-step", item.text);
      const label = (status: ChecklistStatus) => statuses.find(entry => entry[0] === status)![1];
      const next = (): ChecklistStatus => statuses[(statuses.findIndex(([status]) => status === item.status) + 1) % statuses.length][0];
      const chip = button("", "checklist-chip", () => {
        item.status = next();
        syncStatus();
        changed();
      });
      function syncStatus(): void {
        row.dataset.status = item.status;
        chip.textContent = label(item.status);
        chip.setAttribute("aria-label", item.text + "：" + label(item.status) + "，点击改为" + label(next()));
        chip.title = "切换到" + label(next());
      }

      const note = el("input", "input checklist-note");
      note.type = "text";
      note.maxLength = 300;
      note.placeholder = "实测值或备注";
      note.setAttribute("aria-label", item.text + "的实测备注");
      note.hidden = true;
      const noteButton = button("", "checklist-note-btn", () => {
        commitActiveNote?.();
        note.value = item.note;
        noteButton.hidden = true;
        note.hidden = false;
        commitActiveNote = () => finishNote(true);
        note.focus();
      });
      function syncNote(): void {
        noteButton.textContent = item.note || "+ 记实测值";
        noteButton.title = item.note || "记实测值";
        noteButton.classList.toggle("has-note", !!item.note);
      }
      function finishNote(save: boolean, restoreFocus = false): void {
        if (note.hidden) return;
        note.hidden = true;
        noteButton.hidden = false;
        commitActiveNote = null;
        const text = note.value.trim();
        if (save && item.note !== text) {
          item.note = text;
          changed();
        }
        syncNote();
        if (restoreFocus) noteButton.focus();
      }
      note.addEventListener("blur", () => finishNote(true));
      note.addEventListener("keydown", event => {
        if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
        event.preventDefault();
        event.stopPropagation();
        finishNote(event.key === "Enter", true);
      });
      syncStatus();
      syncNote();
      row.append(chip, step, noteButton, note);
      rows.append(row);
    }
  }

  updateProgress();
  void readChecklist(recordId).then(saved => {
    const byText = new Map(saved.map(item => [item.text, item]));
    for (const item of items) {
      const existing = byText.get(item.text);
      if (existing) Object.assign(item, existing);
    }
    message.hidden = true;
    toolbar.hidden = false;
    renderRows();
    updateProgress();
  }).catch(() => { message.textContent = "读取实测记录失败，请重新打开工单后重试。"; });
  return section;
}
