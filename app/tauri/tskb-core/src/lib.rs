//! tskb-core: 资源包核心库
//!
//! 提供资源包读取、分词、检索与本地工单等核心能力。

pub mod analytics;
pub mod browse;
pub mod cases;
pub mod error;
pub mod local_cases;
pub mod pack;
pub mod params;
pub mod retrieval;
pub mod search;
pub mod sessions;
pub mod stats;
pub mod tokenizer;
pub mod userdb;

pub use retrieval::{TroubleshootRequest, FIXED_SAFETY_NOTICE};
pub use analytics::AnalyticsReport;
pub use browse::{DocumentInfo, OutlineEntry};
pub use cases::PackCase;
pub use error::PackError;
pub use local_cases::{LocalCase, LocalCases, SolvedTicket};
pub use pack::{Pack, PackMeta, SUPPORTED_FORMAT_VERSIONS};
pub use params::{extract_param_codes, ParamHit, MAX_LIST_PARAMETERS};
pub use retrieval::{retrieve, CaseHit, RetrievalResult};
pub use search::{ChunkHit, ContextChunk, FaultCodeHit, MAX_CONTEXT_CHUNKS};
pub use sessions::{
    Project, SessionDetail, SessionKind, SessionSummary, SessionTurn,
};
pub use stats::PackStats;
pub use tokenizer::{normalize_code, tokenize};
pub use userdb::{
    NewRecord, Rating, Record, RecordSummary, UsageStats, UserDb, UserDbError,
    USERDB_SCHEMA_VERSION,
};

mod ticket;
pub mod ai_storage;
pub use ai_storage::WorkbenchStats;
