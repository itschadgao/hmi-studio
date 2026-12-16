//! 本机案例：从已解决工单整理出来的案例，以及已解决但还没整理的工单。
//!
//! 只读当前技术支持项目的用户数据库，不新增表。案例内容就是工程师写的案例草稿。
use crate::userdb::{CASE_DRAFT_KEY_PREFIX, TICKET_SOLVED_KEY_PREFIX};
use crate::{UserDb, UserDbError};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

/// 两个列表各自的上限，最近的在前。
const LIMIT: usize = 500;

#[derive(Debug, Serialize)]
pub struct LocalCase {
    pub record_id: i64,
    pub session_id: Option<i64>,
    pub created_at: String,
    pub title: String,
    pub model: Option<String>,
    pub fault_code: Option<String>,
    pub load_type: Option<String>,
    pub symptom: String,
    pub root_cause: String,
    pub resolution: String,
    /// 最近一次导出待审案例的时间
    pub exported_at: Option<String>,
    pub is_demo: bool,
}

/// 已标记解决，但还没写全原因和处理过程的工单
#[derive(Debug, Serialize)]
pub struct SolvedTicket {
    pub record_id: i64,
    pub session_id: i64,
    pub created_at: String,
    pub title: String,
    pub fault_code: Option<String>,
}

#[derive(Debug, Default, Serialize)]
pub struct LocalCases {
    pub cases: Vec<LocalCase>,
    pub waiting: Vec<SolvedTicket>,
}

#[derive(Deserialize)]
struct Draft {
    title: String,
    model: Option<String>,
    fault_code: Option<String>,
    load_type: Option<String>,
    symptom: String,
    root_cause: String,
    resolution: String,
}

impl UserDb {
    pub fn local_cases(&self) -> Result<LocalCases, UserDbError> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(&format!(
            "SELECT r.id, r.created_at, s.id, s.title, r.fault_code, d.value, e.value,
                    p.key IS NOT NULL,
                    COALESCE(CASE WHEN json_valid(r.result_json) THEN json_extract(r.result_json,'$.pack_demo') END,
                             r.pack_id LIKE '%demo%', 0)
             FROM records r
             LEFT JOIN sessions s ON s.id=(
                 SELECT t.session_id FROM session_turns t JOIN sessions o ON o.id=t.session_id
                 WHERE t.record_id=r.id AND o.kind='troubleshoot' ORDER BY t.id LIMIT 1)
             LEFT JOIN settings d ON d.key='{CASE_DRAFT_KEY_PREFIX}' || r.id
             LEFT JOIN settings e ON e.key='case_exported:' || r.id
             LEFT JOIN settings p ON p.key='{TICKET_SOLVED_KEY_PREFIX}' || s.id
             WHERE d.key IS NOT NULL OR p.key IS NOT NULL
             ORDER BY r.created_at DESC, r.id DESC"
        ))?;
        let mut rows = stmt.query([])?;
        let mut found = LocalCases::default();
        let mut solved = Vec::new();
        let mut written = HashSet::new();
        while let Some(row) = rows.next()? {
            let record_id = row.get(0)?;
            let created_at: String = row.get(1)?;
            let session_id: Option<i64> = row.get(2)?;
            let draft = row
                .get::<_, Option<String>>(5)?
                .and_then(|text| serde_json::from_str::<Draft>(&text).ok())
                .filter(|draft| {
                    [&draft.symptom, &draft.root_cause, &draft.resolution]
                        .iter()
                        .all(|text| !text.trim().is_empty())
                });
            if let Some(draft) = draft {
                written.extend(session_id);
                let title = match draft.title.trim() {
                    "" => row.get::<_, Option<String>>(3)?.unwrap_or_else(|| "未命名案例".into()),
                    title => title.to_owned(),
                };
                found.cases.push(LocalCase {
                    record_id,
                    session_id,
                    created_at,
                    title,
                    model: draft.model,
                    fault_code: draft.fault_code,
                    load_type: draft.load_type,
                    symptom: draft.symptom,
                    root_cause: draft.root_cause,
                    resolution: draft.resolution,
                    exported_at: row.get(6)?,
                    is_demo: row.get(8)?,
                });
            } else if let (Some(session_id), true) =
                (session_id, row.get::<_, Option<bool>>(7)?.unwrap_or(false))
            {
                solved.push(SolvedTicket {
                    record_id,
                    session_id,
                    created_at,
                    title: row.get(3)?,
                    fault_code: row.get(4)?,
                });
            }
        }
        // 一张工单只提醒一次，其中任一轮已整理成案例就不再提醒。
        let mut listed = HashSet::new();
        solved.retain(|item| !written.contains(&item.session_id) && listed.insert(item.session_id));
        found.cases.truncate(LIMIT);
        solved.truncate(LIMIT);
        found.waiting = solved;
        Ok(found)
    }
}
