//! Tauri 前端交互命令

use serde::{Deserialize, Serialize};
use std::path::Path;
use tskb_core::sessions::{DeviceScope, DeviceSource};
use tskb_core::userdb::{CASE_DRAFT_KEY_PREFIX, SITE_DEVICES_KEY_PREFIX};
use tskb_core::{
    ChunkHit, DocumentInfo, NewRecord, Pack, Project, Rating, Record, RecordSummary,
    RetrievalResult, SessionDetail, SessionKind, SessionSummary, SessionTurn, TroubleshootRequest,
    UsageStats,
};

use super::pack_library::SharedLibrary;
use super::pack_queries::{attach, sort_materials};
pub use super::pack_queries::{
    chunk_context, document_chunks, document_outline, get_pack_case, list_documents,
    list_fault_codes, list_pack_cases, list_parameters, lookup_parameter, search_materials,
};
use super::packs::{LoadedPack, PackMetaDto, aggregate_version};
pub use super::packs::{
    current_pack, install_pack, open_pack, pack_slots, pack_stats, remove_pack, restore_last_pack,
    restore_recent_pack, select_pack_line,
};
use super::{AppState, pack_path, plain_entry};

/// 检索响应，包含可能保存成功的记录 ID 与检索结果
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RetrieveResponse {
    pub record_id: Option<i64>,
    pub result: RetrievalResult,
}

enum Lookup<'a> {
    Ordinary,
    Device {
        query: &'a str,
        document: Option<i64>,
        bound: Option<&'a LoadedPack>,
    },
    Unverified,
}

/// 无包也能记录工单。保存空来源和空命中，保留原有安全提示。
fn snapshot(
    state: &AppState,
    req: TroubleshootRequest,
    created_at: String,
    lookup: Lookup<'_>,
    search_symptom: Option<String>,
) -> Result<(RetrievalResult, NewRecord), String> {
    if search_symptom
        .as_ref()
        .is_some_and(|text| text.chars().count() > 12000)
    {
        return Err("检索现象不能超过 12000 字".into());
    }
    // A formatted intake record stays intact for the session and reports.
    // Only the request sent to retrieval may use the original symptom wording.
    let search_request = search_symptom.map(|symptom| TroubleshootRequest {
        symptom,
        ..req.clone()
    });
    let search_request = search_request.as_ref().unwrap_or(&req);
    let series = req.model.as_deref();
    let selected = || state.packs.selected();
    let pack_series = |item: &LoadedPack| series.is_some_and(|series| item.has_series(series));
    let scoped_ordinary = matches!(lookup, Lookup::Ordinary) && selected().any(pack_series);
    let packs: Vec<_> = match lookup {
        Lookup::Unverified => Vec::new(),
        Lookup::Device {
            bound: Some(item), ..
        } => vec![item],
        Lookup::Ordinary if scoped_ordinary => {
            selected().filter(|item| pack_series(item)).collect()
        }
        Lookup::Device { .. } | Lookup::Ordinary => selected().collect(),
    };
    let mut result = RetrievalResult {
        query: search_request.symptom.clone(),
        fault_codes: Vec::new(),
        materials: Vec::new(),
        similar_cases: Vec::new(),
        safety_notice: tskb_core::FIXED_SAFETY_NOTICE.to_owned(),
        no_material: true,
    };
    for item in &packs {
        let pack = item.pack();
        let found = match lookup {
            Lookup::Device {
                query, document, ..
            } => tskb_core::retrieval::retrieve_device(pack, search_request, query, document),
            Lookup::Ordinary if scoped_ordinary => {
                tskb_core::retrieval::retrieve_device(pack, search_request, "", None)
            }
            Lookup::Ordinary | Lookup::Unverified => {
                tskb_core::retrieve(pack, search_request, 6, 3)
            }
        }
        .map_err(|e| e.to_string())?;
        result.query = found.query;
        result.no_material &= found.no_material;
        result.fault_codes.extend(attach(item, found.fault_codes)?);
        result.materials.extend(attach(item, found.materials)?);
        result
            .similar_cases
            .extend(attach(item, found.similar_cases)?);
    }
    if packs.len() > 1 {
        sort_materials(&mut result.materials);
        result.materials.truncate(6);
        result
            .similar_cases
            .sort_by(|a, b| b.score.total_cmp(&a.score));
        result.similar_cases.truncate(3);
        result.fault_codes.sort_by_key(|hit| !hit.exact);
    }
    let symptom = if req.symptom.trim().is_empty() {
        req.fault_code
            .as_ref()
            .filter(|c| !c.trim().is_empty())
            .map(|code| format!("排查故障代码 {code}"))
            .ok_or("请填写工单现象")?
    } else {
        req.symptom
    };
    let sources: Vec<_> = packs.iter().map(|item| item.source()).collect();
    let mut saved = serde_json::to_value(&result).map_err(|e| e.to_string())?;
    saved["pack_demo"] = sources.iter().any(|item| item.demo).into();
    saved["pack_sources"] = serde_json::to_value(&sources).map_err(|e| e.to_string())?;
    let (pack_id, pack_version) = match sources.as_slice() {
        [] => (None, None),
        [item] => (Some(item.pack_id.clone()), Some(item.pack_version.clone())),
        items => (
            Some("multi-pack".into()),
            Some(aggregate_version(
                items
                    .iter()
                    .map(|item| (item.line.as_str(), item.sha256.as_str())),
            )),
        ),
    };
    let result_json = saved.to_string();
    let record = NewRecord {
        created_at,
        mode: "retrieval".into(),
        pack_id,
        pack_version,
        model: req.model,
        fault_code: req.fault_code,
        load_type: req.load_type,
        symptom,
        result_json,
    };
    Ok((result, record))
}

/// Public references contain only package document metadata and verified page spans.
fn public_basis(
    pack: &Pack,
    doc: &DocumentInfo,
    query: &str,
    selected_page: Option<i64>,
) -> Option<String> {
    if pack.meta().demo || doc.source_class != "public" {
        return None;
    }
    let mut labels: Vec<String> = [
        doc.product_series.as_deref(),
        Some(doc.title.as_str()),
        doc.doc_version.as_deref(),
    ]
    .into_iter()
    .flatten()
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(str::to_owned)
    .collect();
    let structured = if tskb_core::tokenizer::is_exact_identifier(query) {
        let series = doc.product_series.as_deref();
        let params =
            if tskb_core::extract_param_codes(query).contains(&tskb_core::normalize_code(query)) {
                pack.lookup_parameter(query, series)
                    .ok()
                    .unwrap_or_default()
            } else {
                Vec::new()
            };
        let faults = pack
            .lookup_fault_code(query, series)
            .ok()
            .unwrap_or_default();
        let mut pages = params
            .into_iter()
            .filter(|p| p.document_id == doc.document_id)
            .map(|p| (p.code, p.print_page, p.page))
            .chain(
                faults
                    .into_iter()
                    .filter(|f| f.exact && f.document_id == Some(doc.document_id))
                    .map(|f| (f.code, f.print_page, f.page)),
            )
            .filter(|(_, _, page)| selected_page.is_none() || *page == selected_page);
        pages.next().filter(|(_, first_print, first_pdf)| {
            pages.all(|(_, printed, pdf)| printed == *first_print && pdf == *first_pdf)
        })
    } else {
        None
    };
    if let Some((code, printed, Some(pdf))) =
        structured.filter(|(_, _, pdf)| pdf.is_some_and(|n| n > 0))
    {
        labels.push(code);
        if let Some(n) = printed.filter(|p| *p > 0) {
            labels.push(format!("印刷第 {n} 页"));
        }
        labels.push(format!("PDF 第 {pdf} 页"));
    } else if let Some(pages) = pack
        .verified_text_pages(doc.document_id, query, selected_page)
        .ok()
        .flatten()
    {
        fn format_span(kind: &str, (start, end): (i64, i64)) -> String {
            if start == end {
                format!("{kind}第 {start} 页")
            } else {
                format!("{kind}第 {start}–{end} 页")
            }
        }
        if let Some(printed) = pages.printed {
            labels.push(format_span("印刷", printed));
        }
        labels.push(format_span("PDF ", pages.pdf));
    }
    labels.push(format!(
        "{} / {}",
        pack.meta().pack_id,
        pack.meta().pack_version
    ));
    let basis = labels.join(" · ");
    (basis.chars().count() <= 512 && !basis.chars().any(char::is_control)).then_some(basis)
}

/// 设备来源仅存入工单关联表。检索、首条排查记录和对外稿件不自动带入内部信息。
#[allow(clippy::too_many_arguments)]
pub fn create_device_ticket(
    state: &AppState,
    source: DeviceSource,
    req: TroubleshootRequest,
    created_at: String,
    title: String,
    query: Option<String>,
    document_id: Option<i64>,
    page: Option<i64>,
    search_symptom: Option<String>,
) -> Result<SessionSummary, String> {
    if req.symptom.trim().is_empty() || req.symptom.chars().count() > 12000 {
        return Err("请填写 1 至 12000 字的工单现象".into());
    }
    let query = query.as_deref().unwrap_or_default();
    if query.chars().count() > 80 {
        return Err("资料查询词不能超过 80 字".into());
    }
    let selected_document = if let Some(id) = document_id {
        let (item, local) = state.packs.resolve(id)?;
        let docs = item.pack().list_documents().map_err(|e| e.to_string())?;
        let doc = docs
            .into_iter()
            .find(|doc| {
                doc.document_id == local
                    && req
                        .model
                        .as_ref()
                        .is_none_or(|series| doc.product_series.as_ref() == Some(series))
            })
            .ok_or("资料系列与所选文档不一致，请重新核对出处")?;
        Some((item, doc))
    } else {
        None
    };
    let bound = if let Some((item, _)) = &selected_document {
        Some(*item)
    } else {
        let mut candidates = state.packs.selected().filter(|item| {
            req.model
                .as_deref()
                .is_none_or(|series| item.has_series(series))
        });
        let first = candidates.next();
        if candidates.next().is_none() {
            first
        } else {
            None
        }
    };
    let document = selected_document.as_ref().map(|(_, doc)| doc.document_id);
    let (_, record) = snapshot(
        state,
        req,
        created_at,
        Lookup::Device {
            query,
            document,
            bound,
        },
        search_symptom,
    )?;
    let scope = bound.map(|item| {
        let pack = item.pack();
        DeviceScope {
            pack_id: pack.meta().pack_id.clone(),
            pack_version: pack.meta().pack_version.clone(),
            sha256: item.sha256().to_string(),
            series: record.model.clone().filter(|s| !s.trim().is_empty()),
            document_id: document,
            basis: selected_document
                .as_ref()
                .and_then(|(_, doc)| public_basis(pack, doc, query, page)),
        }
    });
    state
        .userdb
        .create_device_ticket(&source, &title, &record, scope.as_ref())
        .map_err(|e| e.to_string())
}

pub fn list_device_tickets(
    state: &AppState,
    workspace_id: String,
    device_id: String,
) -> Result<Vec<SessionSummary>, String> {
    state
        .userdb
        .list_device_tickets(&workspace_id, &device_id)
        .map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct TicketSource {
    #[serde(flatten)]
    source: DeviceSource,
    #[serde(skip_serializing_if = "Option::is_none")]
    basis: Option<String>,
}

pub fn ticket_source(state: &AppState, session_id: i64) -> Result<Option<TicketSource>, String> {
    let Some(source) = state
        .userdb
        .ticket_source(session_id)
        .map_err(|e| e.to_string())?
    else {
        return Ok(None);
    };
    let basis = state
        .userdb
        .ticket_scope(session_id)
        .map_err(|e| e.to_string())?
        .and_then(|s| s.basis);
    Ok(Some(TicketSource { source, basis }))
}

pub fn retrieve(
    state: &AppState,
    req: TroubleshootRequest,
    created_at: String,
) -> Result<RetrieveResponse, String> {
    let (result, record) = snapshot(state, req, created_at, Lookup::Ordinary, None)?;
    let record_id = state
        .userdb
        .add_record(&record)
        .map_err(|e| e.to_string())?;
    Ok(RetrieveResponse {
        result,
        record_id: Some(record_id),
    })
}
/// 列出最近排查记录摘要
pub fn list_records(state: &AppState, limit: usize) -> Result<Vec<RecordSummary>, String> {
    state.userdb.list_records(limit).map_err(|e| e.to_string())
}

/// 获取单条排查记录详情（含完整的 result_json 快照）
pub fn get_record(state: &AppState, id: i64) -> Result<Option<Record>, String> {
    state.userdb.get_record(id).map_err(|e| e.to_string())
}

/// 删除一条排查记录，连同它的案例草稿一起删除（T37 / D14）
///
/// 返回是否真的删除了记录（记录不存在时为 false）。已导出的案例文件不动。
pub fn delete_record(state: &AppState, id: i64) -> Result<bool, String> {
    state.userdb.delete_record(id).map_err(|e| e.to_string())
}

/// 更新排查记录反馈评价
pub fn set_rating(state: &AppState, id: i64, rating: Option<Rating>) -> Result<(), String> {
    state
        .userdb
        .set_rating(id, rating)
        .map_err(|e| e.to_string())
}

/// 案例草稿数据结构
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaseDraft {
    pub title: String,
    pub model: Option<String>,
    pub fault_code: Option<String>,
    pub load_type: Option<String>,
    pub symptom: String,
    pub root_cause: String,
    pub resolution: String,
    pub desensitized: bool,
}

/// 案例草稿摘要（用于工作台展示与列表）
#[derive(Debug, Clone, Serialize)]
pub struct CaseDraftSummary {
    pub record_id: i64,
    pub title: String,
    pub model: Option<String>,
    pub fault_code: Option<String>,
    /// 对应排查记录的创建时间；记录不存在时为 None
    pub record_created_at: Option<String>,
    /// 最近一次导出时间（导出时前端传入的 exported_at）；没导出过为 None
    pub exported_at: Option<String>,
    /// 是否已满足导出条件（规则和 export_case 的校验一致：标题、现象、最终原因、处理过程都不为空，且已确认脱敏）
    pub ready_to_export: bool,
}

/// 校验案例草稿是否满足导出条件，不满足时返回具体错误原因
fn validate_case_draft(draft: &CaseDraft) -> Result<(), &'static str> {
    if draft.title.trim().is_empty() {
        return Err("案例标题不能为空");
    }
    if draft.symptom.trim().is_empty() {
        return Err("故障现象不能为空");
    }
    if draft.root_cause.trim().is_empty() {
        return Err("最终原因不能为空");
    }
    if draft.resolution.trim().is_empty() {
        return Err("处理过程不能为空");
    }
    if !draft.desensitized {
        return Err("请先勾选确认已脱敏");
    }
    Ok(())
}

/// 判断草稿是否满足导出条件
fn draft_ready(draft: &CaseDraft) -> bool {
    validate_case_draft(draft).is_ok()
}

/// 获取用户使用统计（如本月排查量、反馈数等）
pub fn usage_stats(state: &AppState, prefix: String) -> Result<Option<UsageStats>, String> {
    state
        .userdb
        .usage_stats(&prefix)
        .map(Some)
        .map_err(|e| e.to_string())
}

/// 从用户数据库读取指定记录对应的案例草稿
pub fn load_case_draft(state: &AppState, record_id: i64) -> Result<Option<CaseDraft>, String> {
    let userdb = &state.userdb;
    let key = format!("{}{}", CASE_DRAFT_KEY_PREFIX, record_id);
    match userdb.get_setting(&key).map_err(|e| e.to_string())? {
        Some(val) => {
            let draft: CaseDraft =
                serde_json::from_str(&val).map_err(|e| format!("解析草稿失败: {}", e))?;
            Ok(Some(draft))
        }
        None => Ok(None),
    }
}

/// 保存案例草稿至用户数据库
pub fn save_case_draft(state: &AppState, record_id: i64, draft: CaseDraft) -> Result<(), String> {
    let userdb = &state.userdb;
    let key = format!("{}{}", CASE_DRAFT_KEY_PREFIX, record_id);
    if userdb
        .get_record(record_id)
        .map_err(|e| e.to_string())?
        .is_none()
    {
        return Err("排查记录已不存在".into());
    }
    let val = serde_json::to_string(&draft).map_err(|e| format!("序列化草稿失败: {}", e))?;
    userdb.set_setting(&key, &val).map_err(|e| e.to_string())
}

/// 列出全部案例草稿摘要（用于工作台"待整理的案例草稿"卡片）
pub fn list_case_drafts(state: &AppState) -> Result<Vec<CaseDraftSummary>, String> {
    let userdb = &state.userdb;

    let settings = userdb
        .list_settings_by_prefix(CASE_DRAFT_KEY_PREFIX)
        .map_err(|e| e.to_string())?;

    let mut summaries = Vec::new();
    for (key, val) in settings {
        let record_id_str = match key.strip_prefix(CASE_DRAFT_KEY_PREFIX) {
            Some(s) => s,
            None => continue,
        };
        let record_id = match record_id_str.parse::<i64>() {
            Ok(id) => id,
            Err(e) => {
                eprintln!("解析草稿键中的 record_id 失败 (key={}): {}", key, e);
                continue;
            }
        };

        let draft: CaseDraft = match serde_json::from_str(&val) {
            Ok(d) => d,
            Err(e) => {
                eprintln!("解析草稿 JSON 失败 (key={}): {}", key, e);
                continue;
            }
        };

        let record_created_at = userdb
            .get_record(record_id)
            .ok()
            .flatten()
            .map(|r| r.created_at);

        let exported_at = userdb
            .get_setting(&format!("case_exported:{}", record_id))
            .ok()
            .flatten();

        let ready_to_export = draft_ready(&draft);

        summaries.push(CaseDraftSummary {
            record_id,
            title: draft.title,
            model: draft.model,
            fault_code: draft.fault_code,
            record_created_at,
            exported_at,
            ready_to_export,
        });
    }

    // 排序：record_created_at 降序（新的在前），None 排最后；相同时按 record_id 降序
    summaries.sort_by(|a, b| {
        match (&a.record_created_at, &b.record_created_at) {
            (Some(ca), Some(cb)) => {
                let cmp = cb.cmp(ca);
                if cmp != std::cmp::Ordering::Equal {
                    return cmp;
                }
            }
            (Some(_), None) => return std::cmp::Ordering::Less,
            (None, Some(_)) => return std::cmp::Ordering::Greater,
            (None, None) => {}
        }
        b.record_id.cmp(&a.record_id)
    });

    Ok(summaries)
}

/// 本机案例库：已写全的案例，以及已解决但还没整理的工单
pub fn set_ticket_solved(
    state: &AppState,
    session_id: i64,
    solved_at: Option<String>,
) -> Result<(), String> {
    if solved_at.as_ref().is_some_and(|time| time.len() < 10 || time.len() > 40) {
        return Err("解决时间无效".into());
    }
    match state.userdb.set_ticket_solved(session_id, solved_at.as_deref()) {
        Ok(true) => Ok(()),
        Ok(false) => Err("工单已不存在".into()),
        Err(err) => Err(err.to_string()),
    }
}

pub fn list_local_cases(state: &AppState) -> Result<tskb_core::LocalCases, String> {
    state.userdb.local_cases().map_err(|e| e.to_string())
}

fn is_demo(record: &Record) -> bool {
    serde_json::from_str::<serde_json::Value>(&record.result_json)
        .ok()
        .and_then(|v| v["pack_demo"].as_bool())
        .unwrap_or_else(|| {
            record
                .pack_id
                .as_deref()
                .is_some_and(|id| id.to_ascii_lowercase().contains("demo"))
        })
}

/// 导出案例文件至当前技术支持项目的本机目录
pub fn export_case(
    state: &AppState,
    record_id: i64,
    draft: CaseDraft,
    exported_at: String,
) -> Result<String, String> {
    // 1. 校验必填字段与脱敏标记
    validate_case_draft(&draft).map_err(|e| e.to_string())?;

    // 2. 读取对应记录获取 pack_id 和 pack_version
    let (pack_id, pack_version, demo, pack_sources) = {
        let userdb = &state.userdb;
        let rec = userdb
            .get_record(record_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("排查记录不存在 (ID: {})", record_id))?;
        let demo = is_demo(&rec);
        let pack_sources = serde_json::from_str::<serde_json::Value>(&rec.result_json)
            .ok()
            .and_then(|mut result| result.as_object_mut()?.remove("pack_sources"))
            .unwrap_or_else(|| serde_json::json!([]));
        (rec.pack_id, rec.pack_version, demo, pack_sources)
    };

    // 3. 构建案例导出 JSON
    let chunk_text = format!(
        "故障现象：{}\n最终原因：{}\n处理过程：{}",
        draft.symptom, draft.root_cause, draft.resolution
    );
    let payload = serde_json::json!({
        "export_format": "tss-case-export",
        "export_version": 1,
        "demo": demo,
        "exported_at": exported_at,
        "source": {
            "record_id": record_id,
            "pack_id": pack_id,
            "pack_version": pack_version,
            "demo": demo,
            "pack_sources": pack_sources,
        },
        "review": {
            "status": "pending",
            "desensitized_confirmed": true,
        },
        "document": {
            "title": draft.title,
            "doc_type": "case",
            "product_series": draft.model,
            "doc_version": serde_json::Value::Null,
            "source_class": if demo { "demo" } else { "internal" },
            "file_name": serde_json::Value::Null,
            "chunks": [
                {
                    "section": "案例",
                    "page_start": serde_json::Value::Null,
                    "page_end": serde_json::Value::Null,
                    "text": chunk_text,
                }
            ],
            "fault_codes": [],
            "case": {
                "title": draft.title,
                "model": draft.model,
                "fault_code": draft.fault_code,
                "load_type": draft.load_type,
                "symptom": draft.symptom,
                "root_cause": draft.root_cause,
                "resolution": draft.resolution,
                "reviewed_at": serde_json::Value::Null,
            }
        }
    });

    let json_str =
        serde_json::to_string_pretty(&payload).map_err(|e| format!("序列化导出案例失败: {}", e))?;

    let digits: String = exported_at
        .chars()
        .filter(|c| c.is_ascii_digit())
        .take(14)
        .collect();
    let stem = format!("case-{digits}-{record_id}");
    let export_dir = export_dir(state, "案例导出")?;
    let final_path = write_unique_export(&export_dir, &stem, "json", json_str.as_bytes())?;
    if state
        .userdb
        .set_setting(&format!("case_exported:{record_id}"), &exported_at)
        .is_err()
    {
        let _ = std::fs::remove_file(&final_path);
        return Err("保存案例导出记录失败".into());
    }
    Ok(final_path.to_string_lossy().into_owned())
}

#[derive(Deserialize)]
pub struct ServiceReportExport {
    pub(crate) title: String,
    pub(crate) template: String,
    /// 基本信息，按“名称、内容”成对排列。
    #[serde(default)]
    pub(crate) info: Vec<(String, String)>,
    #[serde(default)]
    pub(crate) sections: Vec<ReportSection>,
    #[serde(default)]
    pub(crate) basis_lines: Vec<String>,
    /// 签字栏的身份名称，空列表表示不附签字栏。
    #[serde(default)]
    pub(crate) signers: Vec<String>,
    #[serde(default)]
    pub(crate) pack_line: String,
    #[serde(default)]
    pub(crate) is_demo: bool,
    #[serde(skip)]
    pub(crate) report_date: String,
}

#[derive(Deserialize)]
pub(crate) struct ReportSection {
    pub(crate) title: String,
    #[serde(default)]
    pub(crate) body: String,
    #[serde(default)]
    pub(crate) table: Option<ReportTable>,
}

#[derive(Deserialize)]
pub(crate) struct ReportTable {
    pub(crate) columns: Vec<String>,
    pub(crate) rows: Vec<Vec<String>>,
}

fn html_escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn md_escape(text: &str) -> String {
    let mut escaped = String::new();
    for c in text.chars() {
        if "\\\x60*_{}[]<>()#+-.!|>&~:=@".contains(c) {
            escaped.push('\\');
        }
        escaped.push(c);
        if c == '\n' {
            escaped.push_str("    ");
        }
    }
    escaped
}

pub(crate) const REPORT_SAFETY: &str =
    "请工程师逐项核对事实、参数和资料出处，按设备手册及现场安全规程操作。";
pub(crate) const REPORT_DEMO: &str = "演示资源包记录，内容仅用于演示。";
pub(crate) const SIGN_LINE: &str = "________________";

impl ServiceReportExport {
    /// 不认识的模板返回 None，由导出命令拒绝。
    pub(crate) fn template_name(&self) -> Option<&'static str> {
        Some(match self.template.as_str() {
            "troubleshoot" => "故障排查报告",
            "debug" => "调试验收报告",
            "inspect" => "巡检报告",
            "maintain" => "维修与备件更换记录",
            "training" => "技术培训记录",
            "eightd" => "8D 报告",
            _ => return None,
        })
    }

    pub(crate) fn kicker(&self) -> String {
        format!(
            "技术支持平台 · {} · {}",
            self.template_name().unwrap_or("服务报告"),
            self.report_date
        )
    }

    fn render_html(&self) -> String {
        use std::fmt::Write;
        let title = html_escape(self.title.trim());
        let kicker = html_escape(&self.kicker());
        let mut out = format!(
            r#"<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>{title}</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>
@page {{ size: A4; margin: 18mm; }}
* {{ box-sizing: border-box; }}
body {{ max-width: 174mm; margin: 18mm auto; padding: 0 4mm; color: #202532; font: 11pt/1.55 "Microsoft YaHei", sans-serif; overflow-wrap: anywhere; }}
header {{ border-bottom: 2px solid #2f5bd3; margin-bottom: 1em; }}
h1 {{ font-size: 22pt; margin: .25em 0 .55em; }}
h2 {{ font-size: 13pt; margin: 1.2em 0 .4em; break-after: avoid; }}
table {{ width: 100%; border-collapse: collapse; }}
th, td {{ border: 1px solid #d6d9e1; padding: .35em .6em; text-align: left; vertical-align: top; white-space: pre-wrap; }}
th {{ background: #f3f5fa; }}
.info th {{ width: 8em; }}
tr {{ break-inside: avoid; }}
p, li {{ white-space: pre-wrap; }}
.notice {{ background: #fbf3dc; border: 1px solid #eed9a0; padding: .5em .75em; }}
.sign {{ display: flex; flex-wrap: wrap; gap: 1em 2.5em; break-inside: avoid; }}
footer {{ margin-top: 1.5em; border-top: 1px solid #d6d9e1; padding-top: .5em; }}
@media print {{ body {{ margin: 0; padding: 0; max-width: none; print-color-adjust: exact; }} }}
</style></head><body><header><div>{kicker}</div><h1>{title}</h1></header>"#
        );
        if self.is_demo {
            let _ = write!(out, "<p class=\"notice\">{REPORT_DEMO}</p>");
        }
        if !self.info.is_empty() {
            out.push_str("<h2>基本信息</h2><table class=\"info\">");
            for (label, value) in &self.info {
                let _ = write!(
                    out,
                    "<tr><th scope=\"row\">{}</th><td>{}</td></tr>",
                    html_escape(label),
                    html_escape(value)
                );
            }
            out.push_str("</table>");
        }
        for section in &self.sections {
            let _ = write!(out, "<h2>{}</h2>", html_escape(&section.title));
            if !section.body.is_empty() {
                let _ = write!(out, "<p>{}</p>", html_escape(&section.body));
            }
            if let Some(table) = &section.table {
                out.push_str("<table><thead><tr>");
                for column in &table.columns {
                    let _ = write!(out, "<th scope=\"col\">{}</th>", html_escape(column));
                }
                out.push_str("</tr></thead><tbody>");
                for row in &table.rows {
                    out.push_str("<tr>");
                    for index in 0..table.columns.len() {
                        let cell = row.get(index).map_or("", String::as_str);
                        let _ = write!(out, "<td>{}</td>", html_escape(cell));
                    }
                    out.push_str("</tr>");
                }
                out.push_str("</tbody></table>");
            }
        }
        if !self.basis_lines.is_empty() {
            out.push_str("<h2>手册出处</h2><ol>");
            for line in &self.basis_lines {
                let _ = write!(out, "<li>{}</li>", html_escape(line));
            }
            out.push_str("</ol>");
        }
        let _ = write!(
            out,
            "<h2>安全提示与核对</h2><p class=\"notice\">{REPORT_SAFETY}</p>"
        );
        if !self.signers.is_empty() {
            out.push_str("<h2>签字确认</h2><div class=\"sign\">");
            for signer in &self.signers {
                let _ = write!(
                    out,
                    "<p>{}：{SIGN_LINE}\n日期：{SIGN_LINE}</p>",
                    html_escape(signer)
                );
            }
            out.push_str("</div>");
        }
        if !self.pack_line.is_empty() {
            let _ = write!(
                out,
                "<footer><p>{}</p></footer>",
                html_escape(&self.pack_line)
            );
        }
        out.push_str("</body></html>");
        out
    }

    fn render_markdown(&self) -> String {
        use std::fmt::Write;
        let line = |text: &str| md_escape(&text.replace(['\r', '\n'], " "));
        let mut out = format!(
            "# {}\n\n{}\n",
            line(self.title.trim()),
            line(&self.kicker())
        );
        if self.is_demo {
            let _ = writeln!(out, "\n**{REPORT_DEMO}**");
        }
        if !self.info.is_empty() {
            out.push_str("\n## 基本信息\n\n");
            for (label, value) in &self.info {
                let _ = writeln!(out, "- {}：{}", line(label), line(value));
            }
        }
        for section in &self.sections {
            let _ = writeln!(out, "\n## {}", line(&section.title));
            if !section.body.is_empty() {
                let body = md_escape(&section.body.replace('\r', "")).replace("\n    ", "\n> ");
                let _ = writeln!(out, "\n> {body}");
            }
            if let Some(table) = &section.table {
                let cells = |row: &[String]| {
                    let cells: Vec<_> = (0..table.columns.len())
                        .map(|index| line(row.get(index).map_or("", String::as_str)))
                        .collect();
                    format!("| {} |", cells.join(" | "))
                };
                let _ = writeln!(
                    out,
                    "\n{}\n|{}",
                    cells(&table.columns),
                    " --- |".repeat(table.columns.len())
                );
                for row in &table.rows {
                    let _ = writeln!(out, "{}", cells(row));
                }
            }
        }
        if !self.basis_lines.is_empty() {
            out.push_str("\n## 手册出处\n\n");
            for (index, basis) in self.basis_lines.iter().enumerate() {
                let _ = writeln!(out, "{}. {}", index + 1, line(basis));
            }
        }
        let _ = writeln!(out, "\n## 安全提示与核对\n\n{REPORT_SAFETY}");
        for signer in &self.signers {
            let _ = writeln!(
                out,
                "\n{}：{}　日期：{}",
                line(signer),
                line(SIGN_LINE),
                line(SIGN_LINE)
            );
        }
        if !self.pack_line.is_empty() {
            let _ = writeln!(out, "\n{}", line(&self.pack_line));
        }
        out
    }
}

#[cfg(test)]
mod report_tests {
    use super::*;

    #[test]
    fn report_renderers_keep_every_section_and_escape_it() {
        for (template, name) in [
            ("troubleshoot", "故障排查报告"),
            ("debug", "调试验收报告"),
            ("inspect", "巡检报告"),
            ("maintain", "维修与备件更换记录"),
            ("training", "技术培训记录"),
            ("eightd", "8D 报告"),
        ] {
            let mut report: ServiceReportExport = serde_json::from_value(serde_json::json!({
                "title": "现场报告",
                "template": template,
                "info": [["客户 / 现场", "一号线"], ["软件版本", ""]],
                "sections": [
                    {"title": "处理措施", "body": "紧固端子"},
                    {"title": "更换备件", "table": {"columns": ["名称", "数量"], "rows": [["风扇<b>", "2"], ["缺一格"]]}}
                ],
                "signers": ["服务工程师"]
            }))
            .unwrap();
            report.report_date = "2026-11-28".to_owned();
            let docx = crate::support::openxml::build_report_docx(&report);
            let docx = String::from_utf8_lossy(&docx);
            for output in [&report.render_html(), &report.render_markdown(), &*docx] {
                for text in [name, "2026", "一号线", "紧固端子", "更换备件", "缺一格", "服务工程师"] {
                    assert!(output.contains(text), "{template} 缺少 {text}");
                }
                assert!(!output.contains("风扇<b>"));
            }
            report.signers.clear();
            assert!(!report.render_html().contains("签字确认"));
        }
    }

    #[test]
    fn unknown_report_templates_have_no_name() {
        let report: ServiceReportExport =
            serde_json::from_value(serde_json::json!({"title": "x", "template": "other"})).unwrap();
        assert!(report.template_name().is_none());
    }
}

fn export_dir(state: &AppState, name: &str) -> Result<std::path::PathBuf, String> {
    let root = state.dir.join("导出");
    plain_entry(&root)?;
    let dir = root.join(name);
    plain_entry(&dir)?;
    Ok(dir)
}

fn export_date(at: &str) -> Result<String, String> {
    let date = at.get(..10).ok_or("导出日期无效")?;
    if date.bytes().enumerate().any(|(i, c)| {
        if i == 4 || i == 7 {
            c != b'-'
        } else {
            !c.is_ascii_digit()
        }
    }) {
        return Err("导出日期无效".into());
    }
    Ok(date.replace('-', ""))
}

fn export_file_stem(date: &str, title: &str) -> String {
    let safe_title: String = title
        .chars()
        .take(64)
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    format!("{date}-{}", safe_title.trim_end_matches(['.', ' ']))
}

/// 用独占创建处理并发导出，同名文件从 -2 编号。
fn write_unique_export(
    dir: &Path,
    stem: &str,
    ext: &str,
    content: &[u8],
) -> Result<std::path::PathBuf, String> {
    use std::io::Write;
    std::fs::create_dir_all(dir).map_err(|_| "创建导出目录失败")?;
    for n in 1.. {
        let name = if n == 1 {
            format!("{stem}.{ext}")
        } else {
            format!("{stem}-{n}.{ext}")
        };
        let path = dir.join(name);
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut file) => {
                if file
                    .write_all(content)
                    .and_then(|_| file.sync_all())
                    .is_ok()
                {
                    return Ok(path);
                }
                drop(file);
                let _ = std::fs::remove_file(&path);
                return Err("写入导出文件失败".into());
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return Err("创建导出文件失败".into()),
        }
    }
    unreachable!()
}

pub fn export_report(
    state: &AppState,
    record_id: Option<i64>,
    mut report: ServiceReportExport,
    format: String,
    exported_at: String,
) -> Result<String, String> {
    if !matches!(format.as_str(), "html" | "md" | "docx") {
        return Err("不支持的服务报告格式".into());
    }
    if report.template_name().is_none() {
        return Err("不支持的服务报告模板".into());
    }
    let date = export_date(&exported_at)?;
    report.report_date = exported_at[..10].to_owned();
    let title = report.title.trim();
    if title.is_empty() {
        return Err("请填写服务报告标题".into());
    }
    let stem = export_file_stem(&date, title);

    let linked_record = if let Some(id) = record_id {
        let db = &state.userdb;
        let record = db
            .get_record(id)
            .map_err(|_| "读取排查记录失败")?
            .ok_or("排查记录已不存在")?;
        report.is_demo |= is_demo(&record);
        Some((id, db))
    } else {
        None
    };

    let content = match format.as_str() {
        "html" => report.render_html().into_bytes(),
        "md" => report.render_markdown().into_bytes(),
        "docx" => crate::support::openxml::build_report_docx(&report),
        _ => unreachable!(),
    };
    if content.is_empty() {
        return Err("报告超过 Word 导出大小限制".into());
    }
    let dir = export_dir(state, "服务报告")?;
    let path = write_unique_export(&dir, &stem, &format, &content)?;
    if let Some((id, db)) = linked_record {
        if db
            .set_setting(&format!("report_exported:{id}"), &exported_at)
            .is_err()
        {
            let _ = std::fs::remove_file(&path);
            return Err("保存报告导出记录失败".into());
        }
    }
    Ok(path.to_string_lossy().into_owned())
}

#[derive(Deserialize)]
pub struct PptExportRequest {
    pub(crate) title: String,
    pub(crate) theme: String,
    pub(crate) is_demo: bool,
    pub(crate) slides: Vec<PptSlideDto>,
}

pub fn export_ppt(
    state: &AppState,
    deck: PptExportRequest,
    format: String,
    exported_at: String,
) -> Result<String, String> {
    if !matches!(format.as_str(), "pptx" | "html") {
        return Err("不支持的演示文稿格式".into());
    }
    if !matches!(deck.theme.as_str(), "cobalt" | "dark" | "paper") {
        return Err("不支持的演示文稿主题".into());
    }
    if deck.title.trim().is_empty() {
        return Err("请填写演示文稿标题".into());
    }
    if deck.slides.is_empty() {
        return Err("演示文稿至少需要一页".into());
    }
    let stem = export_file_stem(&export_date(&exported_at)?, deck.title.trim());
    let content = match format.as_str() {
        "pptx" => crate::support::openxml::build_slides_pptx(&deck),
        "html" => crate::support::openxml::render_slides_html(&deck).into_bytes(),
        _ => unreachable!(),
    };
    if content.is_empty() {
        return Err("演示文稿超过 PowerPoint 导出大小限制".into());
    }
    let dir = export_dir(state, "演示文稿")?;
    let path = write_unique_export(&dir, &stem, &format, &content)?;
    Ok(path.to_string_lossy().into_owned())
}

pub fn reveal_export_file(state: &AppState, path: String) -> Result<(), String> {
    let root = state.dir.join("导出");
    if !Path::new(&path).starts_with(&root) {
        return Err("请选择当前项目导出目录中的文件".into());
    }
    super::local_path(Path::new(&path))?;
    plain_entry(&root)?;
    let root = root.canonicalize().map_err(|_| "导出目录不存在")?;
    let path = Path::new(&path)
        .canonicalize()
        .map_err(|_| "导出文件不存在")?;
    if !path.starts_with(&root) || !path.is_file() {
        return Err("请选择技术支持平台导出目录中的文件".into());
    }
    #[cfg(windows)]
    {
        let path = path.to_string_lossy();
        let shell_path = if let Some(unc) = path.strip_prefix(r"\\?\UNC\") {
            format!(r"\\{unc}")
        } else {
            path.strip_prefix(r"\\?\").unwrap_or(&path).to_string()
        };
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer.exe")
            .raw_arg(format!(r#"/select,"{shell_path}""#))
            .spawn()
            .map_err(|_| "打开文件所在位置失败")?;
        Ok(())
    }
    #[cfg(not(windows))]
    Err("当前系统不支持定位导出文件".into())
}

pub fn analytics_report(
    state: &AppState,
    range: String,
    now: String,
) -> Result<tskb_core::AnalyticsReport, String> {
    let db = &state.userdb;
    db.analytics_report(&range, &now).map_err(|err| match err {
        tskb_core::UserDbError::InvalidInput(message) => message,
        _ => "读取复盘统计失败".into(),
    })
}

fn csv_row(out: &mut String, columns: &[&str]) {
    for (index, col) in columns.iter().enumerate() {
        if index != 0 {
            out.push(',');
        }
        out.push('"');
        // Excel 会将带公式前缀的文本解释为表达式，即使该字段有 CSV 引号。
        if col.trim_start().starts_with(['=', '+', '-', '@']) || col.starts_with(['\t', '\r', '\n'])
        {
            out.push('\'');
        }
        out.push_str(&col.replace('"', "\"\""));
        out.push('"');
    }
    out.push_str("\r\n");
}

fn analytics_csv(report: &tskb_core::AnalyticsReport, range: &str, now: &str) -> String {
    let mut csv = String::from("\u{FEFF}");
    csv_row(&mut csv, &["概览指标", "数值"]);
    csv_row(&mut csv, &["时间范围", range]);
    csv_row(&mut csv, &["统计截至", now]);
    let o = &report.overview;
    for (label, value) in [
        ("排查次数", o.total_troubleshoots),
        ("本地检索", o.retrieval_troubleshoots),
        ("已评价", o.rated_count),
        ("有用", o.up_count),
        ("没用", o.down_count),
        ("待确认记录", o.pending_confirm_records),
        ("案例草稿", o.case_drafts_count),
        ("已导出待审案例记录", o.case_exported_count),
        ("已导出服务报告记录", o.report_exported_count),
        ("项目数", o.projects_count),
        ("会话数", o.sessions_count),
        ("演示包记录", o.demo_record_count),
    ] {
        csv_row(&mut csv, &[label, &value.to_string()]);
    }
    if o.demo_record_count != 0 {
        csv_row(
            &mut csv,
            &[
                "演示数据提示",
                &format!("包含 {} 条演示包记录", o.demo_record_count),
            ],
        );
    }
    csv.push_str("\r\n");
    csv_row(&mut csv, &["每日趋势"]);
    csv_row(&mut csv, &["日期", "排查次数", "有用", "没用"]);
    for day in &report.daily_trend {
        csv_row(
            &mut csv,
            &[
                &day.date,
                &day.total.to_string(),
                &day.up_count.to_string(),
                &day.down_count.to_string(),
            ],
        );
    }
    csv.push_str("\r\n");
    csv_row(&mut csv, &["高频故障码 Top 10"]);
    csv_row(&mut csv, &["故障码", "次数", "有用", "没用"]);
    for code in &report.top_fault_codes {
        csv_row(
            &mut csv,
            &[
                &code.code,
                &code.count.to_string(),
                &code.up_count.to_string(),
                &code.down_count.to_string(),
            ],
        );
    }
    csv.push_str("\r\n");
    csv_row(&mut csv, &["待复盘列表"]);
    csv_row(
        &mut csv,
        &[
            "日期",
            "记录编号",
            "会话编号",
            "故障码",
            "故障现象",
            "评价",
            "待确认",
            "演示",
        ],
    );
    for item in &report.review_items {
        let rating = match item.rating.as_deref() {
            Some("up") => "有用",
            Some("down") => "没用",
            _ => "",
        };
        csv_row(
            &mut csv,
            &[
                &item.created_at,
                &item.record_id.to_string(),
                &item.session_id.map(|id| id.to_string()).unwrap_or_default(),
                item.fault_code.as_deref().unwrap_or(""),
                &item.symptom,
                rating,
                if item.needs_confirmation { "是" } else { "" },
                if item.is_demo { "演示" } else { "" },
            ],
        );
    }
    csv
}

pub fn export_analytics_csv(
    state: &AppState,
    range: String,
    now: String,
    exported_at: String,
) -> Result<String, String> {
    let date = export_date(&exported_at)?;
    let csv = analytics_csv(
        &analytics_report(state, range.clone(), now.clone())?,
        &range,
        &now,
    );
    let dir = export_dir(state, "统计报表")?;
    let path = write_unique_export(
        &dir,
        &format!("统计报表-{date}-{range}"),
        "csv",
        csv.as_bytes(),
    )?;
    Ok(path.to_string_lossy().into_owned())
}

// ---- T40 项目、会话与会话轮（D15 / 用户数据库第 2 版） ----

/// 会话里"排查故障"一轮的结果
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionTroubleshootResponse {
    pub turn: SessionTurn,
    pub record_id: i64,
    pub result: RetrievalResult,
}

/// 会话里"查资料"一轮的结果（不写排查记录）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionLookupResponse {
    pub turn: SessionTurn,
    pub hits: Vec<ChunkHit>,
}

/// 列出全部项目（按 updated_at 倒序，附带会话数）
pub fn list_projects(state: &AppState) -> Result<Vec<Project>, String> {
    state.userdb.list_projects().map_err(|e| e.to_string())
}

/// 新建项目
pub fn create_project(
    state: &AppState,
    name: String,
    model: Option<String>,
    load_type: Option<String>,
    site: Option<String>,
    notes: Option<String>,
    created_at: String,
) -> Result<Project, String> {
    let userdb = &state.userdb;
    userdb
        .create_project(
            &name,
            model.as_deref(),
            load_type.as_deref(),
            site.as_deref(),
            notes.as_deref(),
            &created_at,
        )
        .map_err(|e| e.to_string())
}

/// 更新项目（名称、默认型号、默认负载类型、客户 / 现场、备注）
#[allow(clippy::too_many_arguments)]
pub fn update_project(
    state: &AppState,
    id: i64,
    name: String,
    model: Option<String>,
    load_type: Option<String>,
    site: Option<String>,
    notes: Option<String>,
    updated_at: String,
) -> Result<Project, String> {
    let userdb = &state.userdb;
    userdb
        .update_project(
            id,
            &name,
            model.as_deref(),
            load_type.as_deref(),
            site.as_deref(),
            notes.as_deref(),
            &updated_at,
        )
        .map_err(|e| e.to_string())
}

/// 删除项目：会话不删，只是移出项目；项目不存在时返回 false
pub fn delete_project(state: &AppState, id: i64) -> Result<bool, String> {
    let userdb = &state.userdb;
    userdb.delete_project(id).map_err(|e| e.to_string())
}

/// 列出会话（按 updated_at 倒序）；project_id 为 null 时列出全部
pub fn list_sessions(
    state: &AppState,
    project_id: Option<i64>,
    limit: u32,
) -> Result<Vec<SessionSummary>, String> {
    state
        .userdb
        .list_sessions(project_id, limit as usize)
        .map_err(|e| e.to_string())
}

/// 读取会话详情（摘要 + 全部轮）；会话不存在时返回 null
pub fn get_session(state: &AppState, id: i64) -> Result<Option<SessionDetail>, String> {
    state.userdb.get_session(id).map_err(|e| e.to_string())
}

/// 新建会话
pub fn create_session(
    state: &AppState,
    kind: SessionKind,
    project_id: Option<i64>,
    title: String,
    created_at: String,
) -> Result<SessionSummary, String> {
    let userdb = &state.userdb;
    userdb
        .create_session(kind, project_id, &title, &created_at)
        .map_err(|e| e.to_string())
}

/// 重命名会话（不改动 updated_at，排序不变）
pub fn rename_session(state: &AppState, id: i64, title: String) -> Result<(), String> {
    let userdb = &state.userdb;
    userdb.rename_session(id, &title).map_err(|e| e.to_string())
}

/// 把会话移动到项目（project_id 为 null 表示移出项目）
pub fn move_session(state: &AppState, id: i64, project_id: Option<i64>) -> Result<(), String> {
    let userdb = &state.userdb;
    userdb
        .move_session(id, project_id)
        .map_err(|e| e.to_string())
}

/// 删除会话：连同它的全部轮、这些轮指向的排查记录和案例草稿；会话不存在时返回 false
pub fn delete_session(state: &AppState, id: i64) -> Result<bool, String> {
    let userdb = &state.userdb;
    userdb.delete_session(id).map_err(|e| e.to_string())
}

/// 会话里的一轮排查故障：先按现有逻辑检索并写排查记录，再把它记进会话
pub fn session_troubleshoot(
    state: &AppState,
    session_id: i64,
    mut req: TroubleshootRequest,
    created_at: String,
    search_symptom: Option<String>,
) -> Result<SessionTroubleshootResponse, String> {
    let scope = state
        .userdb
        .ticket_scope(session_id)
        .map_err(|e| e.to_string())?;
    let lookup = match scope {
        None => Lookup::Ordinary,
        Some(scope) => {
            let bound = state.packs.all().find(|item| {
                let meta = item.pack().meta();
                meta.pack_id == scope.pack_id
                    && meta.pack_version == scope.pack_version
                    && item.sha256() == scope.sha256
            });
            req.model = scope.series;
            if bound.is_some() && (req.model.is_some() || scope.document_id.is_some()) {
                Lookup::Device {
                    query: "",
                    document: scope.document_id,
                    bound,
                }
            } else {
                Lookup::Unverified
            }
        }
    };
    let (result, record) = snapshot(state, req, created_at, lookup, search_symptom)?;
    let (record_id, turn) = state
        .userdb
        .append_troubleshoot(session_id, &record)
        .map_err(|e| e.to_string())?;
    Ok(SessionTroubleshootResponse {
        turn,
        record_id,
        result,
    })
}

/// 会话里的一轮查资料：走资料查找的检索，结果存进这一轮，不写排查记录
#[allow(clippy::too_many_arguments)]
pub fn session_lookup(
    state: &AppState,
    session_id: i64,
    query: String,
    doc_type: Option<String>,
    product_series: Option<String>,
    limit: u32,
    created_at: String,
) -> Result<SessionLookupResponse, String> {
    let hits = search_materials(
        state,
        query.clone(),
        doc_type.clone(),
        product_series.clone(),
        limit,
        None,
    )?;
    let pack = state
        .packs
        .info()
        .expect("search requires an active package")
        .meta;
    let sources: Vec<_> = state.packs.selected().map(LoadedPack::source).collect();

    let params_json = serde_json::json!({
        "doc_type": doc_type,
        "product_series": product_series,
        "pack_id": pack.pack_id,
        "pack_version": pack.pack_version,
        "demo": pack.demo,
        "pack_sources": sources,
    })
    .to_string();
    let payload_json =
        serde_json::to_string(&hits).map_err(|e| format!("序列化检索结果失败: {}", e))?;

    let turn = {
        let userdb = &state.userdb;
        userdb
            .append_turn(
                session_id,
                SessionKind::Lookup,
                None,
                Some(&query),
                Some(&params_json),
                Some(&payload_json),
                &created_at,
            )
            .map_err(|e| e.to_string())?
    };

    Ok(SessionLookupResponse { turn, hits })
}

/// 在"写服务报告"/"整理案例"会话里关联一条排查记录
pub fn session_link_record(
    state: &AppState,
    session_id: i64,
    kind: SessionKind,
    record_id: i64,
    created_at: String,
) -> Result<SessionTurn, String> {
    if kind != SessionKind::Report && kind != SessionKind::Case {
        return Err("kind 只能是 'report' 或 'case'".to_string());
    }
    let userdb = &state.userdb;
    userdb
        .append_turn(
            session_id,
            kind,
            Some(record_id),
            None,
            None,
            None,
            &created_at,
        )
        .map_err(|e| e.to_string())
}

// ---- T48 设置与系统命令 ----
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecentPack {
    path: String,
    title: String,
    pack_id: String,
    pack_version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sha256: Option<String>,
    opened_at: String,
    exists: bool,
}

#[derive(Serialize)]
pub struct AppCounts {
    sessions: usize,
    projects: usize,
    records: i64,
    rated: i64,
    case_drafts: usize,
}
#[derive(Serialize)]
pub struct AppInfo {
    version: String,
    user_data_dir: String,
    userdb_path: String,
    userdb_bytes: u64,
    userdb_schema_version: i32,
    counts: AppCounts,
}

/// Recent packs a project saved before the library was shared.
pub(super) fn read_recent(db: &tskb_core::UserDb) -> Result<Vec<RecentPack>, String> {
    match db.get_setting("pack.recent").map_err(|e| e.to_string())? {
        Some(value) => serde_json::from_str(&value).map_err(|e| format!("解析最近资源包失败: {e}")),
        None => Ok(Vec::new()),
    }
}

pub(super) fn recent_for_restore(
    state: &AppState,
    path: &str,
    pack_id: &str,
    pack_version: &str,
) -> Result<RecentPack, String> {
    SharedLibrary::read(&state.root)?
        .recent
        .into_iter()
        .find(|item| {
            item.path.eq_ignore_ascii_case(path)
                && item.pack_id == pack_id
                && item.pack_version == pack_version
        })
        .ok_or_else(|| "最近打开记录已变更，请刷新后选择版本".into())
}

impl RecentPack {
    pub(super) fn opened(path: &str, info: &PackMetaDto, sha256: &str) -> Self {
        Self {
            path: path.to_string(),
            title: info.title.clone(),
            pack_id: info.pack_id.clone(),
            pack_version: info.pack_version.clone(),
            sha256: Some(sha256.into()),
            opened_at: now_utc(),
            exists: true,
        }
    }

    pub(super) fn same_path(&self, other: &Self) -> bool {
        self.path.eq_ignore_ascii_case(&other.path)
    }

    pub(super) fn opened_at(&self) -> &str {
        &self.opened_at
    }

    pub(super) fn pack_id(&self) -> &str {
        &self.pack_id
    }

    pub(super) fn verify(&self, pack: &tskb_core::PackMeta, sha256: &str) -> Result<(), String> {
        if self.pack_id != pack.pack_id
            || self.pack_version != pack.pack_version
            || self
                .sha256
                .as_deref()
                .is_some_and(|expected| expected != sha256)
        {
            return Err("此路径中的资料包已变更，请选择原版本文件，或手动添加现有版本".into());
        }
        Ok(())
    }
}

// UTC 时间，保持可排序且可供界面解析。
fn now_utc() -> String {
    let seconds = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    let days = seconds / 86400;
    let z = days + 719468;
    let era = z / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let mut year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = mp + if mp < 10 { 3 } else { -9 };
    if month <= 2 {
        year += 1;
    }
    let rem = seconds % 86400;
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

pub fn get_settings(
    state: &AppState,
    prefix: String,
) -> Result<std::collections::HashMap<String, String>, String> {
    let db = &state.userdb;
    Ok(db
        .list_settings_by_prefix(&prefix)
        .map_err(|e| e.to_string())?
        .into_iter()
        .filter(|(key, _)| !key.starts_with("ai."))
        .collect())
}
pub fn set_setting(state: &AppState, key: String, value: String) -> Result<(), String> {
    if let Some(raw) = key.strip_prefix(SITE_DEVICES_KEY_PREFIX) {
        let id = raw
            .parse::<i64>()
            .ok()
            .filter(|id| *id > 0 && id.to_string() == raw)
            .ok_or("设备台账项目编号无效")?;
        let db = &state.userdb;
        return db.set_site_devices(id, &value).map_err(|e| e.to_string());
    }
    let checklist_record = if let Some(raw) = key.strip_prefix("checklist:") {
        let id = raw
            .parse::<i64>()
            .ok()
            .filter(|id| *id > 0 && id.to_string() == raw)
            .ok_or("排查清单记录编号无效")?;
        if value.len() > 32 * 1024 || serde_json::from_str::<serde_json::Value>(&value).is_err() {
            return Err("排查清单必须是 32 KB 以内的合法 JSON".into());
        }
        Some(id)
    } else {
        if !key.starts_with("ui.") && !key.starts_with("session.") {
            return Err("设置键不受支持".into());
        }
        None
    };
    let db = &state.userdb;
    if let Some(id) = checklist_record {
        if db
            .get_record(id)
            .map_err(|_| "读取清单关联记录失败")?
            .is_none()
        {
            return Err("清单关联的排查记录已不存在".into());
        }
    }
    db.set_setting(&key, &value).map_err(|e| e.to_string())
}
pub fn app_info(state: &AppState) -> Result<AppInfo, String> {
    let dir = &state.dir;
    let path = dir.join("userdata.db");
    let db = &state.userdb;
    let stats = db.usage_stats("").map_err(|e| e.to_string())?;
    Ok(AppInfo {
        version: env!("CARGO_PKG_VERSION").into(),
        user_data_dir: dir.to_string_lossy().into_owned(),
        userdb_path: path.to_string_lossy().into_owned(),
        userdb_bytes: std::fs::metadata(&path).map_err(|e| e.to_string())?.len(),
        userdb_schema_version: tskb_core::userdb::USERDB_SCHEMA_VERSION,
        counts: AppCounts {
            sessions: db
                .list_sessions(None, i64::MAX as usize)
                .map_err(|e| e.to_string())?
                .len(),
            projects: db.list_projects().map_err(|e| e.to_string())?.len(),
            records: stats.records_in_period,
            rated: stats.rated,
            case_drafts: db
                .list_settings_by_prefix(CASE_DRAFT_KEY_PREFIX)
                .map_err(|e| e.to_string())?
                .len(),
        },
    })
}
pub fn list_recent_packs(state: &AppState) -> Result<Vec<RecentPack>, String> {
    let mut recent = SharedLibrary::read(&state.root)?.recent;
    for item in &mut recent {
        item.exists = pack_path(Path::new(&item.path)).is_ok();
    }
    Ok(recent)
}
pub fn remove_recent_pack(state: &AppState, path: String) -> Result<(), String> {
    let mut shared = SharedLibrary::read(&state.root)?;
    shared
        .recent
        .retain(|item| !item.path.eq_ignore_ascii_case(&path));
    shared.write(&state.root)
}
pub fn open_data_dir(state: &AppState) -> Result<(), String> {
    let dir = &state.dir;
    std::process::Command::new("explorer")
        .arg(dir)
        .spawn()
        .map_err(|e| format!("打开数据文件夹失败: {e}"))?;
    Ok(())
}
#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct PptSlideDto {
    pub layout: String,
    pub title: String,
    pub subtitle: String,
    pub meta: String,
    pub bullets: Vec<String>,
}

impl PptSlideDto {
    pub fn layout_name(&self) -> &'static str {
        match self.layout.as_str() {
            "cover" => "cover",
            "metrics" => "metrics",
            "compare" => "compare",
            "section" => "section",
            "table" => "table",
            "chart" => "chart",
            "steps" => "steps",
            _ => "bullets",
        }
    }
}

pub fn workbench_stats(state: &AppState, now: String) -> Result<tskb_core::WorkbenchStats, String> {
    state
        .userdb
        .workbench_stats(&now)
        .map_err(|_| "统计读取失败".into())
}
