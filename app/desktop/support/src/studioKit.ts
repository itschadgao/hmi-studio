// 文档与 PPT 编辑器共用的界面元素。
import { revealExportFile } from "./api";
import { icon } from "./icons";
import { FolderOpen } from "./lucide";
import { replaceSelectOptions } from "./nativeSelect";
import type { PackInfoDto, SessionSummary } from "./types";
import { showToast } from "./ui";

export interface StudioOptions {
  getPack: () => PackInfoDto | null;
  confirmReplace: (message: string) => Promise<boolean>;
}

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
  let active = false;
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
    /** 两份草稿共用页头，只显示当前文档的导出结果。 */
    select(on: boolean): void {
      active = on;
      element.hidden = !active || !path;
    },
    /** 换成另一份文档后，上一份的导出结果不再显示。 */
    clear(): void {
      path = "";
      element.hidden = true;
    },
    show(saved: string): void {
      path = saved;
      text.textContent = saved.split(/[\\/]/).pop() ?? saved;
      text.title = saved;
      element.hidden = !active;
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

export function sourceLine(parts: Array<string | null | undefined>): string {
  return parts.map(part => part?.trim()).filter(Boolean).join(" · ");
}
