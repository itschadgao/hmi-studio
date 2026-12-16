import { lineLabel } from "./packSource";
import type { DocumentInfo, PackInfoDto, PackLine } from "./types";
import "./styles/fault-product-filter.css";

const lines = ["vfd", "servo", "plc"] as const;

export function seriesForProduct(pack: PackInfoDto | null, docs: readonly DocumentInfo[], line: PackLine | null): string[] {
  const values = new Set(line ? [] : pack?.product_series ?? []);
  for (const member of pack?.members ?? []) {
    if (line === null || member.line === line) member.product_series.forEach(series => values.add(series));
  }
  for (const doc of docs) {
    if (doc.product_series && (line === null || doc.pack_source?.line === line)) values.add(doc.product_series);
  }
  return [...values];
}

export function createProductFilter(label: string, onChange: () => void) {
  let fixed: PackLine | null = null;
  let selected: PackLine | null = null;
  let options: PackLine[] = [];
  const buttons = new Map<PackLine | null, HTMLButtonElement>();
  const element = document.createElement("div");
  element.className = "fault-product-filter";
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", label);
  element.hidden = true;
  const caption = document.createElement("span");
  caption.textContent = "产品类型";
  caption.setAttribute("aria-hidden", "true");
  const choices = document.createElement("div");
  choices.className = "fault-product-options";
  element.append(caption, choices);

  const line = () => fixed ?? selected;

  function select(value: PackLine | null): boolean {
    const available = value === null || options.includes(value);
    selected = available ? value : null;
    for (const [key, button] of buttons) button.setAttribute("aria-pressed", String(key === line()));
    return available;
  }

  function setScope(pack: PackInfoDto | null, docs: readonly DocumentInfo[]): void {
    fixed = pack?.filter && pack.filter !== "all" ? pack.filter : null;
    const present = new Set<PackLine>();
    for (const member of pack?.members ?? []) present.add(member.line);
    for (const doc of docs) if (doc.pack_source) present.add(doc.pack_source.line);
    options = lines.filter(candidate => fixed ? candidate === fixed : present.has(candidate));
    choices.replaceChildren();
    buttons.clear();
    element.hidden = options.length === 0;
    for (const key of fixed ? options : [null, ...options]) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = key ? lineLabel(key) : "全部产品";
      button.addEventListener("click", () => {
        if (line() === key) return;
        select(key);
        onChange();
      });
      buttons.set(key, button);
      choices.append(button);
    }
    select(selected);
  }

  return { element, line, select, setScope };
}

export function emptyFaultCodes(line: PackLine | null, searched: boolean): string {
  const scope = line ? lineLabel(line) : "当前范围";
  return scope + (searched ? "没有匹配的结构化故障代码。" : "暂无结构化故障代码。");
}
