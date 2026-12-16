//! 检索组合模块：故障码匹配 + 相关资料 + 相似案例
//!
//! 面向检索版问答页，将排查请求的检索结果组织为故障码、资料、案例三部分，
//! 只返回资源包原文，不做生成或改写（D6 决策）。

use std::collections::HashSet;

/// 固定安全提示语句
pub const FIXED_SAFETY_NOTICE: &str =
    "涉及参数修改、带电操作和设备安全的步骤，必须由工程师现场确认后执行。";

/// 故障排查请求输入
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct TroubleshootRequest {
    /// 产品型号
    pub model: Option<String>,
    /// 故障代码
    pub fault_code: Option<String>,
    /// 负载类型（风机水泵 / 传送带 / 提升起重 / 其他）
    pub load_type: Option<String>,
    /// 现象描述
    pub symptom: String,
}
use crate::error::PackError;
use crate::pack::Pack;
use crate::search::{ChunkHit, FaultCodeHit, SearchScope};
use crate::tokenizer::{is_compound_identifier, is_exact_identifier};

fn exact_query(req: &TroubleshootRequest) -> Option<&str> {
    let fault = req.fault_code.as_deref().unwrap_or_default().trim();
    let symptom = req.symptom.trim();
    if is_compound_identifier(fault) || (symptom.is_empty() && is_exact_identifier(fault)) {
        Some(fault)
    } else {
        is_exact_identifier(symptom).then_some(symptom)
    }
}

/// 相似历史案例匹配结果（带案例结构化字段）
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct CaseHit {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pack_source: Option<crate::pack::PackSource>,
    /// 案例表 ID
    pub case_id: i64,
    /// 案例标题
    pub title: String,
    /// 适用产品系列
    pub product_series: Option<String>,
    /// 适用产品型号
    pub model: Option<String>,
    /// 故障代码
    pub fault_code: Option<String>,
    /// 负载类型（风机水泵 / 传送带 / 提升起重 / 其他）
    pub load_type: Option<String>,
    /// 故障现象描述
    pub symptom: Option<String>,
    /// 根本原因分析
    pub root_cause: Option<String>,
    /// 解决措施 / 排查方案
    pub resolution: Option<String>,
    /// 相关度得分（来自命中段落的 score）
    pub score: f64,
}

/// 检索组合返回结果
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct RetrievalResult {
    /// 实际用于全文检索的查询文本
    pub query: String,
    /// 命中的故障码列表
    pub fault_codes: Vec<FaultCodeHit>,
    /// 相关技术资料列表（不含 doc_type = "case"）
    pub materials: Vec<ChunkHit>,
    /// 相似历史案例列表
    pub similar_cases: Vec<CaseHit>,
    /// 固定安全提示语句
    pub safety_notice: String,
    /// 三个列表都为空时为 true
    pub no_material: bool,
}

/// 故障排查优先按完整故障子码、技术编号或指令查询。
/// 自然语言句子优先核对现象原文，再结合型号和故障码补充模糊查找。
/// 故障码表、资料原文和相似案例分别留存。
pub fn retrieve(
    pack: &Pack,
    req: &TroubleshootRequest,
    max_materials: usize,
    max_cases: usize,
) -> Result<RetrievalResult, PackError> {
    if let Some(exact) = exact_query(req) {
        return retrieve_query(
            pack,
            req,
            exact.into(),
            exact,
            SearchScope::default(),
            max_materials,
            max_cases,
        );
    }
    // 1. 组装查询文本（与 prepare 规则保持完全一致）
    let mut query_parts = Vec::new();
    if let Some(code) = &req.fault_code {
        let trimmed = code.trim();
        if !trimmed.is_empty() {
            query_parts.push(trimmed);
        }
    }
    if let Some(model) = &req.model {
        let trimmed = model.trim();
        if !trimmed.is_empty() {
            query_parts.push(trimmed);
        }
    }
    let sym_trimmed = req.symptom.trim();
    if !sym_trimmed.is_empty() {
        query_parts.push(sym_trimmed);
    }
    let query = query_parts.join(" ");
    retrieve_query(
        pack,
        req,
        query,
        sym_trimmed,
        SearchScope::default(),
        max_materials,
        max_cases,
    )
}

/// 设备工单只使用工程师选择的系列和文档。显式查询词独立于工单现象。
pub fn retrieve_device(
    pack: &Pack,
    req: &TroubleshootRequest,
    lookup: &str,
    document_id: Option<i64>,
) -> Result<RetrievalResult, PackError> {
    let series = req.model.as_deref().filter(|s| !s.trim().is_empty());
    let exact = (!lookup.trim().is_empty())
        .then(|| lookup.trim())
        .or_else(|| exact_query(req));
    let query = if let Some(exact) = exact {
        exact.to_owned()
    } else {
        [req.fault_code.as_deref().unwrap_or_default(), &req.symptom]
            .into_iter()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    };
    let preferred = exact.unwrap_or(req.symptom.trim());
    retrieve_query(
        pack,
        req,
        query,
        preferred,
        SearchScope {
            series,
            document: document_id,
            doc_type: None,
        },
        6,
        3,
    )
}

fn retrieve_query(
    pack: &Pack,
    req: &TroubleshootRequest,
    query: String,
    phrase: &str,
    scope: SearchScope<'_>,
    max_materials: usize,
    max_cases: usize,
) -> Result<RetrievalResult, PackError> {
    let SearchScope {
        series,
        document: document_id,
        ..
    } = scope;
    // 2. 故障码匹配
    let mut fault_codes = match &req.fault_code {
        Some(code) if !code.trim().is_empty() => pack.lookup_fault_code(code.trim(), series)?,
        _ => Vec::new(),
    };
    if let Some(id) = document_id {
        fault_codes.retain(|hit| hit.document_id == Some(id));
    }

    // 查询文本为空且无故障码命中时，直接返回空结果（no_material = true）
    if query.is_empty() && fault_codes.is_empty() {
        return Ok(RetrievalResult {
            query,
            fault_codes: Vec::new(),
            materials: Vec::new(),
            similar_cases: Vec::new(),
            safety_notice: FIXED_SAFETY_NOTICE.to_string(),
            no_material: true,
        });
    }

    // 3. 全文检索
    let mut materials = Vec::new();
    let mut similar_cases = Vec::new();

    let search_limit = max_materials.saturating_add(max_cases).saturating_mul(3);
    let chunk_hits = if !query.is_empty() && search_limit > 0 {
        pack.search_filtered(&query, phrase, search_limit, scope)?
    } else {
        Vec::new()
    };

    if !chunk_hits.is_empty() {
        let mut case_stmt = pack.conn.prepare(
            "SELECT cs.id, cs.title, cs.product_series, cs.model, cs.fault_code, \
                    cs.load_type, cs.symptom, cs.root_cause, cs.resolution \
             FROM chunks c \
             JOIN cases cs ON cs.document_id = c.document_id \
             WHERE c.id = ?1",
        )?;
        let mut seen_cases = HashSet::new();

        for chunk in chunk_hits {
            if materials.len() >= max_materials && similar_cases.len() >= max_cases {
                break;
            }

            if chunk.doc_type != "case" {
                // 提示段落不是原文（D13 / D23 8.5）：不进资料依据，也不作出处
                if chunk.kind == "note" {
                    continue;
                }
                if chunk.param.as_ref().is_some_and(|p| {
                    series.is_some_and(|s| p.product_series != s)
                        || document_id.is_some_and(|id| p.document_id != id)
                }) {
                    continue;
                }
                if materials.len() < max_materials {
                    materials.push(chunk);
                }
            } else if similar_cases.len() < max_cases {
                match case_stmt.query_row(rusqlite::params![chunk.chunk_id], |row| {
                    Ok(CaseHit {
                        pack_source: None,
                        case_id: row.get(0)?,
                        title: row.get(1)?,
                        product_series: row.get(2)?,
                        model: row.get(3)?,
                        fault_code: row.get(4)?,
                        load_type: row.get(5)?,
                        symptom: row.get(6)?,
                        root_cause: row.get(7)?,
                        resolution: row.get(8)?,
                        score: chunk.score,
                    })
                }) {
                    Ok(case_hit) => {
                        if series.is_none_or(|s| case_hit.product_series.as_deref() == Some(s))
                            && seen_cases.insert(case_hit.case_id)
                        {
                            similar_cases.push(case_hit);
                        }
                    }
                    Err(rusqlite::Error::QueryReturnedNoRows) => {
                        // 案例文档在 cases 表里找不到记录时跳过（不报错）
                    }
                    Err(e) => return Err(PackError::Sqlite(e)),
                }
            }
        }
    }

    let no_material = fault_codes.is_empty() && materials.is_empty() && similar_cases.is_empty();

    Ok(RetrievalResult {
        query,
        fault_codes,
        materials,
        similar_cases,
        safety_notice: FIXED_SAFETY_NOTICE.to_string(),
        no_material,
    })
}
