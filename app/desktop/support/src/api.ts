// Tauri IPC 接口封装

import { invoke } from "./host";
import type {
  AnalyticsRange, AnalyticsReport, PptExportFormat,
  PptExportRequest, ReportExportFormat, ServiceReportExport,
} from "./types";
import {
  CaseDraft,
  CaseDraftSummary,
  ContextChunk,
  PackInfoDto,
  PackLine,
  PackFilter,
  PackSlot,
  RecentPack,
  PackSource,
  PackStats,
  Rating,
  Record,
  RecordSummary,
  RestoreResult,
  RetrieveResponse,
  TroubleshootRequest,
  UsageStats,
} from "./types";

export const packSlots = () => invoke<PackSlot[]>("pack_slots");
export const installPack = (line: PackLine, path: string) => invoke<PackInfoDto | null>("install_pack", { line, path });
export const restoreRecentPack = (line: PackLine, entry: RecentPack) => invoke<PackInfoDto | null>("restore_recent_pack", {
  line, path: entry.path, packId: entry.pack_id, packVersion: entry.pack_version,
});
export const removePack = (line: PackLine) => invoke<PackInfoDto | null>("remove_pack", { line });
export const selectPackLine = (line: PackFilter) => invoke<PackInfoDto | null>("select_pack_line", { line });

export async function retrieveKnowledge(
  req: TroubleshootRequest,
  createdAt: string
): Promise<RetrieveResponse> {
  return await invoke<RetrieveResponse>("retrieve", { req, createdAt });
}

export async function chunkContext(
  chunkId: number,
  before: number,
  after: number,
  packSource?: PackSource
): Promise<ContextChunk[] | null> {
  return await invoke<ContextChunk[] | null>("chunk_context", { chunkId, before, after, packSource });
}

export function exportReport(recordId: number | null, report: ServiceReportExport, format: ReportExportFormat, exportedAt: string): Promise<string> {
  return invoke("export_report", { recordId, report, format, exportedAt });
}

export function exportPpt(deck: PptExportRequest, format: PptExportFormat, exportedAt: string): Promise<string> {
  return invoke("export_ppt", { deck, format, exportedAt });
}

export function revealExportFile(path: string): Promise<void> {
  return invoke("reveal_export_file", { path });
}

export function analyticsReport(range: AnalyticsRange, now: string): Promise<AnalyticsReport> {
  return invoke("analytics_report", { range, now });
}

export function exportAnalyticsCsv(range: AnalyticsRange, now: string, exportedAt: string): Promise<string> {
  return invoke("export_analytics_csv", { range, now, exportedAt });
}

export async function getCurrentPack(): Promise<PackInfoDto | null> {
  return await invoke<PackInfoDto | null>("current_pack");
}

export async function listRecords(limit: number = 30): Promise<RecordSummary[]> {
  return await invoke<RecordSummary[]>("list_records", { limit });
}

export async function getRecord(id: number): Promise<Record | null> {
  return await invoke<Record | null>("get_record", { id });
}

export async function setRating(id: number, rating: Rating | null): Promise<void> {
  return await invoke<void>("set_rating", { id, rating });
}

export async function getUserDbStatus(): Promise<string | null> {
  return await invoke<string | null>("userdb_status");
}

export async function restoreLastPack(): Promise<RestoreResult> {
  return await invoke<RestoreResult>("restore_last_pack");
}

export async function getPackStats(): Promise<PackStats> {
  return await invoke<PackStats>("pack_stats");
}

export async function getUsageStats(prefix: string): Promise<UsageStats | null> {
  return await invoke<UsageStats | null>("usage_stats", { prefix });
}

export async function loadCaseDraft(recordId: number): Promise<CaseDraft | null> {
  return await invoke<CaseDraft | null>("load_case_draft", { recordId });
}

export async function saveCaseDraft(recordId: number, draft: CaseDraft): Promise<void> {
  return await invoke<void>("save_case_draft", { recordId, draft });
}

export async function exportCase(
  recordId: number,
  draft: CaseDraft,
  exportedAt: string
): Promise<string> {
  return await invoke<string>("export_case", { recordId, draft, exportedAt });
}

/** 标记工单已解决（传解决时间）或重新打开（传 null） */
export async function setTicketSolved(sessionId: number, solvedAt: string | null): Promise<void> {
  await invoke<void>("set_ticket_solved", { sessionId, solvedAt });
}

/** 本机案例库：已写全的案例，以及已解决但还没整理的工单 */
export async function listLocalCases(): Promise<import("./types").LocalCases> {
  return await invoke<import("./types").LocalCases>("list_local_cases");
}

export async function listCaseDrafts(): Promise<CaseDraftSummary[]> {
  return await invoke<CaseDraftSummary[]>("list_case_drafts");
}

// ---- T32 资源包浏览与资料查找（追加） ----

import { ChunkHit, DocumentInfo, FaultCodeHit, OutlineEntry, ParamHit } from "./types";

export async function listDocuments(): Promise<DocumentInfo[]> {
  return await invoke<DocumentInfo[]>("list_documents");
}

export async function documentOutline(documentId: number, packSource?: PackSource): Promise<OutlineEntry[] | null> {
  return await invoke<OutlineEntry[] | null>("document_outline", { documentId, packSource });
}

export async function documentChunks(
  documentId: number,
  fromOrdinal: number,
  limit: number,
  packSource?: PackSource
): Promise<ContextChunk[] | null> {
  return await invoke<ContextChunk[] | null>("document_chunks", { documentId, fromOrdinal, limit, packSource });
}

export async function listFaultCodes(
  productSeries: string | null,
  query: string | null,
  limit: number,
  line?: PackLine | null
): Promise<FaultCodeHit[]> {
  return await invoke<FaultCodeHit[]>("list_fault_codes", { productSeries, query, limit, ...(line ? { line } : {}) });
}

export async function searchMaterials(
  query: string,
  docType: string | null,
  productSeries: string | null,
  limit: number,
  line?: PackLine | null
): Promise<ChunkHit[]> {
  return await invoke<ChunkHit[]>("search_materials", { query, docType, productSeries, limit, ...(line ? { line } : {}) });
}

// ---- T57 功能参数查询（F49 参数号标签跳转用） ----

/** 按功能码查参数（v3 包）；v1 / v2 包返回空数组 */
export async function lookupParameter(
  code: string,
  productSeries: string | null
): Promise<ParamHit[]> {
  return await invoke<ParamHit[]>("lookup_parameter", { code, productSeries });
}

// ---- T37 删除排查记录（追加） ----

/** 删除一条排查记录（连同它的案例草稿）；记录不存在时返回 false */
export async function deleteRecord(id: number): Promise<boolean> {
  return await invoke<boolean>("delete_record", { id });
}

// ---- T40 项目、会话与会话轮（追加） ----

import {
  Project,
  SessionDetail,
  SessionKind,
  SessionLookupResponse,
  SessionSummary,
  SessionTroubleshootResponse,
  SessionTurn,
} from "./types";

export async function listProjects(): Promise<Project[]> {
  return await invoke<Project[]>("list_projects");
}

export async function createProject(
  name: string,
  model: string | null,
  loadType: string | null,
  site: string | null,
  notes: string | null,
  createdAt: string
): Promise<Project> {
  return await invoke<Project>("create_project", {
    name,
    model,
    loadType,
    site,
    notes,
    createdAt,
  });
}

export async function updateProject(
  id: number,
  name: string,
  model: string | null,
  loadType: string | null,
  site: string | null,
  notes: string | null,
  updatedAt: string
): Promise<Project> {
  return await invoke<Project>("update_project", {
    id,
    name,
    model,
    loadType,
    site,
    notes,
    updatedAt,
  });
}

/** 删除项目：会话不删，只是移出项目；项目不存在时返回 false */
export async function deleteProject(id: number): Promise<boolean> {
  return await invoke<boolean>("delete_project", { id });
}

/** 列出会话（按 updated_at 倒序）；projectId 为 null 时列出全部 */
export async function listSessions(
  projectId: number | null,
  limit: number = 30
): Promise<SessionSummary[]> {
  return await invoke<SessionSummary[]>("list_sessions", { projectId, limit });
}

export async function getSession(id: number): Promise<SessionDetail | null> {
  return await invoke<SessionDetail | null>("get_session", { id });
}

export async function createSession(
  kind: SessionKind,
  projectId: number | null,
  title: string,
  createdAt: string
): Promise<SessionSummary> {
  return await invoke<SessionSummary>("create_session", { kind, projectId, title, createdAt });
}

/** 重命名会话（不改动 updated_at，排序不变） */
export async function renameSession(id: number, title: string): Promise<void> {
  return await invoke<void>("rename_session", { id, title });
}

/** 把会话移动到项目；projectId 为 null 表示移出项目 */
export async function moveSession(id: number, projectId: number | null): Promise<void> {
  return await invoke<void>("move_session", { id, projectId });
}

/** 删除会话：连同它的全部轮、这些轮指向的排查记录和案例草稿 */
export async function deleteSession(id: number): Promise<boolean> {
  return await invoke<boolean>("delete_session", { id });
}

/** 一轮排查故障：检索 + 写排查记录 + 记进会话 */
export async function sessionTroubleshoot(
  sessionId: number,
  req: TroubleshootRequest,
  createdAt: string,
  searchSymptom?: string
): Promise<SessionTroubleshootResponse> {
  return await invoke<SessionTroubleshootResponse>("session_troubleshoot", {
    sessionId,
    req,
    createdAt,
    ...(searchSymptom != null ? { searchSymptom } : {}),
  });
}

/** 一轮查资料：只检索，结果存进这一轮，不写排查记录 */
export async function sessionLookup(
  sessionId: number,
  query: string,
  docType: string | null,
  productSeries: string | null,
  limit: number,
  createdAt: string
): Promise<SessionLookupResponse> {
  return await invoke<SessionLookupResponse>("session_lookup", {
    sessionId,
    query,
    docType,
    productSeries,
    limit,
    createdAt,
  });
}

/** 在写服务报告 / 整理案例会话里关联一条排查记录 */
export async function sessionLinkRecord(
  sessionId: number,
  kind: SessionKind,
  recordId: number,
  createdAt: string
): Promise<SessionTurn> {
  return await invoke<SessionTurn>("session_link_record", {
    sessionId,
    kind,
    recordId,
    createdAt,
  });
}

/** 列出资源包中已审核的案例 */
export async function listPackCases(query: string | null, productSeries: string | null, loadType: string | null, limit: number): Promise<import("./types").PackCase[]> {
  return await invoke<import("./types").PackCase[]>("list_pack_cases", { query, productSeries, loadType, limit });
}

/** 读取资源包案例详情 */
export async function getPackCase(caseId: number, packSource?: PackSource): Promise<import("./types").PackCase | null> {
  return await invoke<import("./types").PackCase | null>("get_pack_case", { caseId, packSource });
}

// ---- T48 设置与系统信息 ----
export async function getSettings(prefix: string): Promise<{ [key: string]: string }> {
  return await invoke("get_settings", { prefix });
}
export async function setSetting(key: string, value: string): Promise<void> {
  return await invoke("set_setting", { key, value });
}
export async function getAppInfo(): Promise<import("./types").AppInfo> {
  return await invoke("app_info");
}
export async function listRecentPacks(): Promise<import("./types").RecentPack[]> {
  return await invoke("list_recent_packs");
}
export async function removeRecentPack(path: string): Promise<void> {
  return await invoke("remove_recent_pack", { path });
}
export async function openDataDir(): Promise<void> {
  return await invoke("open_data_dir");
}
export async function setZoom(factor: number): Promise<void> {
  if ([0.9, 1, 1.1, 1.25].includes(factor)) document.documentElement.style.zoom = String(factor);
}

// ---- D29 / F65 速查：参数列表（追加） ----
/** 列出某手册的参数（可按参数组过滤）；v1 / v2 包返回空数组 */
export async function listParameters(documentId: number, groupName: string | null, packSource?: PackSource): Promise<ParamHit[]> {
  return await invoke<ParamHit[]>("list_parameters", { documentId, groupName, packSource });
}

export async function workbenchStats(now: string): Promise<import("./types").WorkbenchStats> { return invoke("workbench_stats", { now }); }

import type { DeviceSource } from './types'

export function createDeviceTicket(source: DeviceSource, req: TroubleshootRequest, title: string, createdAt: string, query: string, documentId?: number, page?: number, searchSymptom?: string) {
  return invoke<SessionSummary>('create_device_ticket', { source, req, title, createdAt, query,
    ...(searchSymptom != null ? { searchSymptom } : {}),
    ...(documentId != null ? { documentId, ...(page != null ? { page } : {}) } : {}) })
}

export function listDeviceTickets({ workspaceId, deviceId }: DeviceSource) {
  return invoke<SessionSummary[]>('list_device_tickets', { workspaceId, deviceId })
}

export function ticketSource(sessionId: number) {
  return invoke<(DeviceSource & { basis?: string }) | null>('ticket_source', { sessionId })
}
