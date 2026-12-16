//! 设备工单来源只作内部快照，不参与检索或客户文档生成。

use super::{load_session, map_session, SessionSummary, SELECT_SESSION};
use crate::{NewRecord, UserDb, UserDbError};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeviceSource {
    pub workspace_id: String,
    pub workspace_name: String,
    pub device_id: String,
    pub revision: String,
    pub code: String,
    pub name: String,
    pub brand: String,
    pub model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub evidence: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reference: Option<String>,
}

/// 建单时由本机检索内核生成，不接受界面传入的包身份或对外索引。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct DeviceScope {
    pub pack_id: String,
    pub pack_version: String,
    pub sha256: String,
    pub series: Option<String>,
    pub document_id: Option<i64>,
    pub basis: Option<String>,
}

fn is_hex_id(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn validate_key(workspace_id: &str, device_id: &str) -> Result<(), UserDbError> {
    if !(workspace_id == "local" || is_hex_id(workspace_id, 32)) || !is_hex_id(device_id, 12) {
        return Err(UserDbError::InvalidInput(
            "设备所属项目或设备标识无效".into(),
        ));
    }
    Ok(())
}

impl DeviceSource {
    fn validate(&self) -> Result<(), UserDbError> {
        validate_key(&self.workspace_id, &self.device_id)?;
        if !is_hex_id(&self.revision, 24) {
            return Err(UserDbError::InvalidInput("设备台账版本无效".into()));
        }
        for (label, value, required, limit) in [
            ("项目名称", self.workspace_name.as_str(), true, 512),
            ("设备编号", self.code.as_str(), true, 80),
            ("设备名称", self.name.as_str(), true, 120),
            ("品牌", self.brand.as_str(), false, 80),
            ("型号", self.model.as_str(), false, 80),
            (
                "内部证据",
                self.evidence.as_deref().unwrap_or_default(),
                false,
                4000,
            ),
            (
                "内部出处",
                self.reference.as_deref().unwrap_or_default(),
                false,
                2200,
            ),
        ] {
            if required && value.trim().is_empty() {
                return Err(UserDbError::InvalidInput(format!("{label}不能为空")));
            }
            if value.chars().count() > limit {
                return Err(UserDbError::InvalidInput(format!(
                    "{label}不能超过 {limit} 字"
                )));
            }
        }
        Ok(())
    }
}

impl UserDb {
    pub fn create_device_ticket(
        &self,
        source: &DeviceSource,
        title: &str,
        record: &NewRecord,
        scope: Option<&DeviceScope>,
    ) -> Result<SessionSummary, UserDbError> {
        source.validate()?;
        let title = title.trim();
        if title.is_empty() || title.chars().count() > 512 {
            return Err(UserDbError::InvalidInput(
                "请填写 1 至 512 字的工单标题".into(),
            ));
        }
        let json = serde_json::to_string(source)
            .map_err(|_| UserDbError::InvalidInput("无法保存设备来源".into()))?;
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT INTO sessions (kind, title, created_at, updated_at)
             VALUES ('troubleshoot', ?1, ?2, ?2)",
            params![title, record.created_at],
        )?;
        let id = tx.last_insert_rowid();
        Self::append_troubleshoot_tx(&tx, id, record)?;
        tx.execute(
            "INSERT INTO device_ticket_sources (session_id, source_json) VALUES (?1, ?2)",
            params![id, json],
        )?;
        if let Some(scope) = scope {
            tx.execute(
                "INSERT INTO device_ticket_scopes
                 (session_id, pack_id, pack_version, sha256, series, document_id, basis)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    id,
                    scope.pack_id,
                    scope.pack_version,
                    scope.sha256,
                    scope.series,
                    scope.document_id,
                    scope.basis
                ],
            )?;
        }
        let summary = load_session(&tx, id)?
            .ok_or(UserDbError::NotFoundEntity {
                entity: "工单", id
            })?;
        tx.commit()?;
        Ok(summary)
    }

    pub fn list_device_tickets(
        &self,
        workspace_id: &str,
        device_id: &str,
    ) -> Result<Vec<SessionSummary>, UserDbError> {
        validate_key(workspace_id, device_id)?;
        let conn = self.conn.lock().unwrap();
        let sql = format!(
            "{SELECT_SESSION}
             JOIN device_ticket_sources d ON d.session_id = s.id
             WHERE d.workspace_id = ?1 AND d.device_id = ?2
             ORDER BY s.updated_at DESC, s.id DESC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![workspace_id, device_id], map_session)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn ticket_source(&self, session_id: i64) -> Result<Option<DeviceSource>, UserDbError> {
        let conn = self.conn.lock().unwrap();
        let json: Option<String> = conn
            .query_row(
                "SELECT source_json FROM device_ticket_sources WHERE session_id = ?1",
                [session_id],
                |row| row.get(0),
            )
            .optional()?;
        json.map(|raw| {
            let source: DeviceSource = serde_json::from_str(&raw)
                .map_err(|_| UserDbError::InvalidInput("无法识别设备工单来源".into()))?;
            source.validate()?;
            Ok(source)
        })
        .transpose()
    }

    /// 普通工单返回 None。无包建单或旧设备工单返回空范围，禁止回退为普通的跨系列查询。
    pub fn ticket_scope(&self, session_id: i64) -> Result<Option<DeviceScope>, UserDbError> {
        let conn = self.conn.lock().unwrap();
        let result = conn.query_row(
            "SELECT s.pack_id, s.pack_version, s.sha256, s.series, s.document_id, s.basis
             FROM device_ticket_sources d LEFT JOIN device_ticket_scopes s ON s.session_id = d.session_id
             WHERE d.session_id = ?1",
            [session_id],
            |row| {
                let Some(sha256) = row.get::<_, Option<String>>(2)? else {
                    return Ok(DeviceScope::default());
                };
                Ok(DeviceScope {
                    pack_id: row.get(0)?,
                    pack_version: row.get(1)?,
                    sha256,
                    series: row.get(3)?,
                    document_id: row.get(4)?,
                    basis: row.get(5)?,
                })
            },
        ).optional()?;
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::SessionKind;

    const NOW: &str = "2026-12-15T15:30:00+08:00";

    fn source() -> DeviceSource {
        DeviceSource {
            workspace_id: "local".into(),
            workspace_name: "演示项目".into(),
            device_id: "123456789abc".into(),
            revision: "a".repeat(24),
            code: "测试编号".into(),
            name: "演示设备".into(),
            brand: String::new(),
            model: String::new(),
            evidence: Some("仅内部显示".into()),
            reference: None,
        }
    }

    fn record() -> NewRecord {
        NewRecord {
            created_at: NOW.into(),
            mode: "retrieval".into(),
            model: None,
            fault_code: None,
            load_type: None,
            symptom: "演示记录".into(),
            result_json: "{}".into(),
            pack_id: None,
            pack_version: None,
        }
    }

    #[test]
    fn source_failure_rolls_back_ticket_turn_and_record() {
        let db = UserDb::open(std::path::Path::new(":memory:")).unwrap();
        db.conn
            .lock()
            .unwrap()
            .execute_batch(
                "CREATE TRIGGER fail_link BEFORE INSERT ON device_ticket_sources
             BEGIN SELECT RAISE(ABORT,'link failed'); END;",
            )
            .unwrap();
        let error = db
            .create_device_ticket(&source(), "演示", &record(), None)
            .unwrap_err();
        assert!(error.to_string().contains("link failed"));
        for table in [
            "sessions",
            "records",
            "session_turns",
            "device_ticket_sources",
        ] {
            let count: i64 = db
                .conn
                .lock()
                .unwrap()
                .query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(count, 0, "{table}");
        }
    }

    #[test]
    fn any_scope_failure_rolls_back_entire_device_ticket() {
        let db = UserDb::open(std::path::Path::new(":memory:")).unwrap();
        db.conn
            .lock()
            .unwrap()
            .execute_batch(
                "CREATE TRIGGER fail_scope BEFORE INSERT ON device_ticket_scopes
             BEGIN SELECT RAISE(ABORT, 'scope failed'); END;",
            )
            .unwrap();
        let scope = DeviceScope {
            series: Some("演示".into()),
            sha256: "a".repeat(64),
            ..DeviceScope::default()
        };
        let error = db
            .create_device_ticket(&source(), "测试", &record(), Some(&scope))
            .unwrap_err();
        assert!(error.to_string().contains("scope failed"));
        assert!(db.list_sessions(None, 10).unwrap().is_empty());
        assert!(db.list_records(10).unwrap().is_empty());
        assert!(db.ticket_source(1).unwrap().is_none());
    }

    #[test]
    fn v2_extension_preserves_existing_sessions_and_deleted_ids_are_safe_to_reuse() {
        let dir = std::env::current_exe()
            .unwrap()
            .parent()
            .unwrap()
            .join(format!("support-v2-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("test.db");
        let previous = UserDb::open(&path).unwrap();
        previous
            .conn
            .lock()
            .unwrap()
            .execute_batch("DROP TABLE device_ticket_scopes; DROP TABLE device_ticket_sources")
            .unwrap();
        let old = previous
            .create_session(SessionKind::Troubleshoot, None, "旧工单", NOW)
            .unwrap();
        previous.append_troubleshoot(old.id, &record()).unwrap();
        let before = previous.get_session(old.id).unwrap();
        drop(previous);
        let db = UserDb::open(&path).unwrap();
        assert_eq!(db.get_session(old.id).unwrap(), before);
        assert!(db.ticket_source(old.id).unwrap().is_none());
        let device = source();
        let ticket = db
            .create_device_ticket(&device, "新工单", &record(), None)
            .unwrap();
        db.conn
            .lock()
            .unwrap()
            .execute_batch("DROP TABLE device_ticket_scopes")
            .unwrap();
        drop(db);
        let db = UserDb::open(&path).unwrap();
        assert_eq!(db.ticket_source(ticket.id).unwrap(), Some(device.clone()));
        assert_eq!(
            db.ticket_scope(ticket.id).unwrap(),
            Some(DeviceScope::default())
        );
        assert!(db.delete_session(ticket.id).unwrap());
        let reused = db
            .create_session(SessionKind::Troubleshoot, None, "普通工单", NOW)
            .unwrap();
        assert_eq!(reused.id, ticket.id);
        assert!(db.ticket_source(reused.id).unwrap().is_none());
        assert!(db.ticket_scope(reused.id).unwrap().is_none());
        assert!(db
            .list_device_tickets("local", &device.device_id)
            .unwrap()
            .is_empty());
        assert_eq!(db.get_session(old.id).unwrap(), before);
    }
}
