import "./styles/analytics.css";
import { BarChart3, Download, ChevronRight, Sparkles } from './lucide';
import { analyticsReport, exportAnalyticsCsv, getCurrentPack, getPackStats, revealExportFile } from "./api";
import { icon } from "./icons";
import { formatShortDate, localIsoNow } from "./time";
import type { AnalyticsRange, AnalyticsReport } from "./types";
import { showToast } from "./ui";

interface AnalyticsOptions {
  onOpenSession: (id: number) => void;
  onOpenFaultCode: (code: string) => void;
  onOpenPpt: (range: AnalyticsRange) => void;
}

const ranges: Array<[AnalyticsRange, string]> = [
  ["7d", "近 7 天"], ["30d", "近 30 天"], ["month", "本月"], ["all", "全部"],
];
const feedback = [["up", "有用"], ["down", "没用"], ["pending", "待反馈"]] as const;
const number = new Intl.NumberFormat("zh-CN");
const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });

function el<K extends keyof HTMLElementTagNameMap>(tag: K, name: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = name;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, text?: string): SVGElementTagNameMap[K] {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text: string, classes: string, action: () => void): HTMLButtonElement {
  const b = el("button", classes, text);
  b.type = "button";
  b.addEventListener("click", action);
  return b;
}

function unavailable(text: string): HTMLElement {
  return el("p", "an-empty", text);
}

function card(title: string, body: HTMLElement): HTMLElement {
  const panel = el("section", "an-card");
  panel.append(el("h2", "an-card-title", title), body);
  return panel;
}

function acceptance(up: number, rated: number): string {
  return rated ? percent.format(up / rated) : "—";
}

function metricsStrip(overview: AnalyticsReport["overview"], packCases: number | null, packDemo: boolean): HTMLElement {
  const o = overview;
  const count = (n: number) => number.format(n);
  const metrics = el("section", "an-metrics");
  metrics.setAttribute("aria-label", "成果指标");
  const primary = el("dl", "an-metric-band");
  const secondary = el("dl", "an-metric-band an-metric-band-secondary");
  metrics.append(primary, secondary);
  const definitions = [
    ["排查记录", count(o.total_troubleshoots), "本地检索 " + count(o.retrieval_troubleshoots) + " · 演示 " + count(o.demo_record_count)],
    ["有用评价占比", acceptance(o.up_count, o.rated_count), "有用 " + count(o.up_count) + " / 已评价 " + count(o.rated_count)],
    ["待反馈记录", count(o.total_troubleshoots - o.rated_count), "已评价 " + count(o.rated_count) + " · 需改进 " + count(o.down_count)],
    ["含风险提示的待确认记录", count(o.pending_confirm_records), "需工程师核对的排查记录"],
    ["已导出案例", count(o.case_exported_count), "草稿 " + count(o.case_drafts_count) + " · 当前" + (packDemo ? "演示" : "") + "包内置 " + (packCases === null ? "—" : count(packCases))],
    ["已出报告的记录", count(o.report_exported_count), "现场 " + count(o.projects_count) + " · 会话 " + count(o.sessions_count)],
  ];
  for (const [index, [title, value, detail]] of definitions.entries()) {
    const cell = el("div", "an-metric-cell");
    const description = el("dd", "an-metric-description");
    description.append(el("span", "an-metric", value), el("span", "an-detail", detail));
    cell.append(el("dt", "an-metric-label", title), description);
    (index < 3 ? primary : secondary).append(cell);
  }
  return metrics;
}

let trendSequence = 0;

function dailyTrend(days: AnalyticsReport["daily_trend"], range: AnalyticsRange): HTMLElement {
  if (!days.length) return unavailable("所选范围内暂无排查记录");
  const region = el("div", "an-trend");
  const chart = svg("svg", {
    viewBox: "0 0 480 190", role: "img",
    "aria-label": "每日排查次数和反馈趋势，有用、没用、待反馈",
  });
  const left = 42, right = 467, top = 16, base = 154;
  const defs = svg("defs");
  const trendId = ++trendSequence;
  chart.append(defs);
  const tick = Math.max(1, Math.ceil(Math.max(...days.map(day => day.total)) / 3));
  const max = tick * 3;
  const height = base - top;
  for (let count = 0; count <= max; count += tick) {
    const y = base - (count / max) * height;
    chart.append(
      svg("line", { x1: left, x2: right, y1: y, y2: y, class: "an-gridline" }),
      svg("text", { x: left - 6, y: y + 4, "text-anchor": "end", class: "an-axis" }, number.format(count)),
    );
  }
  const step = (right - left) / days.length;
  const width = Math.min(step * 0.60, 30);
  const labelEvery = Math.max(1, Math.ceil(days.length / 6));
  days.forEach((day, index) => {
    const x = left + step * (index + 0.5);
    const pending = day.total - day.up_count - day.down_count;
    const group = svg("g");
    group.append(svg("title", {}, day.date + " · 排查 " + day.total + " · 有用 " + day.up_count + " · 没用 " + day.down_count + " · 待反馈 " + pending));
    if (day.total > 0) {
      // 仅圆化整个堆叠的外轮廓，保持各反馈区块紧贴且高度真实。
      const clipId = "an-stack-" + trendId + "-" + index;
      const stackHeight = day.total / max * height;
      const clip = svg("clipPath", { id: clipId });
      clip.append(svg("rect", { x: x - width / 2, y: base - stackHeight, width, height: stackHeight, rx: 3 }));
      defs.append(clip);
      group.setAttribute("clip-path", "url(#" + clipId + ")");
    }
    let y = base;
    for (const [kind, count] of [["up", day.up_count], ["down", day.down_count], ["pending", pending]] as const) {
      const h = (count / max) * height;
      if (h > 0) {
        y -= h;
        group.append(svg("rect", { x: x - width / 2, y, width, height: h, class: "an-chart-" + kind }));
      }
    }
    chart.append(group);
    if (index === 0 || index === days.length - 1 || (index % labelEvery === 0 && index < days.length - 2)) {
      const labelX = Math.min(right - 15, Math.max(left + 15, x));
      chart.append(svg("text", { x: labelX, y: base + 20, "text-anchor": "middle", class: "an-axis" }, day.date.slice(5)));
    }
  });
  const legend = el("div", "an-legend");
  for (const [kind, label] of feedback) {
    const item = el("span", "an-legend-item");
    item.append(el("span", "an-legend-key an-chart-" + kind), label);
    legend.append(item);
  }
  if (range === "all" && days.length === 30) legend.append(el("span", "", "最近 30 个活跃日"));
  region.append(legend, chart);
  return region;
}

function faultChart(codes: AnalyticsReport["top_fault_codes"], open: AnalyticsOptions["onOpenFaultCode"]): HTMLElement {
  if (!codes.length) return unavailable("所选范围内暂无故障代码记录");
  const list = el("div", "an-rows an-faults");
  list.setAttribute("aria-label", "故障代码、排查次数、采纳率");
  const maximum = Math.max(...codes.map(code => code.count));
  for (const code of codes) {
    const rate = acceptance(code.up_count, code.up_count + code.down_count);
    const row = button("", "an-fault-row", () => open(code.code));
    row.title = "在速查中打开 " + code.code + " · " + code.count + " 次 · 采纳率 " + rate;
    const bar = svg("svg", { viewBox: "0 0 100 8", preserveAspectRatio: "none", "aria-hidden": "true" });
    bar.append(
      svg("rect", { width: 100, height: 8, rx: 4, class: "an-track" }),
      svg("rect", { width: (code.count / maximum) * 100, height: 8, rx: 4, class: "an-code-bar" }),
    );
    row.append(el("span", "an-code", code.code), bar, el("span", "an-num", number.format(code.count)),
      el("span", "an-rate", rate), icon(ChevronRight, 14));
    list.append(row);
  }
  return list;
}

function distributions(report: AnalyticsReport): HTMLElement {
  const region = el("div", "an-distributions");
  for (const [title, dist] of [
    ["负载类型分布", report.load_type_dist], ["产品型号分布 Top 8", report.model_dist],
  ] as const) {
    region.append(el("h3", "", title));
    if (!dist.length) {
      region.append(unavailable("暂无记录"));
      continue;
    }
    const list = el("ul", "an-distribution-list");
    const total = dist.reduce((sum, row) => sum + row.count, 0);
    dist.forEach((item, index) => {
      const row = el("li", "an-distribution-row");
      const label = el("span", "", item.label);
      label.title = item.label;
      const bar = svg("svg", { viewBox: "0 0 100 8", preserveAspectRatio: "none", "aria-hidden": "true" });
      bar.append(
        svg("rect", { width: 100, height: 8, class: "an-track" }),
        svg("rect", { width: (item.count / total) * 100, height: 8, fill: "var(--c-load-" + (index % 5 + 1) + ")" }),
      );
      row.append(label, bar, el("span", "an-num", number.format(item.count)));
      list.append(row);
    });
    region.append(list);
  }
  return region;
}

function reviewList(items: AnalyticsReport["review_items"], open: AnalyticsOptions["onOpenSession"]): HTMLElement {
  if (!items.length) return unavailable("所选范围内暂无差评或待确认记录");
  const list = el("div", "an-review-list");
  for (const item of items) {
    const row = item.session_id === null
      ? el("div", "an-review-row")
      : button("", "an-review-row", () => { if (item.session_id !== null) open(item.session_id); });
    const label = (item.fault_code ? item.fault_code + " · " : "") + item.symptom;
    const title = el("span", "an-review-text", label);
    title.title = label;
    const flags = el("span", "an-review-meta", formatShortDate(item.created_at));
    if (item.rating === "down") flags.append(el("span", "an-flag is-down", "差评"));
    if (item.needs_confirmation) flags.append(el("span", "an-flag is-pending", "待确认"));
    if (item.is_demo) flags.append(el("span", "an-flag is-pending", "演示"));
    if (item.session_id === null) flags.append(el("span", "", "无关联会话"));
    const body = el("span", "an-review-info");
    body.append(title, flags);
    row.append(body);
    if (item.session_id !== null) row.append(icon(ChevronRight, 14));
    list.append(row);
  }
  return list;
}

export function createAnalyticsPage(options: AnalyticsOptions): { element: HTMLElement; refresh(): Promise<void> } {
  const root = el("div", "an-scroll");
  const page = el("section", "an-page");
  const head = el("header", "an-head");
  const badge = el("div", "an-badge");
  badge.append(icon(BarChart3, 18));
  badge.setAttribute("aria-hidden", "true");
  const toolbar = el("div", "an-toolbar");
  const filters = el("div", "an-filters");
  filters.setAttribute("role", "group");
  filters.setAttribute("aria-label", "统计时间范围");
  const filterButtons = new Map<AnalyticsRange, HTMLButtonElement>();
  let range: AnalyticsRange = "7d";
  let requestId = 0;
  let shown: { range: AnalyticsRange; now: string } | null = null;
  let exporting = false;
  for (const [key, label] of ranges) {
    const chip = button(label, "an-chip", () => {
      if (shown?.range === key) return;
      range = key;
      void refresh();
    });
    filterButtons.set(key, chip);
    filters.append(chip);
  }
  const download = button("导出 CSV", "btn", () => { void downloadReport(); });
  download.prepend(icon(Download, 16));
  download.disabled = true;
  const ppt = button("生成汇报 PPT", "btn btn-primary", () => options.onOpenPpt(range));
  ppt.prepend(icon(Sparkles, 15));
  const exports = el("div", "an-toolbar-actions");
  exports.append(download, ppt);
  toolbar.append(filters, exports);
  head.append(badge, el("h1", "", "成果复盘"), toolbar);
  const notice = el("p", "an-demo");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  const exported = el("div", "an-export");
  exported.hidden = true;
  const body = el("div", "an-body");
  page.append(head, notice, exported, body);
  root.append(page);

  async function refresh(): Promise<void> {
    const id = ++requestId;
    const query = { range, now: localIsoNow() };
    shown = null;
    download.disabled = true;
    notice.hidden = exported.hidden = true;
    for (const [key, chip] of filterButtons) chip.setAttribute("aria-pressed", String(key === range));
    const loading = unavailable("正在读取统计…");
    loading.setAttribute("role", "status");
    body.replaceChildren(loading);
    body.setAttribute("aria-busy", "true");
    const [report, pack] = await Promise.allSettled([
      analyticsReport(query.range, query.now),
      getCurrentPack().then(async pack => pack ? { demo: pack.demo, cases: (await getPackStats()).cases } : null),
    ]);
    if (id !== requestId) return;
    body.setAttribute("aria-busy", "false");
    if (report.status === "rejected") {
      const message = unavailable("读取统计失败");
      message.setAttribute("role", "status");
      body.replaceChildren(message, button("重试", "btn", () => { void refresh(); }));
      return;
    }
    const data = report.value;
    const currentPack = pack.status === "fulfilled" ? pack.value : null;
    const demo = data.overview.demo_record_count;
    notice.hidden = demo === 0;
    notice.textContent = demo ? "包含 " + number.format(demo) + " 条演示包记录" : "";
    const charts = el("div", "an-pair");
    charts.append(card("每日排查趋势与反馈", dailyTrend(data.daily_trend, query.range)),
      card("待复盘问题", reviewList(data.review_items, options.onOpenSession)));
    const review = el("div", "an-pair");
    review.append(card("负载与型号", distributions(data)), card("常见故障码 · 前 10 项", faultChart(data.top_fault_codes, options.onOpenFaultCode)));
    body.replaceChildren(metricsStrip(data.overview, currentPack?.cases ?? null, currentPack?.demo ?? false), charts, review);
    shown = query;
    download.disabled = exporting;
  }

  async function downloadReport(): Promise<void> {
    const query = shown;
    if (!query || exporting) return;
    exporting = true;
    download.disabled = true;
    try {
      const path = await exportAnalyticsCsv(query.range, query.now, localIsoNow());
      exported.replaceChildren(el("span", "", path), button("打开所在位置", "btn", () => {
        void revealExportFile(path).catch(err => showToast(String(err), "error"));
      }));
      exported.hidden = shown !== query;
      showToast("统计报表已导出", "success");
    } catch (err) {
      showToast("导出统计报表失败：" + err, "error");
    } finally {
      exporting = false;
      download.disabled = shown === null;
    }
  }

  return { element: root, refresh };
}
