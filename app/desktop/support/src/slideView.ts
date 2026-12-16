// 单页幻灯片的界面预览。版式与字号分级和 Rust 端的 openxml.rs 保持一致。
import { studioEl } from "./studioKit";
import type { PptSlideDto, PptTheme } from "./types";

const separator = /[|｜]/;
export const cells = (line: string) => line.split(separator).map(cell => cell.trim());
function pair(line: string): [string, string] {
  const at = line.search(separator);
  return at < 0 ? [line.trim(), ""] : [line.slice(0, at).trim(), line.slice(at + 1).trim()];
}

export function compareColumns(lines: string[]): [string[], string[]] {
  const at = lines.findIndex(line => line.trim() === "---");
  if (at >= 0) return [lines.slice(0, at), lines.slice(at + 1)];
  const middle = Math.ceil(lines.length / 2);
  return [lines.slice(0, middle), lines.slice(middle)];
}

export function chartItems(lines: string[]): Array<[string, number]> {
  return lines.map((line): [string, number] => {
    const [label, value] = pair(line);
    return [label, value === "" ? NaN : Number(value)];
  }).filter(([, value]) => Number.isFinite(value) && value >= 0).slice(0, 12);
}

const units = (text: string) => [...text].reduce((sum, char) => sum + (char.charCodeAt(0) < 128 ? .56 : 1), 0);
function fitLevel(lines: string[], width: number, height: number, size: number): number {
  const level = [1, .85, .72, .6].findIndex(scale => {
    const font = size * scale;
    return lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(units(line) * font / width)) * font * 1.3 + 8, 0) <= height;
  });
  return level < 0 ? 3 : level;
}

function fitOf({ layout, bullets }: PptSlideDto): number {
  if (layout === "table") return Number(bullets.length > 9) + Number(bullets.length > 12);
  if (layout === "steps") return Number(bullets.length > 5) + Number(bullets.length > 7);
  if (layout === "compare") return Math.max(...compareColumns(bullets).map(column => fitLevel(column, 356, 272, 19)));
  return layout === "bullets" ? fitLevel(bullets, 830, 300, 21) : 0;
}

function points(items: string[]): HTMLElement {
  const list = studioEl("ul", "studio-slide-points");
  for (const item of items) list.append(studioEl("li", "", item));
  return list;
}

function slideBody(data: PptSlideDto): HTMLElement {
  const { layout, bullets } = data;
  if (layout === "compare") {
    const columns = studioEl("div", "studio-slide-columns");
    for (const column of compareColumns(bullets)) {
      const part = studioEl("div");
      const heading = column[0]?.startsWith("# ");
      if (heading) part.append(studioEl("h3", "", column[0].slice(2).trim()));
      part.append(points(heading ? column.slice(1) : column));
      columns.append(part);
    }
    return columns;
  }
  if (layout === "table") {
    const table = studioEl("table", "studio-slide-table");
    bullets.forEach((line, index) => {
      const row = table.insertRow();
      for (const cell of cells(line)) row.append(studioEl(index ? "td" : "th", "", cell));
    });
    return table;
  }
  if (layout === "chart") {
    const chart = studioEl("dl", "studio-slide-chart");
    const items = chartItems(bullets);
    const peak = Math.max(0, ...items.map(([, value]) => value));
    for (const [label, value] of items) {
      const bar = studioEl("i");
      bar.style.width = Math.max(.3, peak ? 86 * value / peak : 0) + "%";
      const entry = studioEl("dd");
      entry.append(bar, studioEl("b", "", String(value)));
      chart.append(studioEl("dt", "", label), entry);
    }
    return chart;
  }
  if (layout === "steps") {
    const steps = studioEl("ol", "studio-slide-steps");
    for (const line of bullets) {
      const [name, detail] = pair(line);
      const item = studioEl("li");
      item.append(studioEl("strong", "", name));
      if (detail) item.append(studioEl("span", "", detail));
      steps.append(item);
    }
    return steps;
  }
  if (layout === "metrics") {
    const metrics = studioEl("ul", "studio-slide-metrics");
    for (const line of bullets) {
      const [label, value] = pair(line);
      const item = studioEl("li");
      if (value) item.append(studioEl("strong", "", value), studioEl("span", "", label));
      else item.append(studioEl("b", "", label));
      metrics.append(item);
    }
    return metrics;
  }
  return points(bullets);
}

export function renderSlide(data: PptSlideDto, deckTitle: string, theme: PptTheme, index: number, total: number, demo: boolean): HTMLElement {
  const frame = studioEl("div", "studio-slide-frame");
  const paper = studioEl("article", "studio-slide");
  paper.dataset.theme = theme;
  paper.dataset.layout = data.layout;
  const top = studioEl("header", "studio-slide-top");
  top.append(studioEl("span", "", data.layout === "cover" ? "技术支持平台" : deckTitle));
  if (demo) top.append(studioEl("strong", "studio-slide-demo", "演示数据"));

  const heading = studioEl("div", "studio-slide-heading");
  heading.append(studioEl("h2", "", data.title || "未命名幻灯片"));
  if (data.subtitle) heading.append(studioEl("p", "", data.subtitle));
  const body = studioEl("div", "studio-slide-body");
  body.dataset.fit = String(fitOf(data));
  if (data.bullets.length) body.append(slideBody(data));
  const foot = studioEl("footer", "studio-slide-footer");
  foot.append(studioEl("span", "studio-slide-meta", data.meta), studioEl("span", "", (index + 1) + " / " + total));
  paper.append(top, heading, body, foot);
  frame.append(paper);
  return frame;
}
