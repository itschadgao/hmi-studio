//! 用户数据库：项目、会话与会话轮（D15 / 用户数据库第 2 版）
//!
//! `records` 表保持不变：一个"排查故障"轮仍然对应一条排查记录（评价、案例草稿、
//! 报告草稿、删除记录都继续按记录 id 工作）。会话只负责把记录串起来，并额外保存
//! "查资料"轮的关键词和检索结果（不写 `records`）。

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::userdb::{delete_record_tx, UserDb, UserDbError, SITE_DEVICES_KEY_PREFIX, TICKET_SOLVED_KEY_PREFIX};

mod device_tickets;
pub use device_tickets::{DeviceScope, DeviceSource};

/// 会话类型（同时也是会话轮的类型）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionKind {
    /// 排查故障：写一条排查记录
    Troubleshoot,
    /// 查资料：只检索，结果存在轮里，不写排查记录
    Lookup,
    /// 写服务报告：关联一条排查记录
    Report,
    /// 整理案例：关联一条排查记录
    Case,
}

impl SessionKind {
    /// 转换为数据库存储字符串
    pub fn as_str(&self) -> &'static str {
        match self {
            SessionKind::Troubleshoot => "troubleshoot",
            SessionKind::Lookup => "lookup",
            SessionKind::Report => "report",
            SessionKind::Case => "case",
        }
    }

    /// 从字符串还原
    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "troubleshoot" => Some(SessionKind::Troubleshoot),
            "lookup" => Some(SessionKind::Lookup),
            "report" => Some(SessionKind::Report),
            "case" => Some(SessionKind::Case),
            _ => None,
        }
    }
}

/// 项目（会话归组 + 默认条件 + 备注）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Project {
    pub id: i64,
    pub name: String,
    /// 默认型号
    pub model: Option<String>,
    /// 默认负载类型
    pub load_type: Option<String>,
    /// 客户 / 现场
    pub site: Option<String>,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
    /// 归属本项目的会话数（`list_projects`、`update_project` 会带真实值）
    pub session_count: i64,
}

/// 会话摘要
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionSummary {
    pub id: i64,
    pub project_id: Option<i64>,
    pub kind: SessionKind,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
    /// 会话里的轮数
    pub turn_count: i64,
    /// 会话里是否有还没评价（`rating` 为空）的排查记录
    pub pending_feedback: bool,
}

/// 会话里的一轮
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionTurn {
    pub id: i64,
    /// 会话内顺序，从 1 开始
    pub seq: i64,
    pub kind: SessionKind,
    /// troubleshoot / report / case 轮指向的排查记录；lookup 轮为 None
    pub record_id: Option<i64>,
    pub created_at: String,
    /// lookup 轮的关键词
    pub query: Option<String>,
    /// lookup 轮的筛选条件 JSON `{doc_type, product_series}`
    pub params_json: Option<String>,
    /// lookup 轮的检索结果 JSON（ChunkHit 数组）
    pub payload_json: Option<String>,
}

/// 会话详情：摘要 + 全部轮（按 seq 升序）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionDetail {
    pub session: SessionSummary,
    pub turns: Vec<SessionTurn>,
}

/// 会话查询语句（`turn_count`、`pending_feedback` 由子查询算出）
const SELECT_SESSION: &str = r#"
SELECT s.id, s.project_id, s.kind, s.title, s.created_at, s.updated_at,
       (SELECT COUNT(*) FROM session_turns t WHERE t.session_id = s.id) AS turn_count,
       EXISTS(
           SELECT 1 FROM session_turns t
           JOIN records r ON r.id = t.record_id
           WHERE t.session_id = s.id AND r.rating IS NULL
       ) AS pending_feedback
FROM sessions s
"#;

/// 项目查询语句（附带会话数）
const SELECT_PROJECT: &str = r#"
SELECT p.id, p.name, p.model, p.load_type, p.site, p.notes, p.created_at, p.updated_at,
       (SELECT COUNT(*) FROM sessions s WHERE s.project_id = p.id) AS session_count
FROM projects p
"#;

/// 数据库里的 kind 字符串 → 枚举（表上有 CHECK 约束，正常不会失败）
fn kind_from_db(s: &str) -> SessionKind {
    SessionKind::from_str(s).unwrap_or(SessionKind::Troubleshoot)
}

/// 判断项目是否存在
fn ensure_project(conn: &Connection, id: i64) -> Result<(), UserDbError> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM projects WHERE id = ?1)",
        params![id],
        |row| row.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(UserDbError::NotFoundEntity {
            entity: "项目",
            id,
        })
    }
}

/// 判断会话是否存在
fn ensure_session(conn: &Connection, id: i64) -> Result<(), UserDbError> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sessions WHERE id = ?1)",
        params![id],
        |row| row.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(UserDbError::NotFoundEntity {
            entity: "会话",
            id,
        })
    }
}

/// 判断排查记录是否存在
fn ensure_record(conn: &Connection, id: i64) -> Result<(), UserDbError> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM records WHERE id = ?1)",
        params![id],
        |row| row.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(UserDbError::NotFoundEntity {
            entity: "排查记录",
            id,
        })
    }
}

/// 把查询行映射为会话摘要
fn map_session(row: &rusqlite::Row<'_>) -> rusqlite::Result<SessionSummary> {
    let kind_str: String = row.get(2)?;
    Ok(SessionSummary {
        id: row.get(0)?,
        project_id: row.get(1)?,
        kind: kind_from_db(&kind_str),
        title: row.get(3)?,
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
        turn_count: row.get(6)?,
        pending_feedback: row.get(7)?,
    })
}

/// 把查询行映射为项目
fn map_project(row: &rusqlite::Row<'_>) -> rusqlite::Result<Project> {
    Ok(Project {
        id: row.get(0)?,
        name: row.get(1)?,
        model: row.get(2)?,
        load_type: row.get(3)?,
        site: row.get(4)?,
        notes: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
        session_count: row.get(8)?,
    })
}

/// 读取单个项目
fn load_project(conn: &Connection, id: i64) -> Result<Option<Project>, UserDbError> {
    let sql = format!("{SELECT_PROJECT} WHERE p.id = ?1");
    let mut stmt = conn.prepare(&sql)?;
    let project = stmt.query_row(params![id], map_project).optional()?;
    Ok(project)
}

/// 读取单个会话摘要
fn load_session(conn: &Connection, id: i64) -> Result<Option<SessionSummary>, UserDbError> {
    let sql = format!("{SELECT_SESSION} WHERE s.id = ?1");
    let mut stmt = conn.prepare(&sql)?;
    let session = stmt.query_row(params![id], map_session).optional()?;
    Ok(session)
}

/// 读取会话的全部轮（按 seq 升序）
fn load_turns(conn: &Connection, session_id: i64) -> Result<Vec<SessionTurn>, UserDbError> {
    let mut stmt = conn.prepare(
        r#"
        SELECT id, seq, kind, record_id, created_at, query, params_json, payload_json
        FROM session_turns
        WHERE session_id = ?1
        ORDER BY seq ASC, id ASC
        "#,
    )?;
    let rows = stmt.query_map(params![session_id], |row| {
        let kind_str: String = row.get(2)?;
        Ok(SessionTurn {
            id: row.get(0)?,
            seq: row.get(1)?,
            kind: kind_from_db(&kind_str),
            record_id: row.get(3)?,
            created_at: row.get(4)?,
            query: row.get(5)?,
            params_json: row.get(6)?,
            payload_json: row.get(7)?,
        })
    })?;

    let mut list = Vec::new();
    for item in rows {
        list.push(item?);
    }
    Ok(list)
}

impl UserDb {
    // ---- 项目 ----

    /// 新建项目；`name` 去掉首尾空白后不能为空
    pub fn create_project(
        &self,
        name: &str,
        model: Option<&str>,
        load_type: Option<&str>,
        site: Option<&str>,
        notes: Option<&str>,
        now: &str,
    ) -> Result<Project, UserDbError> {
        let name = name.trim();
        if name.is_empty() {
            return Err(UserDbError::InvalidInput("项目名称不能为空".to_string()));
        }

        let conn = self.conn.lock().unwrap();
        conn.execute(
            r#"
            INSERT INTO projects (name, model, load_type, site, notes, created_at, updated_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
            "#,
            params![
                name,
                model,
                load_type,
                site,
                notes.unwrap_or(""),
                now
            ],
        )?;
        let id = conn.last_insert_rowid();

        load_project(&conn, id)?.ok_or(UserDbError::NotFoundEntity {
            entity: "项目",
            id,
        })
    }

    /// 更新项目（名称、默认型号、默认负载类型、客户 / 现场、备注），并刷新 `updated_at`
    pub fn update_project(
        &self,
        id: i64,
        name: &str,
        model: Option<&str>,
        load_type: Option<&str>,
        site: Option<&str>,
        notes: Option<&str>,
        now: &str,
    ) -> Result<Project, UserDbError> {
        let name = name.trim();
        if name.is_empty() {
            return Err(UserDbError::InvalidInput("项目名称不能为空".to_string()));
        }

        let conn = self.conn.lock().unwrap();
        let affected = conn.execute(
            r#"
            UPDATE projects
            SET name = ?2, model = ?3, load_type = ?4, site = ?5, notes = ?6, updated_at = ?7
            WHERE id = ?1
            "#,
            params![id, name, model, load_type, site, notes.unwrap_or(""), now],
        )?;

        if affected == 0 {
            return Err(UserDbError::NotFoundEntity {
                entity: "项目",
                id,
            });
        }

        load_project(&conn, id)?.ok_or(UserDbError::NotFoundEntity {
            entity: "项目",
            id,
        })
    }

    /// 在同一事务中删除项目及其设备台账，关联会话的 project_id 置空。
    ///
    /// 项目不存在时返回 Ok(false)。
    pub fn delete_project(&self, id: i64) -> Result<bool, UserDbError> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        if tx.execute("DELETE FROM projects WHERE id = ?1", params![id])? == 0 {
            return Ok(false);
        }
        tx.execute(
            "DELETE FROM settings WHERE key = ?1",
            [format!("{SITE_DEVICES_KEY_PREFIX}{id}")],
        )?;
        tx.commit()?;
        Ok(true)
    }

    /// 列出全部项目，按 `updated_at` 倒序，附带各自的会话数
    pub fn list_projects(&self) -> Result<Vec<Project>, UserDbError> {
        let conn = self.conn.lock().unwrap();
        let sql = format!("{SELECT_PROJECT} ORDER BY p.updated_at DESC, p.id DESC");
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], map_project)?;

        let mut list = Vec::new();
        for item in rows {
            list.push(item?);
        }
        Ok(list)
    }

    // ---- 会话 ----

    /// 新建会话；`title` 去掉首尾空白后不能为空，`project_id` 必须存在（或为 None）
    pub fn create_session(
        &self,
        kind: SessionKind,
        project_id: Option<i64>,
        title: &str,
        now: &str,
    ) -> Result<SessionSummary, UserDbError> {
        let title = title.trim();
        if title.is_empty() {
            return Err(UserDbError::InvalidInput("会话标题不能为空".to_string()));
        }

        let conn = self.conn.lock().unwrap();
        if let Some(pid) = project_id {
            ensure_project(&conn, pid)?;
        }

        conn.execute(
            r#"
            INSERT INTO sessions (project_id, kind, title, created_at, updated_at)
            VALUES (?1, ?2, ?3, ?4, ?4)
            "#,
            params![project_id, kind.as_str(), title, now],
        )?;
        let id = conn.last_insert_rowid();

        load_session(&conn, id)?.ok_or(UserDbError::NotFoundEntity {
            entity: "会话",
            id,
        })
    }

    /// 重命名会话（不改变 `updated_at`，会话排序不受影响）
    pub fn rename_session(&self, id: i64, title: &str) -> Result<(), UserDbError> {
        let title = title.trim();
        if title.is_empty() {
            return Err(UserDbError::InvalidInput("会话标题不能为空".to_string()));
        }

        let conn = self.conn.lock().unwrap();
        let affected = conn.execute(
            "UPDATE sessions SET title = ?2 WHERE id = ?1",
            params![id, title],
        )?;
        if affected == 0 {
            return Err(UserDbError::NotFoundEntity {
                entity: "会话",
                id,
            });
        }
        Ok(())
    }

    /// 把会话移动到一个项目（`project_id` 为 None 表示移出项目）
    pub fn move_session(&self, id: i64, project_id: Option<i64>) -> Result<(), UserDbError> {
        let conn = self.conn.lock().unwrap();
        if let Some(pid) = project_id {
            ensure_project(&conn, pid)?;
        }

        let affected = conn.execute(
            "UPDATE sessions SET project_id = ?2 WHERE id = ?1",
            params![id, project_id],
        )?;
        if affected == 0 {
            return Err(UserDbError::NotFoundEntity {
                entity: "会话",
                id,
            });
        }
        Ok(())
    }

    /// 列出会话，按 `updated_at` 倒序；`project_id` 为 None 时列出全部（不按项目过滤）
    pub fn list_sessions(
        &self,
        project_id: Option<i64>,
        limit: usize,
    ) -> Result<Vec<SessionSummary>, UserDbError> {
        let conn = self.conn.lock().unwrap();
        let sql = format!(
            "{SELECT_SESSION} WHERE (?1 IS NULL OR s.project_id = ?1) \
             ORDER BY s.updated_at DESC, s.id DESC LIMIT ?2"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![project_id, limit as i64], map_session)?;

        let mut list = Vec::new();
        for item in rows {
            list.push(item?);
        }
        Ok(list)
    }

    /// 读取会话详情（摘要 + 全部轮）；会话不存在时返回 None
    pub fn get_session(&self, id: i64) -> Result<Option<SessionDetail>, UserDbError> {
        let conn = self.conn.lock().unwrap();
        let session = match load_session(&conn, id)? {
            Some(s) => s,
            None => return Ok(None),
        };
        let turns = load_turns(&conn, id)?;
        Ok(Some(SessionDetail { session, turns }))
    }

    /// 删除会话：连同它的全部轮、这些轮指向的排查记录和案例草稿，一个事务
    ///
    /// 会话不存在时返回 `Ok(false)`，不删除任何内容。已导出的案例文件不受影响。
    pub fn delete_session(&self, id: i64) -> Result<bool, UserDbError> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;

        let exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM sessions WHERE id = ?1)",
            params![id],
            |row| row.get(0),
        )?;
        if !exists {
            return Ok(false);
        }

        // 先记下本轮要删的排查记录（删除会话后轮就没了）
        let record_ids: Vec<i64> = {
            let mut stmt = tx.prepare(
                "SELECT record_id FROM session_turns WHERE session_id = ?1 AND record_id IS NOT NULL",
            )?;
            let rows = stmt.query_map(params![id], |row| row.get(0))?;
            let mut list = Vec::new();
            for item in rows {
                list.push(item?);
            }
            list
        };

        // 删会话（外键 ON DELETE CASCADE 会带走它的全部轮）
        tx.execute("DELETE FROM sessions WHERE id = ?1", params![id])?;

        // 再删这些轮指向的排查记录和案例草稿
        for record_id in record_ids {
            delete_record_tx(&tx, record_id)?;
        }
        tx.execute("DELETE FROM settings WHERE key = ?1", [format!("{TICKET_SOLVED_KEY_PREFIX}{id}")])?;

        tx.commit()?;
        Ok(true)
    }

    /// 标记工单已解决（存解决时间）或重新打开。只改这一项，不动排查记录和案例。
    pub fn set_ticket_solved(&self, id: i64, solved_at: Option<&str>) -> Result<bool, UserDbError> {
        let conn = self.conn.lock().unwrap();
        let exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM sessions WHERE id = ?1 AND kind = 'troubleshoot')",
            params![id],
            |row| row.get(0),
        )?;
        if !exists {
            return Ok(false);
        }
        let key = format!("{TICKET_SOLVED_KEY_PREFIX}{id}");
        match solved_at {
            Some(time) => conn.execute(
                "INSERT INTO settings(key, value) VALUES(?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, time],
            )?,
            None => conn.execute("DELETE FROM settings WHERE key = ?1", params![key])?,
        };
        Ok(true)
    }

    // ---- 会话轮 ----

    /// 追加一轮：`seq` 在会话内自动加 1，同时把会话的 `updated_at` 刷新为 `now`
    ///
    /// `record_id` 不为 None 时该排查记录必须存在。
    #[allow(clippy::too_many_arguments)]
    pub fn append_turn(
        &self,
        session_id: i64,
        kind: SessionKind,
        record_id: Option<i64>,
        query: Option<&str>,
        params_json: Option<&str>,
        payload_json: Option<&str>,
        now: &str,
    ) -> Result<SessionTurn, UserDbError> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;

        ensure_session(&tx, session_id)?;
        if let Some(rid) = record_id {
            ensure_record(&tx, rid)?;
        }

        let seq: i64 = tx.query_row(
            "SELECT COALESCE(MAX(seq), 0) + 1 FROM session_turns WHERE session_id = ?1",
            params![session_id],
            |row| row.get(0),
        )?;

        tx.execute(
            r#"
            INSERT INTO session_turns (
                session_id, seq, kind, record_id, query, params_json, payload_json, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
            "#,
            params![
                session_id,
                seq,
                kind.as_str(),
                record_id,
                query,
                params_json,
                payload_json,
                now
            ],
        )?;
        let id = tx.last_insert_rowid();

        tx.execute(
            "UPDATE sessions SET updated_at = ?2 WHERE id = ?1",
            params![session_id, now],
        )?;

        tx.commit()?;

        Ok(SessionTurn {
            id,
            seq,
            kind,
            record_id,
            created_at: now.to_string(),
            query: query.map(str::to_string),
            params_json: params_json.map(str::to_string),
            payload_json: payload_json.map(str::to_string),
        })
    }
}
