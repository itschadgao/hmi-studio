//! 资源包错误定义

use std::fmt;
use std::path::PathBuf;

/// 资源包操作错误
#[derive(Debug)]
pub enum PackError {
    /// 资源包文件不存在
    NotFound(PathBuf),
    /// 不是 SQLite 文件，或者没有 meta 表
    NotAPack(String),
    /// 缺少必需的元数据键名
    MissingMeta(String),
    /// 元数据值格式无效（如 format_version 不是整数、product_series 不是 JSON 数组、demo 不是 true/false）
    InvalidMeta { key: String, value: String },
    /// 资源包格式版本过新
    FormatTooNew { found: u32, supported_max: u32 },
    /// 资源包格式版本过旧
    FormatTooOld { found: u32, supported_min: u32 },
    /// 底层 SQLite 错误
    Sqlite(rusqlite::Error),
}

impl fmt::Display for PackError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PackError::NotFound(path) => {
                write!(f, "资源包文件不存在: {}", path.display())
            }
            PackError::NotAPack(msg) => {
                write!(f, "不是有效的资源包: {}", msg)
            }
            PackError::MissingMeta(key) => {
                write!(f, "资源包缺少必需的元数据键: {}", key)
            }
            PackError::InvalidMeta { key, value } => {
                write!(f, "资源包元数据无效: {} = {}", key, value)
            }
            PackError::FormatTooNew {
                found,
                supported_max,
            } => {
                write!(
                    f,
                    "资源包格式版本 {} 高于本软件支持的 {}，请升级软件",
                    found, supported_max
                )
            }
            PackError::FormatTooOld {
                found,
                supported_min,
            } => {
                write!(
                    f,
                    "资源包格式版本 {} 低于本软件支持的 {}，请更新资源包",
                    found, supported_min
                )
            }
            PackError::Sqlite(err) => {
                write!(f, "数据库错误: {}", err)
            }
        }
    }
}

impl std::error::Error for PackError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            PackError::Sqlite(err) => Some(err),
            _ => None,
        }
    }
}

impl From<rusqlite::Error> for PackError {
    fn from(err: rusqlite::Error) -> Self {
        PackError::Sqlite(err)
    }
}
