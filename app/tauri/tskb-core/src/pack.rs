//! 资源包打开与元数据校验

use std::collections::HashMap;
use std::path::Path;

use rusqlite::{Connection, OpenFlags};

use crate::error::PackError;

/// 本软件支持的资源包格式版本列表
///
/// v3（D23）：`chunks.kind` 增加 `param` / `figure` / `table`，新增 `params` 表。
/// 读 v1、v2 时按第 5 节的兼容规则处理（没有 `params` 表，参数查询返回空）。
pub const SUPPORTED_FORMAT_VERSIONS: &[u32] = &[1, 2, 3];

/// 资源包元数据
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PackMeta {
    /// 资源包格式版本
    pub format_version: u32,
    /// 资源包唯一标识符
    pub pack_id: String,
    /// 资源包内容版本号
    pub pack_version: String,
    /// 资源包标题
    pub title: String,
    /// 覆盖的产品系列列表
    pub product_series: Vec<String>,
    /// 构建时间（ISO 8601）
    pub built_at: String,
    /// 构建工具及版本
    pub builder: String,
    /// 是否为演示资源包
    pub demo: bool,
}

/// The desktop fills this for hits served from a registered pack.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct PackSource {
    pub line: String,
    pub pack_id: String,
    pub pack_version: String,
    pub sha256: String,
    pub title: String,
    #[serde(default)]
    pub demo: bool,
}

/// 资源包句柄
pub struct Pack {
    /// 只读 SQLite 数据库连接，供内部检索模块使用
    #[allow(dead_code)]
    pub(crate) conn: Connection,
    /// 校验后的元数据
    meta: PackMeta,
}

impl std::fmt::Debug for Pack {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Pack")
            .field("meta", &self.meta)
            .finish()
    }
}

fn is_not_a_database_error(e: &rusqlite::Error) -> bool {
    match e {
        rusqlite::Error::SqliteFailure(ffi_err, msg) => {
            ffi_err.code == rusqlite::ErrorCode::NotADatabase
                || msg
                    .as_deref()
                    .map(|s| s.contains("file is not a database"))
                    .unwrap_or(false)
        }
        _ => e.to_string().contains("file is not a database"),
    }
}

fn read_meta_map(conn: &Connection) -> Result<HashMap<String, String>, PackError> {
    let mut stmt = match conn.prepare("SELECT key, value FROM meta") {
        Ok(s) => s,
        Err(e) => {
            let err_str = e.to_string();
            if is_not_a_database_error(&e) || err_str.contains("file is not a database") {
                return Err(PackError::NotAPack(err_str));
            }
            if err_str.contains("no such table: meta") {
                return Err(PackError::NotAPack("缺少 meta 表".to_string()));
            }
            return Err(PackError::Sqlite(e));
        }
    };

    let rows = match stmt.query_map([], |row| {
        let key: String = row.get(0)?;
        let value: String = row.get(1)?;
        Ok((key, value))
    }) {
        Ok(r) => r,
        Err(e) => {
            let err_str = e.to_string();
            if is_not_a_database_error(&e) || err_str.contains("file is not a database") {
                return Err(PackError::NotAPack(err_str));
            }
            return Err(PackError::Sqlite(e));
        }
    };

    let mut meta_map = HashMap::new();
    for row in rows {
        let (k, v) = match row {
            Ok(kv) => kv,
            Err(e) => {
                let err_str = e.to_string();
                if is_not_a_database_error(&e) || err_str.contains("file is not a database") {
                    return Err(PackError::NotAPack(err_str));
                }
                return Err(PackError::Sqlite(e));
            }
        };
        meta_map.insert(k, v);
    }
    Ok(meta_map)
}

impl Pack {
    /// Validate the read paths before replacing a working registered pack.
    pub fn validate_read_schema(&self, max_id: i64) -> Result<(), PackError> {
        self.list_documents()?;
        self.search_materials("tskb", None, None, 1)?;
        self.list_fault_codes(None, None, 1)?;
        self.list_cases(None, None, None, 1)?;
        if self.meta().format_version >= 3 {
            self.lookup_parameter("P00.00", None)?;
        }
        let mut tables = vec!["documents", "chunks", "cases"];
        if self.meta().format_version >= 3 {
            tables.push("params");
        }
        for table in tables {
            let query = format!(
                "SELECT EXISTS(SELECT 1 FROM {table} WHERE id < 1 OR id > ?1)"
            );
            let invalid: bool = self.conn.query_row(&query, [max_id], |row| row.get(0))?;
            if invalid {
                return Err(PackError::NotAPack(format!("{table} 的记录编号超出支持范围")));
            }
        }
        Ok(())
    }

    /// 以只读方式打开 `.tskb` 资源包并校验其元数据
    pub fn open(path: &Path) -> Result<Pack, PackError> {
        if !path.exists() {
            return Err(PackError::NotFound(path.to_path_buf()));
        }

        // 以只读方式打开 SQLite 数据库
        let conn = match Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY) {
            Ok(c) => c,
            Err(e) => {
                let err_str = e.to_string();
                if is_not_a_database_error(&e) || err_str.contains("file is not a database") {
                    return Err(PackError::NotAPack(err_str));
                }
                return Err(PackError::Sqlite(e));
            }
        };

        // 读取 meta 表中的所有键值对
        let mut meta_map = read_meta_map(&conn)?;

        // 1. 优先校验 format_version
        let format_version_raw = meta_map
            .remove("format_version")
            .ok_or_else(|| PackError::MissingMeta("format_version".to_string()))?;

        let format_version: u32 =
            format_version_raw
                .parse()
                .map_err(|_| PackError::InvalidMeta {
                    key: "format_version".to_string(),
                    value: format_version_raw.clone(),
                })?;

        let supported_max = *SUPPORTED_FORMAT_VERSIONS.iter().max().unwrap_or(&1);
        let supported_min = *SUPPORTED_FORMAT_VERSIONS.iter().min().unwrap_or(&1);

        if format_version > supported_max {
            return Err(PackError::FormatTooNew {
                found: format_version,
                supported_max,
            });
        }

        if format_version < supported_min {
            return Err(PackError::FormatTooOld {
                found: format_version,
                supported_min,
            });
        }

        // 2. 校验并提取其余 7 个必需字段
        let pack_id = meta_map
            .remove("pack_id")
            .ok_or_else(|| PackError::MissingMeta("pack_id".to_string()))?;

        let pack_version = meta_map
            .remove("pack_version")
            .ok_or_else(|| PackError::MissingMeta("pack_version".to_string()))?;

        let title = meta_map
            .remove("title")
            .ok_or_else(|| PackError::MissingMeta("title".to_string()))?;

        let product_series_raw = meta_map
            .remove("product_series")
            .ok_or_else(|| PackError::MissingMeta("product_series".to_string()))?;

        let built_at = meta_map
            .remove("built_at")
            .ok_or_else(|| PackError::MissingMeta("built_at".to_string()))?;

        let builder = meta_map
            .remove("builder")
            .ok_or_else(|| PackError::MissingMeta("builder".to_string()))?;

        let demo_raw = meta_map
            .remove("demo")
            .ok_or_else(|| PackError::MissingMeta("demo".to_string()))?;

        // 3. 解析 product_series (JSON 字符串数组)
        let product_series: Vec<String> =
            serde_json::from_str(&product_series_raw).map_err(|_| PackError::InvalidMeta {
                key: "product_series".to_string(),
                value: product_series_raw.clone(),
            })?;

        // 4. 解析 demo (布尔值)
        let demo = match demo_raw.as_str() {
            "true" => true,
            "false" => false,
            _ => {
                return Err(PackError::InvalidMeta {
                    key: "demo".to_string(),
                    value: demo_raw,
                });
            }
        };

        let meta = PackMeta {
            format_version,
            pack_id,
            pack_version,
            title,
            product_series,
            built_at,
            builder,
            demo,
        };

        Ok(Pack { conn, meta })
    }

    /// 获取资源包元数据
    pub fn meta(&self) -> &PackMeta {
        &self.meta
    }
}
