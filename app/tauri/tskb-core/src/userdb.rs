//! tskb-core 用户数据库
//!
//! 提供可写的本地 SQLite 用户数据库，用于保存排查记录、反馈及简单的键值配置。

use std::error::Error;
use std::fmt;
use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension, Transaction};

/// 用户数据库 Schema 版本
///
/// - 第 1 版：`records`（排查记录）+ `settings`（键值设置）
/// - 第 2 版：新增 `projects`、`sessions`、`session_turns` 三张表（D15 / T40）；
///   打开第 1 版数据库时自动迁移，每条现有排查记录生成一个排查会话和一轮
pub const USERDB_SCHEMA_VERSION: i32 = 2;

/// 第 1 版建表语句
///
/// 新建数据库时先建第 1 版、再走统一的迁移流程，保证只有一条升级路径。
const SCHEMA_V1: &str = r#"
CREATE TABLE records (
  id           INTEGER PRIMARY KEY,
  created_at   TEXT NOT NULL,
  mode         TEXT NOT NULL CHECK (mode IN ('retrieval','ai')),
  pack_id      TEXT,
  pack_version TEXT,
  model        TEXT,
  fault_code   TEXT,
  load_type    TEXT,
  symptom      TEXT NOT NULL,
  result_json  TEXT NOT NULL,
  rating       TEXT CHECK (rating IN ('up','down'))
);
CREATE INDEX idx_records_created ON records(created_at);
CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
PRAGMA user_version = 1;
"#;

/// 第 1 版 → 第 2 版的建表语句（不含数据迁移）
const SCHEMA_V2_TABLES: &str = r#"
CREATE TABLE projects (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  model       TEXT,
  load_type   TEXT,
  site        TEXT,
  notes       TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE TABLE sessions (
  id          INTEGER PRIMARY KEY,
  project_id  INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('troubleshoot','lookup','report','case')),
  title       TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX idx_sessions_updated ON sessions(updated_at);
CREATE TABLE session_turns (
  id          INTEGER PRIMARY KEY,
  session_id  INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  seq         INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('troubleshoot','lookup','report','case')),
  record_id   INTEGER REFERENCES records(id) ON DELETE SET NULL,
  query       TEXT,
  params_json TEXT,
  payload_json TEXT,
  created_at  TEXT NOT NULL
);
"#;

/// 迁移生成的会话标题：故障代码 + 现象的前 30 个字
pub(crate) fn session_title_from_record(fault_code: Option<&str>, symptom: &str) -> String {
    let symptom_part: String = symptom.trim().chars().take(30).collect();
    match fault_code.map(str::trim).filter(|code| !code.is_empty()) {
        Some(code) if symptom_part.is_empty() => code.to_string(),
        Some(code) => format!("{code} {symptom_part}"),
        None if symptom_part.is_empty() => "故障排查".to_string(),
        None => symptom_part,
    }
}

/// 把第 1 版数据库升级到第 2 版
///
/// 建表、为每条现有排查记录生成会话和一轮、写版本号，全部在**一个事务**里完成；
/// 任何一步失败都整体回滚，数据库仍停在第 1 版，不会留下半个新库。
fn migrate_to_v2(conn: &mut Connection) -> Result<(), UserDbError> {
    let tx = conn.transaction()?;

    tx.execute_batch(SCHEMA_V2_TABLES)?;

    // 每条现有排查记录 → 一个 troubleshoot 会话 + 一轮（record_id 指向该记录）
    let records: Vec<(i64, Option<String>, String, String)> = {
        let mut stmt = tx.prepare(
            "SELECT id, fault_code, symptom, created_at FROM records ORDER BY created_at, id",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })?;
        let mut list = Vec::new();
        for item in rows {
            list.push(item?);
        }
        list
    };

    for (record_id, fault_code, symptom, created_at) in records {
        let title = session_title_from_record(fault_code.as_deref(), &symptom);
        tx.execute(
            r#"
            INSERT INTO sessions (project_id, kind, title, created_at, updated_at)
            VALUES (NULL, 'troubleshoot', ?1, ?2, ?3)
            "#,
            params![title, created_at, created_at],
        )?;
        let session_id = tx.last_insert_rowid();
        tx.execute(
            r#"
            INSERT INTO session_turns (
                session_id, seq, kind, record_id, query, params_json, payload_json, created_at
            ) VALUES (?1, 1, 'troubleshoot', ?2, NULL, NULL, NULL, ?3)
            "#,
            params![session_id, record_id, created_at],
        )?;
    }

    tx.execute_batch("PRAGMA user_version = 2;")?;
    tx.commit()?;
    Ok(())
}

/// 案例草稿在 `settings` 表中的键前缀，完整键为 `case_draft:<记录 id>`
pub const CASE_DRAFT_KEY_PREFIX: &str = "case_draft:";
/// 已解决工单的设置键前缀，后接会话编号，值是解决时间
pub const TICKET_SOLVED_KEY_PREFIX: &str = "ticket_solved:";

/// 现场设备台账在 settings 表中的键前缀，完整键为 site_devices:<项目 id>。
pub const SITE_DEVICES_KEY_PREFIX: &str = "site_devices:";

/// 反馈评价
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Rating {
    Up,
    Down,
}

impl Rating {
    /// 转换为数据库存储字符串
    pub fn as_str(&self) -> &'static str {
        match self {
            Rating::Up => "up",
            Rating::Down => "down",
        }
    }

    /// 从数据库字符串还原
    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "up" => Some(Rating::Up),
            "down" => Some(Rating::Down),
            _ => None,
        }
    }
}

/// 新建记录数据载荷
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct NewRecord {
    pub created_at: String,
    pub mode: String,
    pub pack_id: Option<String>,
    pub pack_version: Option<String>,
    pub model: Option<String>,
    pub fault_code: Option<String>,
    pub load_type: Option<String>,
    pub symptom: String,
    pub result_json: String,
}

/// 记录摘要（用于列表展示，不含 result_json 快照）
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct RecordSummary {
    pub id: i64,
    pub created_at: String,
    pub model: Option<String>,
    pub fault_code: Option<String>,
    pub load_type: Option<String>,
    pub symptom: String,
    pub rating: Option<Rating>,
    /// 检索结果里命中的原文条数（result_json 里 materials 数组的长度）；不是检索版结果或解析不了时为 None
    pub material_count: Option<i64>,
}

/// 完整排查记录
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Record {
    pub id: i64,
    pub created_at: String,
    pub mode: String,
    pub pack_id: Option<String>,
    pub pack_version: Option<String>,
    pub model: Option<String>,
    pub fault_code: Option<String>,
    pub load_type: Option<String>,
    pub symptom: String,
    pub result_json: String,
    pub rating: Option<Rating>,
}

/// 使用统计
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct UsageStats {
    pub records_in_period: i64,
    pub rated: i64,
    pub helpful: i64,
}

/// 用户数据库操作错误
#[derive(Debug)]
pub enum UserDbError {
    /// 数据库版本高于本软件
    TooNew { found: i32, supported: i32 },
    /// 找不到指定 ID 的记录
    NotFound(i64),
    /// 找不到指定 ID 的项目或会话（`entity` 例如 "项目"、"会话"、"排查记录"）
    NotFoundEntity { entity: &'static str, id: i64 },
    /// 无效输入（例如 mode 不合法、symptom 为空）
    InvalidInput(String),
    /// SQLite 底层错误
    Sqlite(rusqlite::Error),
    /// IO 错误
    Io(std::io::Error),
}

impl fmt::Display for UserDbError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            UserDbError::TooNew { found, supported } => write!(
                f,
                "数据库版本 ({found}) 高于当前支持的版本 ({supported})，请升级软件"
            ),
            UserDbError::NotFound(id) => write!(f, "未找到 ID 为 {id} 的记录"),
            UserDbError::NotFoundEntity { entity, id } => {
                write!(f, "未找到 ID 为 {id} 的{entity}")
            }
            UserDbError::InvalidInput(msg) => write!(f, "无效输入: {msg}"),
            UserDbError::Sqlite(err) => write!(f, "SQLite 错误: {err}"),
            UserDbError::Io(err) => write!(f, "IO 错误: {err}"),
        }
    }
}

impl Error for UserDbError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            UserDbError::Sqlite(err) => Some(err),
            UserDbError::Io(err) => Some(err),
            _ => None,
        }
    }
}

impl From<rusqlite::Error> for UserDbError {
    fn from(err: rusqlite::Error) -> Self {
        UserDbError::Sqlite(err)
    }
}

impl From<std::io::Error> for UserDbError {
    fn from(err: std::io::Error) -> Self {
        UserDbError::Io(err)
    }
}

/// 用户本地数据库句柄
pub struct UserDb {
    /// 供 `sessions` 模块（项目 / 会话 / 会话轮）复用同一个连接
    pub(crate) conn: Mutex<Connection>,
}

impl fmt::Debug for UserDb {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("UserDb").finish()
    }
}

impl UserDb {
    /// 打开或创建用户数据库
    ///
    /// 文件不存在时创建（父目录也一并创建）并建表。
    /// 若数据库版本高于支持版本，返回 `UserDbError::TooNew`。
    pub fn open(path: &Path) -> Result<UserDb, UserDbError> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }

        let mut conn = Connection::open(path)?;

        // 外键约束按连接开启：删项目时把会话的 project_id 置空、删会话时级联删轮、
        // 删记录时把引用它的轮 record_id 置空
        conn.execute_batch("PRAGMA foreign_keys = ON;")?;

        let mut version: i32 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;

        if version > USERDB_SCHEMA_VERSION {
            return Err(UserDbError::TooNew {
                found: version,
                supported: USERDB_SCHEMA_VERSION,
            });
        }

        if version == 0 {
            // 新库：先建第 1 版，再走统一的迁移流程
            conn.execute_batch(SCHEMA_V1)?;
            version = 1;
        }

        if version < 2 {
            migrate_to_v2(&mut conn)?;
        }

        // HMI 的扩展表只依赖第 2 版会话，不改写原表或已有工单。
        // 旧版开启外键后删除会话也会级联清理，避免复用会话编号时串单。
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS device_ticket_sources (
                session_id INTEGER PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
                source_json TEXT NOT NULL,
                workspace_id TEXT AS (json_extract(source_json, '$.workspaceId')) NOT NULL,
                device_id TEXT AS (json_extract(source_json, '$.deviceId')) NOT NULL
             );
             CREATE INDEX IF NOT EXISTS idx_device_ticket_sources
             ON device_ticket_sources(workspace_id, device_id);
             CREATE TABLE IF NOT EXISTS device_ticket_scopes (
                session_id INTEGER PRIMARY KEY REFERENCES device_ticket_sources(session_id) ON DELETE CASCADE,
                pack_id TEXT NOT NULL,
                pack_version TEXT NOT NULL,
                sha256 TEXT NOT NULL,
                series TEXT,
                document_id INTEGER,
                basis TEXT
             );",
        )?;

        Ok(UserDb {
            conn: Mutex::new(conn),
        })
    }

    /// 添加一条排查记录
    ///
    /// 校验：mode 只能是 retrieval 或 ai，symptom 去掉首尾空白后不能为空。
    pub fn add_record(&self, rec: &NewRecord) -> Result<i64, UserDbError> {
        if rec.mode != "retrieval" && rec.mode != "ai" {
            return Err(UserDbError::InvalidInput(format!(
                "mode 必须是 'retrieval' 或 'ai'，收到 '{}'",
                rec.mode
            )));
        }
        if rec.symptom.trim().is_empty() {
            return Err(UserDbError::InvalidInput(
                "symptom 不能为空".to_string(),
            ));
        }

        let conn = self.conn.lock().unwrap();
        conn.execute(
            r#"
            INSERT INTO records (
                created_at, mode, pack_id, pack_version,
                model, fault_code, load_type, symptom,
                result_json, rating
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL)
            "#,
            params![
                rec.created_at,
                rec.mode,
                rec.pack_id,
                rec.pack_version,
                rec.model,
                rec.fault_code,
                rec.load_type,
                rec.symptom,
                rec.result_json,
            ],
        )?;

        let id = conn.last_insert_rowid();
        Ok(id)
    }

    /// 查询排查记录列表（摘要信息，不含 result_json）
    ///
    /// 按 created_at 倒序，再按 id 倒序
    pub fn list_records(&self, limit: usize) -> Result<Vec<RecordSummary>, UserDbError> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            r#"
            SELECT id, created_at, model, fault_code, load_type, symptom, rating,
                   CASE WHEN json_valid(result_json)
                        THEN CASE WHEN json_type(result_json, '$.materials') = 'array'
                                  THEN json_array_length(result_json, '$.materials') END
                   END
                   AS material_count
            FROM records
            ORDER BY created_at DESC, id DESC
            LIMIT ?1
            "#,
        )?;

        let rows = stmt.query_map(params![limit as i64], |row| {
            let id: i64 = row.get(0)?;
            let created_at: String = row.get(1)?;
            let model: Option<String> = row.get(2)?;
            let fault_code: Option<String> = row.get(3)?;
            let load_type: Option<String> = row.get(4)?;
            let symptom: String = row.get(5)?;
            let rating_str: Option<String> = row.get(6)?;
            let rating = rating_str.as_deref().and_then(Rating::from_str);
            // JSON 无效、没有 materials 或不是数组时 SQL 返回 NULL，这里得到 None
            let material_count: Option<i64> = row.get(7)?;

            Ok(RecordSummary {
                id,
                created_at,
                model,
                fault_code,
                load_type,
                symptom,
                rating,
                material_count,
            })
        })?;

        let mut list = Vec::new();
        for item in rows {
            list.push(item?);
        }
        Ok(list)
    }

    /// 获取单条排查记录详情（含完整的 result_json）
    pub fn get_record(&self, id: i64) -> Result<Option<Record>, UserDbError> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            r#"
            SELECT id, created_at, mode, pack_id, pack_version,
                   model, fault_code, load_type, symptom, result_json, rating
            FROM records
            WHERE id = ?1
            "#,
        )?;

        let result = stmt
            .query_row(params![id], |row| {
                let id: i64 = row.get(0)?;
                let created_at: String = row.get(1)?;
                let mode: String = row.get(2)?;
                let pack_id: Option<String> = row.get(3)?;
                let pack_version: Option<String> = row.get(4)?;
                let model: Option<String> = row.get(5)?;
                let fault_code: Option<String> = row.get(6)?;
                let load_type: Option<String> = row.get(7)?;
                let symptom: String = row.get(8)?;
                let result_json: String = row.get(9)?;
                let rating_str: Option<String> = row.get(10)?;
                let rating = rating_str.as_deref().and_then(Rating::from_str);

                Ok(Record {
                    id,
                    created_at,
                    mode,
                    pack_id,
                    pack_version,
                    model,
                    fault_code,
                    load_type,
                    symptom,
                    result_json,
                    rating,
                })
            })
            .optional()?;

        Ok(result)
    }

    /// 更新某条记录的反馈评价
    ///
    /// rating 为 None 时清空反馈；若记录 id 不存在则返回 `UserDbError::NotFound(id)`。
    pub fn set_rating(&self, id: i64, rating: Option<Rating>) -> Result<(), UserDbError> {
        let conn = self.conn.lock().unwrap();
        let rating_str = rating.map(|r| r.as_str());

        let affected = conn.execute(
            "UPDATE records SET rating = ?1 WHERE id = ?2",
            params![rating_str, id],
        )?;

        if affected == 0 {
            return Err(UserDbError::NotFound(id));
        }

        Ok(())
    }

    /// 删除一条排查记录，并连同它的案例草稿一起删除（T37 / D14）
    ///
    /// 在一个事务里删除记录及其案例草稿、排查清单和报告导出标记。
    /// 记录不存在时返回 `Ok(false)`，不删除任何内容；删除成功返回 `Ok(true)`。
    /// 已导出的案例文件在文件系统里，不受影响。
    pub fn delete_record(&self, id: i64) -> Result<bool, UserDbError> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;

        let affected = delete_record_tx(&tx, id)?;
        if affected == 0 {
            // 记录不存在：事务随 tx 丢弃回滚，草稿也不动
            return Ok(false);
        }

        tx.commit()?;

        Ok(true)
    }

    /// 获取键值设置项
    pub fn get_setting(&self, key: &str) -> Result<Option<String>, UserDbError> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT value FROM settings WHERE key = ?1")?;
        let result = stmt
            .query_row(params![key], |row| row.get(0))
            .optional()?;
        Ok(result)
    }

    /// 设置键值项（不存在则创建，存在则覆盖）
    pub fn set_setting(&self, key: &str, value: &str) -> Result<(), UserDbError> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            r#"
            INSERT INTO settings (key, value)
            VALUES (?1, ?2)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            "#,
            params![key, value],
        )?;
        Ok(())
    }

    /// 保存项目的现场设备台账，项目已删除时拒绝写入以免留下孤立键。
    pub fn set_site_devices(&self, project_id: i64, value: &str) -> Result<(), UserDbError> {
        let conn = self.conn.lock().unwrap();
        let affected = conn.execute(
            r#"
            INSERT INTO settings (key, value)
            SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM projects WHERE id = ?3)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            "#,
            params![format!("{SITE_DEVICES_KEY_PREFIX}{project_id}"), value, project_id],
        )?;
        if affected == 0 {
            return Err(UserDbError::NotFoundEntity {
                entity: "项目",
                id: project_id,
            });
        }
        Ok(())
    }

    /// 列出键以 prefix 开头的全部设置项，按 key 升序
    ///
    /// prefix 为空字符串时返回全部设置项。SQL 采用参数绑定与精确子串匹配，不受通配符影响。
    pub fn list_settings_by_prefix(&self, prefix: &str) -> Result<Vec<(String, String)>, UserDbError> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            r#"
            SELECT key, value
            FROM settings
            WHERE substr(key, 1, length(?1)) = ?1
            ORDER BY key
            "#,
        )?;
        let rows = stmt.query_map(params![prefix], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r?);
        }
        Ok(list)
    }

    /// 统计指定时间前缀的使用情况
    ///
    /// 例如 "2026-10" 统计当月排查记录数、有反馈数及好评数。
    pub fn usage_stats(&self, created_at_prefix: &str) -> Result<UsageStats, UserDbError> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            r#"
            SELECT
                COUNT(*),
                COUNT(rating),
                COALESCE(SUM(CASE WHEN rating = 'up' THEN 1 ELSE 0 END), 0)
            FROM records
            WHERE substr(created_at, 1, length(?1)) = ?1
            "#,
        )?;

        let stats = stmt.query_row(params![created_at_prefix], |row| {
            let records_in_period: i64 = row.get(0)?;
            let rated: i64 = row.get(1)?;
            let helpful: i64 = row.get(2)?;
            Ok(UsageStats {
                records_in_period,
                rated,
                helpful,
            })
        })?;

        Ok(stats)
    }
}

/// 在给定事务里删除一条排查记录及其案例草稿（`delete_record` 和 `delete_session` 共用）
///
/// 返回被删除的 `records` 行数：0 表示记录不存在，此时草稿不动。
pub(crate) fn delete_record_tx(tx: &Transaction<'_>, id: i64) -> Result<usize, UserDbError> {
    let affected = tx.execute("DELETE FROM records WHERE id = ?1", params![id])?;
    if affected == 0 {
        return Ok(0);
    }

    for prefix in [CASE_DRAFT_KEY_PREFIX, "checklist:", "report_exported:"] {
        tx.execute("DELETE FROM settings WHERE key = ?1", [format!("{prefix}{id}")])?;
    }

    Ok(affected)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delete_project_removes_only_its_device_inventory() {
        let db = UserDb::open(Path::new(":memory:")).unwrap();
        let now = "2026-11-28T10:00:00+08:00";
        let first = db.create_project("项目 A", None, None, None, None, now).unwrap();
        let second = db.create_project("项目 B", None, None, None, None, now).unwrap();
        let first_key = format!("{SITE_DEVICES_KEY_PREFIX}{}", first.id);
        let second_key = format!("{SITE_DEVICES_KEY_PREFIX}{}", second.id);
        let adjacent_key = format!("{first_key}0");
        let inventory = r#"[{"name":"测试设备"}]"#;

        db.set_site_devices(first.id, "[]").unwrap();
        db.set_site_devices(first.id, inventory).unwrap();
        db.set_site_devices(second.id, inventory).unwrap();
        db.set_setting(&adjacent_key, "[]").unwrap();
        assert_eq!(db.get_setting(&first_key).unwrap().as_deref(), Some(inventory));

        assert!(db.delete_project(first.id).unwrap());
        assert_eq!(db.get_setting(&first_key).unwrap(), None);
        assert_eq!(db.get_setting(&second_key).unwrap().as_deref(), Some(inventory));
        assert_eq!(db.get_setting(&adjacent_key).unwrap().as_deref(), Some("[]"));
        assert!(!db.delete_project(first.id).unwrap());
        assert!(matches!(
            db.set_site_devices(first.id, inventory),
            Err(UserDbError::NotFoundEntity { entity: "项目", id }) if id == first.id
        ));
        assert_eq!(db.get_setting(&first_key).unwrap(), None);
    }
}
