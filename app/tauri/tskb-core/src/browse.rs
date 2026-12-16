//! 资源包浏览模块：文档列表、文档目录、段落浏览、故障代码表浏览与资料查找（只读）
//!
//! 本模块的所有查询都只读取当前资源包，不写入任何记录，也不依赖用户数据库。

use rusqlite::OptionalExtension;

use crate::error::PackError;
use crate::pack::Pack;
use crate::search::{ChunkHit, ContextChunk, FaultCodeHit, SearchScope};
use crate::tokenizer::normalize_code;

/// 段落浏览单次最多返回的条数
pub const MAX_DOCUMENT_CHUNKS: usize = 50;

/// 故障代码表浏览单次最多返回的条数
pub const MAX_LIST_FAULT_CODES: usize = 500;

/// 资料查询单次最多返回的条数
pub const MAX_SEARCH_MATERIALS: usize = 50;

/// 文档信息（知识库浏览用）
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct DocumentInfo {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pack_source: Option<crate::pack::PackSource>,
    pub document_id: i64,
    pub title: String,
    pub doc_type: String,
    pub product_series: Option<String>,
    pub doc_version: Option<String>,
    pub source_class: String,
    /// 原文段落数：v3 起 = `text` + `param` + `figure` + `table`；v1 / v2 = `text`
    /// （v1 包没有 kind 列，全部按 text 计）
    pub chunk_count: i64,
    /// kind = 'note' 的段落数（提示段落，不是原文；v1 包一律为 0）
    pub note_count: i64,
    /// kind = 'param' 的段落数（v3 才有，v1 / v2 包一律为 0）
    pub param_count: i64,
    /// kind = 'figure' 的段落数（v3 才有，v1 / v2 包一律为 0）
    pub figure_count: i64,
    /// kind = 'table' 的段落数（v3 才有，v1 / v2 包一律为 0）
    pub table_count: i64,
    /// fault_codes 表中 document_id 指向本文档的条数
    pub fault_code_count: i64,
}

/// 文档目录项：把"连续的相同 section"的段落合并成一项
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct OutlineEntry {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pack_source: Option<crate::pack::PackSource>,
    pub section: Option<String>,
    pub first_ordinal: i64,
    pub last_ordinal: i64,
    pub chunk_count: i64,
    pub page_start: Option<i64>,
    pub page_end: Option<i64>,
    pub print_page_start: Option<i64>,
    pub print_page_end: Option<i64>,
}

impl Pack {
    /// 获取文档的原始文件名，用于匹配本地 PDF。
    pub fn source_file_names(&self) -> Result<Vec<(i64, Option<String>)>, PackError> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, file_name FROM documents ORDER BY id")?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// 列出资源包中的全部文档，按 documents.id 排序
    pub fn list_documents(&self) -> Result<Vec<DocumentInfo>, PackError> {
        let is_v1 = self.meta().format_version == 1;
        let count_cols = if is_v1 {
            // v1 没有 kind 列：段落全部按原文计，其余计数为 0
            "COUNT(c.id) AS chunk_count, 0 AS note_count, 0 AS param_count, \
             0 AS figure_count, 0 AS table_count"
        } else {
            // v2 只有 text / note，所以"原文"等于 text 的数量；v3 起 param / figure / table 也算原文
            "COALESCE(SUM(CASE WHEN c.kind <> 'note' THEN 1 ELSE 0 END), 0) AS chunk_count, \
             COALESCE(SUM(CASE WHEN c.kind = 'note' THEN 1 ELSE 0 END), 0) AS note_count, \
             COALESCE(SUM(CASE WHEN c.kind = 'param' THEN 1 ELSE 0 END), 0) AS param_count, \
             COALESCE(SUM(CASE WHEN c.kind = 'figure' THEN 1 ELSE 0 END), 0) AS figure_count, \
             COALESCE(SUM(CASE WHEN c.kind = 'table' THEN 1 ELSE 0 END), 0) AS table_count"
        };
        let sql = format!(
            "SELECT d.id, d.title, d.doc_type, d.product_series, d.doc_version, d.source_class, \
             {count_cols}, \
             (SELECT COUNT(*) FROM fault_codes fc WHERE fc.document_id = d.id) AS fault_code_count \
             FROM documents d \
             LEFT JOIN chunks c ON c.document_id = d.id \
             GROUP BY d.id \
             ORDER BY d.id ASC"
        );

        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map([], |row| {
            Ok(DocumentInfo {
                pack_source: None,
                document_id: row.get(0)?,
                title: row.get(1)?,
                doc_type: row.get(2)?,
                product_series: row.get(3)?,
                doc_version: row.get(4)?,
                source_class: row.get(5)?,
                chunk_count: row.get(6)?,
                note_count: row.get(7)?,
                param_count: row.get(8)?,
                figure_count: row.get(9)?,
                table_count: row.get(10)?,
                fault_code_count: row.get(11)?,
            })
        })?;

        let mut docs = Vec::new();
        for row in rows {
            docs.push(row?);
        }
        Ok(docs)
    }

    /// 文档目录：按 ordinal 顺序把"连续的相同 section"的段落合并成一项
    ///
    /// 文档不存在时返回 None。合并时 page_start / print_page_start 取组内第一个非空值，
    /// page_end / print_page_end 取组内最后一个非空值。
    pub fn document_outline(
        &self,
        document_id: i64,
    ) -> Result<Option<Vec<OutlineEntry>>, PackError> {
        if !self.document_exists(document_id)? {
            return Ok(None);
        }

        let is_v1 = self.meta().format_version == 1;
        let sql = if is_v1 {
            "SELECT ordinal, section, page_start, page_end \
             FROM chunks \
             WHERE document_id = ?1 \
             ORDER BY ordinal ASC"
        } else {
            "SELECT ordinal, section, page_start, page_end, print_page_start, print_page_end \
             FROM chunks \
             WHERE document_id = ?1 \
             ORDER BY ordinal ASC"
        };

        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt.query_map(rusqlite::params![document_id], |row| {
            if is_v1 {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<i64>>(2)?,
                    row.get::<_, Option<i64>>(3)?,
                    None,
                    None,
                ))
            } else {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<i64>>(2)?,
                    row.get::<_, Option<i64>>(3)?,
                    row.get::<_, Option<i64>>(4)?,
                    row.get::<_, Option<i64>>(5)?,
                ))
            }
        })?;

        let mut entries: Vec<OutlineEntry> = Vec::new();
        for row in rows {
            let (ordinal, section, page_start, page_end, print_page_start, print_page_end) = row?;
            match entries.last_mut() {
                // 与上一段落的 section 相同：合并进同一项
                Some(last) if last.section == section => {
                    last.last_ordinal = ordinal;
                    last.chunk_count += 1;
                    if last.page_start.is_none() {
                        last.page_start = page_start;
                    }
                    if page_end.is_some() {
                        last.page_end = page_end;
                    }
                    if last.print_page_start.is_none() {
                        last.print_page_start = print_page_start;
                    }
                    if print_page_end.is_some() {
                        last.print_page_end = print_page_end;
                    }
                }
                _ => {
                    entries.push(OutlineEntry {
                        pack_source: None,
                        section,
                        first_ordinal: ordinal,
                        last_ordinal: ordinal,
                        chunk_count: 1,
                        page_start,
                        page_end,
                        print_page_start,
                        print_page_end,
                    });
                }
            }
        }
        Ok(Some(entries))
    }

    /// 浏览文档段落：ordinal >= from_ordinal 的段落，按 ordinal 升序，limit 限制在 1..=50
    ///
    /// 文档不存在时返回 None；from_ordinal 超过文档最大 ordinal 时返回空列表。
    /// 返回的段落 `is_target` 一律为 false。
    pub fn document_chunks(
        &self,
        document_id: i64,
        from_ordinal: i64,
        limit: usize,
    ) -> Result<Option<Vec<ContextChunk>>, PackError> {
        let limit = limit.clamp(1, MAX_DOCUMENT_CHUNKS);

        if !self.document_exists(document_id)? {
            return Ok(None);
        }

        let is_v1 = self.meta().format_version == 1;
        let sql = if is_v1 {
            "SELECT id, ordinal, section, page_start, page_end, text \
             FROM chunks \
             WHERE document_id = ?1 AND ordinal >= ?2 \
             ORDER BY ordinal ASC \
             LIMIT ?3"
        } else {
            "SELECT id, ordinal, section, page_start, page_end, print_page_start, print_page_end, kind, text \
             FROM chunks \
             WHERE document_id = ?1 AND ordinal >= ?2 \
             ORDER BY ordinal ASC \
             LIMIT ?3"
        };

        let mut stmt = self.conn.prepare(sql)?;
        let limit_param = limit as i64;
        let rows = stmt.query_map(
            rusqlite::params![document_id, from_ordinal, limit_param],
            |row| {
                let id: i64 = row.get(0)?;
                if is_v1 {
                    Ok(ContextChunk {
                        pack_source: None,
                        chunk_id: id,
                        ordinal: row.get(1)?,
                        section: row.get(2)?,
                        page_start: row.get(3)?,
                        page_end: row.get(4)?,
                        print_page_start: None,
                        print_page_end: None,
                        kind: "text".to_string(),
                        text: row.get(5)?,
                        param: None,
                        is_target: false,
                    })
                } else {
                    Ok(ContextChunk {
                        pack_source: None,
                        chunk_id: id,
                        ordinal: row.get(1)?,
                        section: row.get(2)?,
                        page_start: row.get(3)?,
                        page_end: row.get(4)?,
                        print_page_start: row.get(5)?,
                        print_page_end: row.get(6)?,
                        kind: row.get(7)?,
                        text: row.get(8)?,
                        param: None,
                        is_target: false,
                    })
                }
            },
        )?;

        let mut chunks = Vec::new();
        for row in rows {
            chunks.push(row?);
        }
        self.attach_params_to_context(&mut chunks)?;
        Ok(Some(chunks))
    }

    /// 浏览整张故障代码表（不做精确/区间分级，exact 一律 false）
    ///
    /// - `product_series` 精确过滤；None 不过滤。
    /// - `query` 为空白时当作 None。非空时：normalize_code(query) 是 code_norm 的子串，
    ///   或原样 query 是 name 的子串，任一满足即可；normalize 后为空（纯标点、纯中文等）
    ///   时只按 name 匹配，避免空串子串命中全部行。
    /// - 按 product_series、fault_codes.id 排序；limit 限制在 1..=500。
    pub fn list_fault_codes(
        &self,
        product_series: Option<&str>,
        query: Option<&str>,
        limit: usize,
    ) -> Result<Vec<FaultCodeHit>, PackError> {
        let limit = limit.clamp(1, MAX_LIST_FAULT_CODES);
        // 空白查询当作没有查询
        let query = query.filter(|q| !q.trim().is_empty());

        let is_v1 = self.meta().format_version == 1;
        let select_cols = if is_v1 {
            "fc.product_series, fc.code, fc.name, fc.description, d.title, fc.section, fc.page, d.id"
        } else {
            "fc.product_series, fc.code, fc.name, fc.description, d.title, fc.section, fc.page, fc.print_page, d.id"
        };

        // normalize 后为空时不按代码匹配（SQL 里 instr 对空串一律返回 1，会命中所有行）
        let norm = query.map(normalize_code).filter(|n| !n.is_empty());
        let sql = format!(
            "SELECT {select_cols} \
             FROM fault_codes fc \
             LEFT JOIN documents d ON fc.document_id = d.id \
             WHERE (?1 IS NULL OR fc.product_series = ?1) \
               AND ((?2 IS NULL AND ?3 IS NULL) \
                    OR (?2 IS NOT NULL AND instr(fc.code_norm, ?2) > 0) \
                    OR instr(fc.name, ?3) > 0) \
             ORDER BY fc.product_series ASC, fc.id ASC \
             LIMIT ?4"
        );

        let mut stmt = self.conn.prepare(&sql)?;
        let limit_param = limit as i64;
        let rows = stmt.query_map(
            rusqlite::params![product_series, norm, query, limit_param],
            |row| {
                Ok(FaultCodeHit {
                    pack_source: None,
                    product_series: row.get(0)?,
                    code: row.get(1)?,
                    name: row.get(2)?,
                    description: row.get(3)?,
                    document_title: row.get(4)?,
                    document_id: row.get(if is_v1 { 7 } else { 8 })?,
                    section: row.get(5)?,
                    page: row.get(6)?,
                    print_page: if is_v1 { None } else { row.get(7)? },
                    exact: false,
                })
            },
        )?;

        let mut hits = Vec::new();
        for row in rows {
            hits.push(row?);
        }
        Ok(hits)
    }

    /// 资料查找：和 search() 相同的全文检索与排序，另按 documents.doc_type、
    /// documents.product_series 精确过滤（None 不过滤）；limit 限制在 1..=50；不写任何记录
    ///
    /// 空查询或 tokenize 后没有词（纯标点等）时返回空列表。
    pub fn search_materials(
        &self,
        query: &str,
        doc_type: Option<&str>,
        product_series: Option<&str>,
        limit: usize,
    ) -> Result<Vec<ChunkHit>, PackError> {
        self.search_filtered(
            query,
            query,
            limit.clamp(1, MAX_SEARCH_MATERIALS),
            SearchScope {
                series: product_series,
                document: None,
                doc_type,
            },
        )
    }

    /// 判断文档是否存在
    fn document_exists(&self, document_id: i64) -> Result<bool, PackError> {
        let exists: Option<i64> = self
            .conn
            .query_row(
                "SELECT id FROM documents WHERE id = ?1",
                rusqlite::params![document_id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(exists.is_some())
    }
}
