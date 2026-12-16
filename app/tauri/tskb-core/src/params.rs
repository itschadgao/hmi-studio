//! 功能参数表查询（v3，D23）
//!
//! v3 资源包把参数表按格子还原成 `kind = 'param'` 的段落，并额外写一行 `params` 表
//! （见 `docs/TSKB_FORMAT.md` 第 2、8 节）。本模块提供：
//!
//! - `Pack::lookup_parameter`：按参数号精确查（`code_norm` 相等）
//! - `Pack::list_parameters`：按文档 / 参数组列出
//! - `extract_param_codes`：从自由文本里找出参数号，供检索时把参数段排在最前
//!
//! v1、v2 资源包没有 `params` 表，所有查询都返回空列表，不报错（第 5 节兼容性）。

use std::collections::HashMap;

use rusqlite::types::Value;
use rusqlite::{OptionalExtension, Row};

use crate::error::PackError;
use crate::pack::Pack;
use crate::search::{ChunkHit, ContextChunk};
use crate::tokenizer::{is_exact_identifier, normalize_code};

/// 按文档 / 参数组列出参数时的单次上限
pub const MAX_LIST_PARAMETERS: usize = 500;

/// 参数命中结果：`params` 表全部字段 + 文档标题（用于显示出处）
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct ParamHit {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pack_source: Option<crate::pack::PackSource>,
    /// params.id
    pub id: i64,
    /// 对应的段落 ID（chunks.id）
    pub chunk_id: i64,
    /// 所属文档
    pub document_id: i64,
    /// 产品系列
    pub product_series: String,
    /// 功能码原样，例如 "P01.02"
    pub code: String,
    /// 规范化后的功能码，例如 "p0102"
    pub code_norm: String,
    /// 参数名称（跨行已拼回）
    pub name: String,
    /// 缺省值原样
    pub default_value: Option<String>,
    /// 更改列原样（◎ / ○ / ● 等）
    pub change_mark: Option<String>,
    /// 说明里"设定范围：……"那一句（原样）
    pub setting_range: Option<String>,
    /// 参数详细说明全文（不含设定范围那句）
    pub description: String,
    /// 所属参数组，例如 "P01组 起停控制组"
    pub group_name: Option<String>,
    /// 这一格是否有示意图
    pub has_figure: bool,
    /// PDF 实际页序
    pub page: Option<i64>,
    /// 手册上印的页码
    pub print_page: Option<i64>,
    /// 文档标题（出处）；文档不存在时为 None
    pub document_title: Option<String>,
}

/// params 表的 15 个字段（顺序固定，`read_param` 依赖这个顺序）
const PARAM_COLUMNS: &str = "p.id, p.chunk_id, p.document_id, p.product_series, p.code, \
     p.code_norm, p.name, p.default_value, p.change_mark, p.setting_range, p.description, \
     p.group_name, p.has_figure, p.page, p.print_page";

/// 从查询结果里读出一行 ParamHit
///
/// `base` 是 params 字段的起始列号，文档标题固定在 `base + 15` 列。
fn read_param(row: &Row<'_>, base: usize) -> rusqlite::Result<ParamHit> {
    let has_figure: i64 = row.get(base + 12)?;
    Ok(ParamHit {
        pack_source: None,
        id: row.get(base)?,
        chunk_id: row.get(base + 1)?,
        document_id: row.get(base + 2)?,
        product_series: row.get(base + 3)?,
        code: row.get(base + 4)?,
        code_norm: row.get(base + 5)?,
        name: row.get(base + 6)?,
        default_value: row.get(base + 7)?,
        change_mark: row.get(base + 8)?,
        setting_range: row.get(base + 9)?,
        description: row.get(base + 10)?,
        group_name: row.get(base + 11)?,
        has_figure: has_figure != 0,
        page: row.get(base + 13)?,
        print_page: row.get(base + 14)?,
        document_title: row.get(base + 15)?,
    })
}

/// 判断一个规范化后的字符串是否"看起来像参数号"
///
/// 形式：1–3 个 ASCII 字母开头，后面 3–6 位数字（`P01.02` → `p0102`、`p0102` → `p0102`、
/// `P0.01` → `p001`）。判断比较宽松，误判不会出错——查不到 `params` 行时不影响检索结果。
fn looks_like_param_code(norm: &str) -> bool {
    if norm.is_empty() {
        return false;
    }
    let letters = norm.chars().take_while(|c| c.is_ascii_alphabetic()).count();
    if letters == 0 || letters > 3 {
        return false;
    }
    let digits = norm.len() - letters;
    (3..=6).contains(&digits) && norm.chars().skip(letters).all(|c| c.is_ascii_digit())
}

/// 冲刷一个候选片段：规范化后像参数号就推进结果（去重）
fn flush_candidate(buf: &mut String, out: &mut Vec<String>) {
    if buf.is_empty() {
        return;
    }
    let norm = normalize_code(buf);
    buf.clear();
    if looks_like_param_code(&norm) && !out.iter().any(|c| c == &norm) {
        out.push(norm);
    }
}

/// 从自由文本里找出可能的参数号，返回规范化后的候选（已去重，保持出现顺序）
///
/// 例："P01.02 起动不了" → `["p0102"]`；"p0102 和 P00.03" → `["p0102", "p0003"]`。
/// 候选只是线索，最终是否命中由 `params.code_norm` 决定。
pub fn extract_param_codes(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut buf = String::new();
    for ch in text.chars() {
        // 字母数字、小数点、全角字符（全角字母数字和全角句点都先留着，交给 normalize_code）；
        // 其余字符（含空格、全角空格）只起分隔作用
        let keep =
            ch.is_ascii_alphanumeric() || ch == '.' || ('\u{FF01}'..='\u{FF5E}').contains(&ch);
        if keep {
            buf.push(ch);
        } else {
            flush_candidate(&mut buf, &mut out);
        }
    }
    flush_candidate(&mut buf, &mut out);
    out
}

impl Pack {
    /// 资源包里是否有 `params` 表（v1、v2 没有）
    pub(crate) fn has_params_table(&self) -> Result<bool, PackError> {
        let found: Option<i64> = self
            .conn
            .query_row(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'params'",
                [],
                |row| row.get(0),
            )
            .optional()?;
        Ok(found.is_some())
    }

    /// 按参数号精确查（`normalize_code(code)` 与 `params.code_norm` 相等）
    ///
    /// - 参数号规范化后为空（空串、纯标点等）时返回空列表。
    /// - `product_series` 为 `Some` 时按它过滤。
    /// - 没有 `params` 表（v1 / v2 包）时返回空列表，不报错。
    /// - 按文档 ID、段落在文档内的顺序排序。
    pub fn lookup_parameter(
        &self,
        code: &str,
        product_series: Option<&str>,
    ) -> Result<Vec<ParamHit>, PackError> {
        let norm = normalize_code(code);
        if norm.is_empty() || !self.has_params_table()? {
            return Ok(Vec::new());
        }

        let sql = format!(
            "SELECT {PARAM_COLUMNS}, d.title \
             FROM params p \
             JOIN chunks c ON c.id = p.chunk_id \
             LEFT JOIN documents d ON d.id = p.document_id \
             WHERE p.code_norm = ?1 AND (?2 IS NULL OR p.product_series = ?2) \
             ORDER BY p.document_id ASC, c.ordinal ASC"
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params![norm, product_series], |row| {
            read_param(row, 0)
        })?;

        let mut hits = Vec::new();
        for row in rows {
            hits.push(row?);
        }
        Ok(hits)
    }

    /// 按文档 / 参数组列出参数（按段落在文档内的顺序，最多 `MAX_LIST_PARAMETERS` 条）
    ///
    /// `group_name` 为 `Some` 时只列该参数组。没有 `params` 表时返回空列表，不报错。
    pub fn list_parameters(
        &self,
        document_id: i64,
        group_name: Option<&str>,
    ) -> Result<Vec<ParamHit>, PackError> {
        if !self.has_params_table()? {
            return Ok(Vec::new());
        }

        let sql = format!(
            "SELECT {PARAM_COLUMNS}, d.title \
             FROM params p \
             JOIN chunks c ON c.id = p.chunk_id \
             LEFT JOIN documents d ON d.id = p.document_id \
             WHERE p.document_id = ?1 AND (?2 IS NULL OR p.group_name = ?2) \
             ORDER BY c.ordinal ASC \
             LIMIT ?3"
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(
            rusqlite::params![document_id, group_name, MAX_LIST_PARAMETERS as i64],
            |row| read_param(row, 0),
        )?;

        let mut hits = Vec::new();
        for row in rows {
            hits.push(row?);
        }
        Ok(hits)
    }

    /// 按 chunk_id 批量取出参数行，供检索结果 / 段落浏览补上结构化参数
    pub(crate) fn params_by_chunk_ids(
        &self,
        chunk_ids: &[i64],
    ) -> Result<HashMap<i64, ParamHit>, PackError> {
        let mut map = HashMap::new();
        if chunk_ids.is_empty() || !self.has_params_table()? {
            return Ok(map);
        }

        let placeholders = vec!["?"; chunk_ids.len()].join(", ");
        let sql = format!(
            "SELECT {PARAM_COLUMNS}, d.title \
             FROM params p \
             LEFT JOIN documents d ON d.id = p.document_id \
             WHERE p.chunk_id IN ({placeholders})"
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let values: Vec<Value> = chunk_ids.iter().map(|id| Value::Integer(*id)).collect();
        let rows = stmt.query_map(rusqlite::params_from_iter(values.iter()), |row| {
            read_param(row, 0)
        })?;

        for row in rows {
            let hit = row?;
            map.insert(hit.chunk_id, hit);
        }
        Ok(map)
    }

    /// 给检索结果补上结构化参数：`kind = 'param'` 的段落附带 `ParamHit`
    pub(crate) fn attach_params_to_hits(&self, hits: &mut [ChunkHit]) -> Result<(), PackError> {
        let ids: Vec<i64> = hits
            .iter()
            .filter(|h| h.kind == "param" && h.param.is_none())
            .map(|h| h.chunk_id)
            .collect();
        if ids.is_empty() {
            return Ok(());
        }

        let mut map = self.params_by_chunk_ids(&ids)?;
        for hit in hits.iter_mut() {
            if hit.kind == "param" && hit.param.is_none() {
                hit.param = map.remove(&hit.chunk_id);
            }
        }
        Ok(())
    }

    /// 给段落浏览结果补上结构化参数（`chunk_context`、`document_chunks` 用）
    pub(crate) fn attach_params_to_context(
        &self,
        chunks: &mut [ContextChunk],
    ) -> Result<(), PackError> {
        let ids: Vec<i64> = chunks
            .iter()
            .filter(|c| c.kind == "param" && c.param.is_none())
            .map(|c| c.chunk_id)
            .collect();
        if ids.is_empty() {
            return Ok(());
        }

        let mut map = self.params_by_chunk_ids(&ids)?;
        for chunk in chunks.iter_mut() {
            if chunk.kind == "param" && chunk.param.is_none() {
                chunk.param = map.remove(&chunk.chunk_id);
            }
        }
        Ok(())
    }

    /// 检索时"参数号优先"：把查询里出现的参数号对应的段落取出来
    ///
    /// 没有 `params` 表、查询里没有参数号、或参数号查不到时返回空列表。
    pub(crate) fn param_chunk_hits(
        &self,
        query: &str,
        limit: usize,
        series: Option<&str>,
        document_id: Option<i64>,
        doc_type: Option<&str>,
    ) -> Result<Vec<ChunkHit>, PackError> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let mut codes = extract_param_codes(query);
        if is_exact_identifier(query) {
            let complete = normalize_code(query);
            codes.retain(|code| *code == complete);
        }
        if codes.is_empty() || !self.has_params_table()? {
            return Ok(Vec::new());
        }

        let placeholders = vec!["?"; codes.len()].join(", ");
        let sql = format!(
            "SELECT c.id, d.title, d.doc_type, d.doc_version, d.source_class, c.section, \
                    c.page_start, c.page_end, c.print_page_start, c.print_page_end, \
                    c.kind, c.text, d.id, d.product_series, \
                    {PARAM_COLUMNS}, d.title \
             FROM params p \
             JOIN chunks c ON c.id = p.chunk_id \
             JOIN documents d ON d.id = c.document_id \
             WHERE (?1 IS NULL OR (p.product_series = ?1 AND d.product_series = ?1)) \
               AND (?2 IS NULL OR (p.document_id = ?2 AND d.id = ?2)) \
               AND (?3 IS NULL OR d.doc_type = ?3) \
               AND p.code_norm IN ({placeholders}) \
             ORDER BY p.document_id ASC, c.ordinal ASC \
             LIMIT ?"
        );
        let mut stmt = self.conn.prepare(&sql)?;

        let mut values = vec![
            Value::from(series.map(str::to_string)),
            Value::from(document_id),
            Value::from(doc_type.map(str::to_string)),
        ];
        values.extend(codes.into_iter().map(Value::Text));
        values.push(Value::Integer(limit as i64));

        let rows = stmt.query_map(rusqlite::params_from_iter(values.iter()), |row| {
            let param = read_param(row, 14)?;
            Ok(ChunkHit {
                pack_source: None,
                chunk_id: row.get(0)?,
                document_title: row.get(1)?,
                doc_type: row.get(2)?,
                doc_version: row.get(3)?,
                source_class: row.get(4)?,
                section: row.get(5)?,
                page_start: row.get(6)?,
                page_end: row.get(7)?,
                print_page_start: row.get(8)?,
                print_page_end: row.get(9)?,
                kind: row.get(10)?,
                text: row.get(11)?,
                // 参数命中的分数只用于把"参数号优先"的段落排在最前，界面上不显示分数
                score: crate::search::PARAM_PRIORITY_SCORE,
                document_id: row.get(12)?,
                product_series: row.get(13)?,
                param: Some(param),
            })
        })?;

        let mut hits = Vec::new();
        for row in rows {
            hits.push(row?);
        }
        Ok(hits)
    }
}

impl Pack {
    /// 参数精确命中与区间命中合并；原 lookup_parameter 的精确查询行为保持不变。
    pub fn lookup_parameter_with_ranges(
        &self,
        code: &str,
        series: Option<&str>,
    ) -> Result<Vec<ParamHit>, PackError> {
        let mut hits = self.lookup_parameter(code, series)?;
        if !self.has_params_table()? {
            return Ok(hits);
        }
        let norm = normalize_code(code);
        let sql = format!("SELECT {PARAM_COLUMNS}, d.title FROM params p LEFT JOIN documents d ON d.id=p.document_id WHERE (?1 IS NULL OR p.product_series=?1) ORDER BY p.document_id,p.id");
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map([series], |row| read_param(row, 0))?;
        for row in rows {
            let hit = row?;
            let parts: Vec<&str> = hit.code.split(['~', '～', '–', '—']).collect();
            if parts.len() != 2 {
                continue;
            }
            let lo = normalize_code(parts[0]);
            let hi = normalize_code(parts[1]);
            let prefix = |s: &str| {
                s.chars()
                    .take_while(|c| c.is_ascii_alphabetic())
                    .collect::<String>()
            };
            if norm.len() == lo.len()
                && lo.len() == hi.len()
                && prefix(&norm) == prefix(&lo)
                && prefix(&lo) == prefix(&hi)
                && lo <= norm
                && norm <= hi
                && !hits.iter().any(|h| h.id == hit.id)
            {
                hits.push(hit);
            }
        }
        Ok(hits)
    }
}
