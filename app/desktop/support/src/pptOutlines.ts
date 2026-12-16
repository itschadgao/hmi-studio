// 演示文稿大纲。数据只取自本机工单、复盘统计和资源包，缺少的结论留给工程师填写。
import { analyticsReport, getSettings, listFaultCodes, listPackCases, listProjects, listSessions, loadCaseDraft } from "./api";
import { confirmedSymptom } from "./intakeRecord";
import { packSummary, sourceLabel } from "./packSource";
import { formatPageLabel } from "./pageLabel";
import { readStudioTicket, type StudioTicket } from "./reportStudio";
import { sourceLine } from "./studioKit";
import { parseFaultDescription } from "./textFormat";
import { localIsoNow } from "./time";
import type { AnalyticsRange, AnalyticsReport, CaseDraft, FaultCodeHit, PackInfoDto, PptScenario, PptSlideDto, PptSlideLayout, SessionSummary } from "./types";

export const SCENARIOS: ReadonlyArray<{ key: PptScenario; name: string; title: string; summary: string; source: "range" | "site" | "ticket" | "pack" }> = [
  { key: "monthly", name: "工作汇报", title: "技术支持工作汇报", source: "range", summary: "按时间统计工单、趋势、高频故障和待办" },
  { key: "site", name: "现场服务总结", title: "现场服务总结", source: "site", summary: "汇总一个现场的设备、工单和处理情况" },
  { key: "8d", name: "故障复盘 8D", title: "故障复盘 8D", source: "ticket", summary: "从一张工单展开 D1 至 D8，供评审汇报" },
  { key: "case", name: "典型故障分享", title: "典型故障分享", source: "ticket", summary: "背景、现象、排查过程、原因和经验" },
  { key: "training", name: "客户培训课件", title: "客户现场培训", source: "pack", summary: "按资源包整理故障代码、处理方法和案例" },
];
export const RANGES: Record<AnalyticsRange, string> = { "7d": "近 7 天", "30d": "近 30 天", month: "本月", all: "全部" };
const TODO = "待填写";

export interface OutlineSource { range: AnalyticsRange; siteId: number | null; sessionId: number | null; pack: PackInfoDto | null }
export interface LocalDeck { slides: PptSlideDto[]; demo: boolean; warnings: string[] }

export function slide(layout: PptSlideLayout, title: string, bullets: string[] = [], subtitle = "", meta = ""): PptSlideDto {
  return { layout, title, subtitle, meta, bullets };
}

function clip(text: string | null | undefined, length: number): string {
  const line = (text ?? "").replace(/\s+/g, " ").trim();
  return line.length > length ? line.slice(0, length - 1) + "…" : line;
}
/** 竖线用来分列，内容里的竖线换成斜线。 */
const row = (...cells: Array<string | number | null | undefined>) =>
  cells.map(cell => clip(String(cell ?? ""), 60).replace(/[|｜]/g, "/")).join(" | ");
const lines = (text: string | null | undefined, limit = 6) =>
  (text ?? "").split(/\r?\n/).map(line => clip(line, 90)).filter(Boolean).slice(0, limit);

function startOf(range: AnalyticsRange, now: string): string {
  if (range === "all") return "";
  if (range === "month") return now.slice(0, 7) + "-01";
  const day = new Date(now.slice(0, 10) + "T00:00:00Z");
  day.setUTCDate(day.getUTCDate() - (range === "7d" ? 6 : 29));
  return day.toISOString().slice(0, 10);
}

/** 天数多时合并成不超过 8 段，每段标注起止日期。 */
export function trendRows(days: AnalyticsReport["daily_trend"]): string[] {
  const size = Math.ceil(days.length / 8);
  const rows: string[] = [];
  for (let i = 0; i < days.length; i += size) {
    const part = days.slice(i, i + size);
    const first = part[0].date.slice(5), last = part.at(-1)!.date.slice(5);
    rows.push(row(first === last ? first : first + " 至 " + last, part.reduce((sum, day) => sum + day.total, 0)));
  }
  return rows;
}

const solvedMarks = () => getSettings("ticket_solved:").catch((): Record<string, string | null> => ({}));
const ticketTable = (tickets: SessionSummary[], solved: Record<string, string | null>) => ["工单 | 内容 | 受理日期 | 解决日期",
  ...tickets.slice(0, 9).map(item => row("#" + item.id, clip(item.title, 34), item.created_at.slice(0, 10), solved["ticket_solved:" + item.id]?.slice(0, 10) || "未关闭"))];

/** 去掉没有数据的页，保留封面和需要手填的页。 */
const filled = (...slides: Array<PptSlideDto | false | null>) => slides.filter((item): item is PptSlideDto => !!item);

const agenda = (slides: PptSlideDto[]) => [slides[0], slide("steps", "内容安排", slides.slice(1, 9).map(item => item.title)), ...slides.slice(1)];

async function monthly({ range }: OutlineSource): Promise<LocalDeck> {
  const now = localIsoNow();
  const [data, sessions, solved] = await Promise.all([
    analyticsReport(range, now), listSessions(null, 500).catch((): SessionSummary[] => []), solvedMarks(),
  ]);
  const { overview } = data;
  const start = startOf(range, now);
  const tickets = sessions.filter(item => item.kind === "troubleshoot" && item.created_at >= start);
  const period = RANGES[range] + " · 截至 " + now.slice(0, 10);
  const share = (items: Array<{ label: string; count: number }>) => items.slice(0, 5).map(item => clip(item.label, 24) + " · " + item.count + " 次");
  return {
    demo: overview.demo_record_count > 0,
    warnings: overview.total_troubleshoots ? [] : ["所选时间内没有排查记录，统计页已省略。"],
    slides: filled(
      slide("cover", "技术支持工作汇报", [], period, "数据来自本机工单与复盘统计"),
      slide("metrics", "总体情况", [
        row("排查记录", overview.total_troubleshoots), row("受理工单", tickets.length), row("已评价", overview.rated_count),
        row("待确认", overview.pending_confirm_records), row("已出报告", overview.report_exported_count), row("已沉淀案例", overview.case_exported_count),
      ], period),
      overview.total_troubleshoots > 0 && data.daily_trend.length > 1 && slide("chart", "排查趋势", trendRows(data.daily_trend), "按时间段统计的排查次数"),
      data.top_fault_codes.length > 0 && slide("chart", "高频故障代码", data.top_fault_codes.slice(0, 8).map(item => row(item.code, item.count)), "出现次数"),
      data.model_dist.length + data.load_type_dist.length > 0 && slide("compare", "型号与负载分布",
        ["# 产品型号", ...share(data.model_dist), "---", "# 负载类型", ...share(data.load_type_dist)]),
      tickets.length > 0 && slide("table", "工单清单", ticketTable(tickets, solved), tickets.length > 9 ? "最近 9 张，共 " + tickets.length + " 张" : ""),
      data.review_items.length > 0 && slide("table", "需要跟进的问题", ["日期 | 故障代码 | 现象 | 原因",
        ...data.review_items.slice(0, 8).map(item => row(item.created_at.slice(0, 10), item.fault_code || "—", clip(confirmedSymptom(item.symptom), 34), item.needs_confirmation ? "待确认" : "反馈为无效"))]),
      slide("steps", "下一步安排", [row("重点事项", TODO), row("需要的支持", TODO), row("计划完成", TODO)]),
    ),
  };
}

const draftOf = (ticket: StudioTicket): Promise<CaseDraft | null> =>
  ticket.record ? loadCaseDraft(ticket.record.id).catch(() => null) : Promise.resolve(null);
const testRows = (ticket: StudioTicket) => ticket.checklist.filter(item => item.status !== "pending")
  .map(item => ({ text: item.text, result: item.status === "normal" ? "正常" : "异常", note: item.note }));

async function site({ siteId, pack }: OutlineSource): Promise<LocalDeck> {
  if (siteId === null) throw new Error("请先选择一个现场。没有现场时，可在「现场档案」新建。");
  const [projects, sessions, solved] = await Promise.all([listProjects(), listSessions(siteId, 200), solvedMarks()]);
  const project = projects.find(item => item.id === siteId);
  if (!project) throw new Error("这个现场已不存在，请重新选择。");
  const tickets = sessions.filter(item => item.kind === "troubleshoot");
  const details = (await Promise.all(tickets.slice(0, 3).map(async item => {
    const data = await readStudioTicket(item.id, null, pack).catch(() => null);
    return data && { item, data, draft: await draftOf(data) };
  }))).filter(item => item !== null);
  const dates = tickets.map(item => item.created_at.slice(0, 10)).sort();
  return {
    demo: details.some(item => item.data.demo),
    warnings: tickets.length ? [] : ["这个现场还没有工单，可手工补充服务内容。"],
    slides: filled(
      slide("cover", project.name, [], "现场服务总结", project.site && project.site !== project.name ? project.site : ""),
      slide("table", "现场概况", ["项目 | 内容", row("客户 / 现场", project.site || project.name), row("默认型号", project.model || TODO),
        row("负载类型", project.load_type || TODO), row("服务时间", dates.length ? dates[0] + " 至 " + dates.at(-1) : TODO), row("工单数量", tickets.length)]),
      tickets.length > 0 && slide("table", "工单清单", ticketTable(tickets, solved), tickets.length > 9 ? "最近 9 张，共 " + tickets.length + " 张" : ""),
      ...details.map(({ item, data, draft }) => slide("compare", "#" + item.id + " " + clip(item.title, 30), [
        "# 现象与实测", ...lines(confirmedSymptom(data.record?.symptom ?? ""), 4), ...testRows(data).slice(0, 3).map(test => test.result + " · " + clip(test.text, 40)),
        "---", "# 原因与处理", ...(lines(draft?.root_cause, 3).length ? lines(draft?.root_cause, 3) : ["原因" + TODO]),
        ...(lines(draft?.resolution, 3).length ? lines(draft?.resolution, 3) : ["处理措施" + TODO])])),
      slide("steps", "遗留问题与建议", [row("遗留问题", TODO), row("保养建议", TODO), row("下次服务", TODO)]),
    ),
  };
}

const basisSlide = (data: StudioTicket | null) => !!data?.basis.length && slide("bullets", "资料依据", data.basis.slice(0, 8), "", data.packLine);
const testSlide = (title: string, data: StudioTicket | null) => {
  const tests = data ? testRows(data) : [];
  return tests.length > 0 && slide("table", title, ["检查步骤 | 结果 | 实测值或说明", ...tests.slice(0, 9).map(test => row(test.text, test.result, test.note || "—"))]);
};
const or = (items: string[], fallback: string) => items.length ? items : [fallback];

async function readTicket({ sessionId, pack }: OutlineSource) {
  const data = sessionId === null ? null : await readStudioTicket(sessionId, null, pack);
  const draft = data && await draftOf(data);
  const symptom = [data?.record?.fault_code ? "故障代码：" + data.record.fault_code : "", ...lines(confirmedSymptom(data?.record?.symptom ?? ""))].filter(Boolean);
  const warnings = [...(data?.warnings ?? [])];
  if (!data) warnings.push("没有选择工单，已生成空白框架。");
  else if (!draft?.root_cause) warnings.push("工单还没有写明原因和处理过程，相关页面标为待填写。");
  return { data, draft, symptom, warnings };
}

async function eightD(source: OutlineSource): Promise<LocalDeck> {
  const { data, draft, symptom, warnings } = await readTicket(source);
  return {
    demo: data?.demo ?? false, warnings,
    slides: filled(
      slide("cover", "故障复盘 8D", [], data?.detail.session.title ?? "", data?.packLine),
      slide("table", "D1 改善小组", ["姓名 | 部门 | 职责", row(TODO, "", "组长"), row(TODO, "", "技术分析"), row(TODO, "", "现场实施")]),
      slide("bullets", "D2 问题描述", or(symptom, "现象" + TODO)),
      slide("table", "D3 临时措施", ["措施 | 负责人 | 完成日期", row(TODO, "", ""), row(TODO, "", "")]),
      testSlide("D4 现场实测", data),
      slide("bullets", "D4 根本原因", or(lines(draft?.root_cause), "根本原因" + TODO)),
      slide("bullets", "D5 永久纠正措施", or(lines(draft?.resolution), "纠正措施" + TODO)),
      slide("table", "D6 实施与验证", ["措施 | 负责人 | 完成日期 | 验证结果", row(TODO, "", "", ""), row(TODO, "", "", "")]),
      slide("steps", "D7 预防再发", [row("标准与图纸", TODO), row("点检与保养", TODO), row("培训与推广", TODO)]),
      slide("bullets", "D8 总结与确认", ["关闭条件" + TODO, "客户确认" + TODO]),
      basisSlide(data),
    ),
  };
}

async function caseShare(source: OutlineSource): Promise<LocalDeck> {
  const { data, draft, symptom, warnings } = await readTicket(source);
  const record = data?.record;
  const steps = data?.checklist.slice(0, 7).map(item =>
    row(clip(item.text, 18), { pending: "未测", normal: "正常", abnormal: "异常" }[item.status] + (item.note ? "，" + item.note : ""))) ?? [];
  return {
    demo: data?.demo ?? false, warnings,
    slides: filled(
      slide("cover", "典型故障分享", [], data?.detail.session.title ?? "", data?.packLine),
      slide("table", "设备背景", ["项目 | 内容", row("设备型号", record && record.mode !== "ai" && record.model || TODO), row("故障代码", record?.fault_code || TODO),
        row("负载类型", record?.load_type || TODO), row("受理日期", data?.detail.session.created_at?.slice(0, 10) || TODO)]),
      slide("bullets", "故障现象", or(symptom, "现象" + TODO)),
      slide("steps", "排查过程", or(steps, row("排查步骤", TODO))),
      slide("compare", "原因与处理", ["# 原因", ...or(lines(draft?.root_cause), TODO), "---", "# 处理措施", ...or(lines(draft?.resolution), TODO)]),
      basisSlide(data),
      slide("steps", "经验与预防", [row("判断要点", TODO), row("容易误判", TODO), row("日常预防", TODO)]),
    ),
  };
}

const faultSource = (hit: FaultCodeHit) =>
  sourceLine([sourceLabel(hit.pack_source), hit.document_title, hit.section, formatPageLabel(hit.page, hit.page, hit.print_page, hit.print_page)]);

async function training({ pack }: OutlineSource): Promise<LocalDeck> {
  if (!pack) throw new Error("培训课件需要手册资料，请先在「设置 → 资源包」加载。");
  const [cases, stats] = await Promise.all([
    listPackCases(null, null, null, 12),
    analyticsReport("all", localIsoNow()).catch(() => null),
  ]);
  const top = stats?.top_fault_codes.slice(0, 8) ?? [];
  const faults = await Promise.all(top.map(async item => {
    const hits = await listFaultCodes(null, item.code, 50).catch((): FaultCodeHit[] => []);
    const exact = hits.filter(hit => hit.code.trim().toUpperCase() === item.code.trim().toUpperCase() && hit.document_title);
    // 同一代码在多本手册里含义可能不同：按本机记录最多的系列选一处并注明系列，选不出就只提示核对。
    const series = stats?.model_dist.find(model => exact.some(hit => hit.product_series === model.label))?.label;
    const hit = exact.length === 1 ? exact[0] : exact.find(candidate => candidate.product_series === series);
    return { ...item, hit, many: exact.length > 1 };
  }));
  const lessons = faults.flatMap(({ code, hit }) => {
    if (!hit) return [];
    const parsed = parseFaultDescription(hit.description ?? "");
    if (!parsed) return [];
    const take = (items: string[]) => or(items.slice(0, 5).map(item => clip(item, 60)), "见手册原文");
    return [slide("compare", code + (hit.name ? " " + clip(hit.name, 24) : ""),
      ["# 可能原因", ...take(parsed.causes), "---", "# 处理方法", ...take(parsed.solutions)], hit.product_series ?? "", faultSource(hit))];
  }).slice(0, 4);
  const reviewed = cases.filter(item => item.reviewed_at?.trim());
  const slides = filled(
    slide("cover", "客户现场培训", [], pack.title, pack.pack_id === "multi-pack" ? packSummary(pack) : "资源包 v" + pack.pack_version),
    pack.product_series.length > 0 && slide("bullets", "适用产品", pack.product_series.slice(0, 10)),
    slide("steps", "安全要求", [row("阅读手册", "以设备手册的安全章节和现场规程为准"), row("断电验电", "按手册规定的等待时间放电，确认无电压后再接触端子"), row("专人监护", "上电测试由具备资质的人员执行")]),
    faults.length > 0 && slide("table", "常见故障代码", ["代码 | 名称 | 适用系列 | 次数", ...faults.map(({ code, count, hit, many }) =>
      row(code, hit?.name || "—", hit?.product_series || (many ? "多个系列，按型号核对" : "资料未收录"), count))], "次数来自本机排查记录"),
    ...lessons,
    reviewed.length > 0 && slide("table", "参考案例", ["案例 | 系列 | 故障代码", ...reviewed.slice(0, 8).map(item => row(clip(item.title, 40), item.product_series, item.fault_code || "—"))]),
    slide("steps", "练习与考核", [row("操作练习", TODO), row("故障查询", TODO), row("考核方式", TODO)]),
    slide("section", "答疑与交流", [], "联系方式" + TODO),
  );
  return {
    demo: pack.demo || !!stats?.overview.demo_record_count,
    warnings: faults.length ? [] : ["本机还没有故障记录，课件未列出常见故障代码。"],
    slides: agenda(slides),
  };
}

export function localOutline(scenario: PptScenario, source: OutlineSource): Promise<LocalDeck> {
  return { monthly, site, "8d": eightD, case: caseShare, training }[scenario](source);
}
