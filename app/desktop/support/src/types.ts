// 数据类型定义

export type Rating = "up" | "down";

export type PackLine = "vfd" | "servo" | "plc";
export type PackFilter = PackLine | "all";

export interface PackSource {
  demo?: boolean;
  line: PackLine;
  pack_id: string;
  pack_version: string;
  title: string;
  sha256: string;
}

export interface PackMember extends PackSource {
  product_series: string[];
  built_at: string;
  format_version: number;
  demo: boolean;
}

export interface PackSlot {
  line: PackLine;
  path: string;
  info: PackInfoDto | null;
  sha256: string;
  error: string | null;
  stats: PackStats | null;
}

export interface PackInfoDto {
  members?: PackMember[];
  filter?: PackFilter;
  pack_id: string;
  pack_version: string;
  title: string;
  product_series: string[];
  built_at: string;
  format_version: number;
  demo: boolean;
}

export interface TroubleshootRequest {
  model: string | null;
  fault_code: string | null;
  load_type: string | null;
  symptom: string;
}

export interface FaultCodeHit {
  pack_source?: PackSource;
  document_id: number | null;
  product_series: string;
  code: string;
  name: string | null;
  description: string | null;
  document_title: string | null;
  section: string | null;
  page: number | null;
  print_page: number | null;
  exact: boolean;
}

export interface ChunkHit {
  pack_source?: PackSource;
  chunk_id: number;
  document_title: string;
  doc_type: string;
  doc_version: string | null;
  source_class: string;
  section: string | null;
  page_start: number | null;
  page_end: number | null;
  print_page_start: number | null;
  print_page_end: number | null;
  /** 段落类型：text / note（v2）；v3 起还有 param、figure、table（都是原文） */
  kind: string;
  text: string;
  score: number;
  document_id: number;
  product_series: string | null;
  /** kind = 'param' 时的结构化参数（v3；其他类型和 v1 / v2 包为 null） */
  param: ParamHit | null;
}

export interface CaseHit {
  pack_source?: PackSource;
  case_id: number;
  title: string;
  product_series: string | null;
  model: string | null;
  fault_code: string | null;
  load_type: string | null;
  symptom: string | null;
  root_cause: string | null;
  resolution: string | null;
  score: number;
}

export interface RetrievalResult {
  pack_sources?: PackSource[];
  pack_demo?: boolean;
  external?: { channel: "mcp"; note: string | null; steps?: string[] | null; demo: boolean };
  query: string;
  fault_codes: FaultCodeHit[];
  materials: ChunkHit[];
  similar_cases: CaseHit[];
  safety_notice: string;
  no_material: boolean;
}

export interface RecordSummary {
  id: number;
  created_at: string;
  model: string | null;
  fault_code: string | null;
  load_type: string | null;
  symptom: string;
  rating: Rating | null;
  material_count: number | null;
}

export interface Record {
  id: number;
  created_at: string;
  mode: string;
  pack_id: string | null;
  pack_version: string | null;
  model: string | null;
  fault_code: string | null;
  load_type: string | null;
  symptom: string;
  result_json: string;
  rating: Rating | null;
}

export interface RetrieveResponse {
  record_id: number | null;
  result: RetrievalResult;
}

export interface RestoreResult {
  path: string | null;
  info: PackInfoDto | null;
  error: string | null;
}

export interface PackStats {
  documents: number;
  manuals: number;
  fault_tables: number;
  app_notes: number;
  faqs: number;
  case_documents: number;
  cases: number;
  fault_codes: number;
  chunks: number;
}

export interface UsageStats {
  records_in_period: number;
  rated: number;
  helpful: number;
}

export interface CaseDraft {
  title: string;
  model: string | null;
  fault_code: string | null;
  load_type: string | null;
  symptom: string;
  root_cause: string;
  resolution: string;
  desensitized: boolean;
}

export interface CaseDraftSummary {
  record_id: number;
  title: string;
  model: string | null;
  fault_code: string | null;
  record_created_at: string | null;
  exported_at: string | null;
  ready_to_export: boolean;
}

export interface LocalCase {
  record_id: number;
  session_id: number | null;
  created_at: string;
  title: string;
  model: string | null;
  fault_code: string | null;
  load_type: string | null;
  symptom: string;
  root_cause: string;
  resolution: string;
  exported_at: string | null;
  is_demo: boolean;
}

export interface LocalCases {
  cases: LocalCase[];
  waiting: { record_id: number; session_id: number; created_at: string; title: string; fault_code: string | null }[];
}

export interface ContextChunk {
  pack_source?: PackSource;
  chunk_id: number;
  ordinal: number;
  section: string | null;
  page_start: number | null;
  page_end: number | null;
  print_page_start: number | null;
  print_page_end: number | null;
  /** 段落类型：text / note（v2）；v3 起还有 param、figure、table（都是原文） */
  kind: string;
  text: string;
  /** kind = 'param' 时的结构化参数（v3；其他类型和 v1 / v2 包为 null） */
  param: ParamHit | null;
  is_target: boolean;
}

/** 功能参数（v3 params 表一行 + 文档标题），见 TSKB_FORMAT 第 2、8.2 节 */
export interface ParamHit {
  pack_source?: PackSource;
  id: number;
  chunk_id: number;
  document_id: number;
  product_series: string;
  /** 功能码原样，例如 "P01.02" */
  code: string;
  /** 规范化后的功能码，例如 "p0102" */
  code_norm: string;
  /** 参数名称（跨行已拼回） */
  name: string;
  /** 缺省值原样，可能写"随机型确定"之类 */
  default_value: string | null;
  /** 更改列原样：◎ / ○ / ● 等 */
  change_mark: string | null;
  /** 说明里"设定范围：……"那一句（原样，含"设定范围"四字） */
  setting_range: string | null;
  /** 参数详细说明全文（不含设定范围那句，保留原有分行） */
  description: string;
  /** 所属参数组，例如 "P01组 起停控制组" */
  group_name: string | null;
  /** 这一格是否有示意图 */
  has_figure: boolean;
  /** PDF 实际页序 */
  page: number | null;
  /** 手册上印的页码 */
  print_page: number | null;
  /** 文档标题（出处） */
  document_title: string | null;
}

// ---- T32 资源包浏览与资料查找（追加） ----

export interface DocumentInfo {
  pack_source?: PackSource;
  document_id: number;
  title: string;
  doc_type: string;
  product_series: string | null;
  doc_version: string | null;
  source_class: string;
  /** 原文段落数：v3 起 = text + param + figure + table；v1 / v2 = text */
  chunk_count: number;
  /** 提示段落数（kind = 'note'，不是原文） */
  note_count: number;
  /** 参数段落数（v3 才有，v1 / v2 包为 0） */
  param_count: number;
  /** 图段落数（v3 才有，v1 / v2 包为 0） */
  figure_count: number;
  /** 表格段落数（v3 才有，v1 / v2 包为 0） */
  table_count: number;
  fault_code_count: number;
}

export interface OutlineEntry {
  pack_source?: PackSource;
  section: string | null;
  first_ordinal: number;
  last_ordinal: number;
  chunk_count: number;
  page_start: number | null;
  page_end: number | null;
  print_page_start: number | null;
  print_page_end: number | null;
}

// ---- T40 项目、会话与会话轮（追加） ----

/** 会话类型：排查故障 / 查资料 / 写服务报告 / 整理案例 */
export type SessionKind = "troubleshoot" | "lookup" | "report" | "case";

/** 项目：会话归组 + 默认条件 + 备注 */
export interface Project {
  id: number;
  name: string;
  /** 默认型号 */
  model: string | null;
  /** 默认负载类型 */
  load_type: string | null;
  /** 客户 / 现场 */
  site: string | null;
  notes: string;
  created_at: string;
  updated_at: string;
  /** 归属本项目的会话数 */
  session_count: number;
}

export interface SessionSummary {
  id: number;
  project_id: number | null;
  kind: SessionKind;
  title: string;
  created_at: string;
  updated_at: string;
  /** 会话里的轮数 */
  turn_count: number;
  /** 会话里是否有还没评价（rating 为空）的排查记录 */
  pending_feedback: boolean;
}

export interface SessionTurn {
  id: number;
  /** 会话内顺序，从 1 开始 */
  seq: number;
  kind: SessionKind;
  /** troubleshoot / report / case 轮指向的排查记录；lookup 轮为 null */
  record_id: number | null;
  created_at: string;
  /** lookup 轮的关键词 */
  query: string | null;
  /** lookup 轮的筛选条件 JSON {doc_type, product_series} */
  params_json: string | null;
  /** lookup 轮的检索结果 JSON（ChunkHit 数组） */
  payload_json: string | null;
}

export interface SessionDetail {
  session: SessionSummary;
  turns: SessionTurn[];
}

/** 会话里一轮排查故障的结果（命令 session_troubleshoot） */
export interface SessionTroubleshootResponse {
  turn: SessionTurn;
  record_id: number;
  result: RetrievalResult;
}

/** 会话里一轮查资料的结果（命令 session_lookup，不写排查记录） */
export interface SessionLookupResponse {
  turn: SessionTurn;
  hits: ChunkHit[];
}

/** 资源包中已审核的案例 */
export interface PackCase {
  pack_source?: PackSource;
  case_id: number;
  title: string;
  product_series: string | null;
  model: string | null;
  fault_code: string | null;
  load_type: string | null;
  symptom: string | null;
  root_cause: string | null;
  resolution: string | null;
  reviewed_at: string | null;
}

// ---- T48 设置与系统信息 ----
export interface AppInfo {
  version: string; user_data_dir: string; userdb_path: string; userdb_bytes: number;
  userdb_schema_version: number;
  counts: { sessions: number; projects: number; records: number; rated: number; case_drafts: number };
}
export interface RecentPack {
  path: string; title: string; pack_id: string; pack_version: string; opened_at: string; exists: boolean;
}

export type ChecklistStatus = "pending" | "normal" | "abnormal";

export interface ChecklistItem {
  text: string;
  status: ChecklistStatus;
  note: string;
}

export interface ExtractedDraftFields {
  title: string;
  customer: string;
  model: string;
  fault_code: string;
  load_type: string;
  symptom: string;
  root_cause: string;
  resolution: string;
  note: string;
}

export type ReportTemplate = "troubleshoot" | "debug" | "inspect" | "maintain" | "training" | "eightd";

export interface ReportSectionDto {
  title: string;
  body?: string;
  table?: { columns: string[]; rows: string[][] };
}

/** 后端只负责排版：这里给出的栏目和顺序就是导出文件的内容。 */
export interface ServiceReportExport {
  title: string;
  template: ReportTemplate;
  info: Array<[label: string, value: string]>;
  sections: ReportSectionDto[];
  basis_lines: string[];
  signers: string[];
  pack_line: string;
  is_demo: boolean;
}

export type ReportExportFormat = "html" | "md" | "docx";
export type PptScenario = "monthly" | "site" | "8d" | "case" | "training";
export type PptSlideLayout = "cover" | "section" | "bullets" | "metrics" | "table" | "chart" | "steps" | "compare";
export type PptTheme = "cobalt" | "dark" | "paper";
export type PptExportFormat = "pptx" | "html";

export interface PptSlideDto {
  layout: PptSlideLayout;
  title: string;
  subtitle: string;
  meta: string;
  bullets: string[];
}

export interface PptExportRequest {
  title: string;
  theme: PptTheme;
  is_demo: boolean;
  slides: PptSlideDto[];
}

export type AnalyticsRange = "7d" | "30d" | "month" | "all";

export interface AnalyticsReport {
  overview: {
    total_troubleshoots: number;
    ai_troubleshoots: number;
    retrieval_troubleshoots: number;
    rated_count: number;
    up_count: number;
    down_count: number;
    ai_rated_count: number;
    ai_up_count: number;
    ai_avg_total_ms: number | null;
    ai_avg_first_token_ms: number | null;
    pending_confirm_records: number;
    case_drafts_count: number;
    case_exported_count: number;
    report_exported_count: number;
    projects_count: number;
    sessions_count: number;
    demo_record_count: number;
  };
  daily_trend: Array<{ date: string; total: number; ai_count: number; up_count: number; down_count: number }>;
  top_fault_codes: Array<{ code: string; count: number; up_count: number; down_count: number }>;
  load_type_dist: Array<{ label: string; count: number }>;
  model_dist: Array<{ label: string; count: number }>;
  review_items: Array<{
    record_id: number;
    session_id: number | null;
    created_at: string;
    fault_code: string | null;
    symptom: string;
    rating: Rating | null;
    needs_confirmation: boolean;
    is_demo: boolean;
  }>;
}

// 旧版历史记录格式。
export interface AiSegment { text: string; chunk_ids: number[]; needs_confirmation: boolean; reason: string | null; kind: "heading" | "question" | "safety" | "claim"; }
export interface AiSource { chunk_id: number; document_title: string; section: string | null; kind: string; page_start: number | null; page_end: number | null; print_page_start: number | null; print_page_end: number | null; }
export interface AiToolTrace { name: string; label: string; summary: string; elapsed_ms: number; hit_count: number; }
export interface AiResult {
  version: 1; question: string; answer_text: string; segments: AiSegment[]; cited_sources: AiSource[];
  safety_notice: string; no_valid_sources: boolean; no_sources_notice: string | null; tool_trace: AiToolTrace[];
  metrics: { tool_calls: number; total_ms: number; first_token_ms: number | null; tokens_in: number; tokens_out: number; exceeded_limit: boolean; };
  model: string; pack_id: string; pack_version: string;
  sent: { project_notes: boolean; customer_names: boolean; history_turns: number; };
}
export interface WorkbenchStats {
  week: { troubleshoot_count: number; ai_count: number; useful_rate: number | null; pending_confirm: number; };
  top_fault_codes: { code: string; count: number; }[];
  todo: { case_drafts: number; ai_down_rated: number; };
}

export interface DeviceSource {
  workspaceId: string
  workspaceName: string
  deviceId: string
  revision: string
  code: string
  name: string
  brand: string
  model: string
  evidence?: string
  reference?: string
}

export interface DeviceRoute {
  source: DeviceSource
  action: 'manual' | 'new' | 'history'
}
