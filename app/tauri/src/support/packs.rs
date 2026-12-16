//! Read-only resource packs and stable JavaScript IDs.
//!
//! Which packs are in use is shared by all projects (`pack_library`). The numbers that saved
//! tickets use to refer to a pack version stay in each project's own catalog.

use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{File, OpenOptions},
    io::Read,
    os::windows::fs::OpenOptionsExt,
    path::Path,
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tskb_core::{Pack, PackMeta, PackStats, UserDb, pack::PackSource};

use super::{
    AppState,
    commands::{RecentPack, recent_for_restore},
    pack_library::SharedLibrary,
    pack_path, plain_entry,
};

const CATALOG_KEY: &str = "pack.slots";
const ID_STRIDE: i64 = 1 << 32;
const MAX_NAMESPACE: i64 = (1 << 21) - 1;
const NO_PACK: &str = "请先在「设置 → 资源包」中打开本机资料包";
const MISSING_SOURCE: &str = "原资料包或版本未加载，请在设置中核对后重试";

pub(super) fn aggregate_version<'a>(sources: impl Iterator<Item = (&'a str, &'a str)>) -> String {
    let mut digest = Sha256::new();
    for (line, sha256) in sources {
        digest.update(line);
        digest.update(sha256);
    }
    digest.finalize()[..8]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

#[derive(Debug, Copy, Clone, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Line {
    Vfd,
    Servo,
    Plc,
}

impl Line {
    fn name(self) -> &'static str {
        match self {
            Self::Vfd => "vfd",
            Self::Servo => "servo",
            Self::Plc => "plc",
        }
    }

    fn from_filter(value: &str) -> Result<Option<Self>, String> {
        match value {
            "all" => Ok(None),
            "vfd" => Ok(Some(Self::Vfd)),
            "servo" => Ok(Some(Self::Servo)),
            "plc" => Ok(Some(Self::Plc)),
            _ => Err("未知的资料包分类".into()),
        }
    }

    pub(super) fn for_pack(pack_id: &str) -> Option<Self> {
        match pack_id {
            "invt-vfd" | "invt-gd" => Some(Self::Vfd),
            "invt-servo" => Some(Self::Servo),
            "invt-plc" => Some(Self::Plc),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PackMetaDto {
    pub pack_id: String,
    pub pack_version: String,
    pub title: String,
    pub product_series: Vec<String>,
    pub built_at: String,
    pub format_version: u32,
    pub demo: bool,
}

impl From<&PackMeta> for PackMetaDto {
    fn from(meta: &PackMeta) -> Self {
        Self {
            pack_id: meta.pack_id.clone(),
            pack_version: meta.pack_version.clone(),
            title: meta.title.clone(),
            product_series: meta.product_series.clone(),
            built_at: meta.built_at.clone(),
            format_version: meta.format_version,
            demo: meta.demo,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct PackMember {
    #[serde(flatten)]
    pub meta: PackMetaDto,
    pub line: Line,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PackInfoDto {
    #[serde(flatten)]
    pub meta: PackMetaDto,
    pub members: Vec<PackMember>,
    pub filter: &'static str,
}

#[derive(Serialize)]
pub struct PackSlot {
    line: Line,
    path: String,
    info: Option<PackMetaDto>,
    sha256: String,
    error: Option<String>,
    stats: Option<PackStats>,
}

#[derive(Serialize)]
pub struct RestoreResult {
    path: Option<String>,
    info: Option<PackInfoDto>,
    error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
struct Identity {
    line: Line,
    pack_id: String,
    pack_version: String,
    sha256: String,
    #[serde(default)]
    demo: bool,
}

#[derive(Clone, Deserialize, Serialize)]
struct Registration {
    path: String,
    namespace: Option<i64>,
}

/// The index in identities is never reused, including after removal or restart.
#[derive(Default, Deserialize, Serialize)]
pub(super) struct Catalog {
    slots: BTreeMap<Line, Registration>,
    identities: Vec<Identity>,
}

impl Catalog {
    fn read(db: &UserDb) -> Result<Option<Self>, String> {
        db.get_setting(CATALOG_KEY)
            .map_err(|e| e.to_string())?
            .map(|json| serde_json::from_str(&json).map_err(|e| format!("资料包登记无法读取：{e}")))
            .transpose()
    }

    fn write(&self, db: &UserDb) -> Result<(), String> {
        db.set_setting(
            CATALOG_KEY,
            &serde_json::to_string(self).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())
    }

    fn for_legacy(db: &UserDb) -> Result<Self, String> {
        let mut catalog = Self::default();
        if let Some(path) = db
            .get_setting("last_pack_path")
            .map_err(|e| e.to_string())?
            .filter(|path| !path.is_empty())
        {
            let candidate = Candidate::open(&path).ok();
            let line = candidate
                .as_ref()
                .and_then(|item| Line::for_pack(&item.pack.meta().pack_id))
                .unwrap_or(Line::Vfd);
            let namespace = candidate
                .as_ref()
                .map(|item| catalog.namespace(&item.identity(line)))
                .transpose()?;
            catalog.slots.insert(line, Registration { path, namespace });
        }
        Ok(catalog)
    }

    pub(super) fn read_or_legacy(db: &UserDb) -> Result<Self, String> {
        match Self::read(db)? {
            Some(catalog) => Ok(catalog),
            None => Self::for_legacy(db),
        }
    }

    /// Take over slots of a project catalog that this one does not fill yet.
    pub(super) fn adopt(&mut self, other: &Self, existing: bool) {
        for (&line, entry) in &other.slots {
            let identity = entry.namespace.and_then(|id| other.identity(id));
            if self.slots.contains_key(&line)
                || Path::new(&entry.path).is_file() != existing
                || self.conflict(line, &entry.path, identity).is_err()
            {
                continue;
            }
            let Ok(namespace) = identity.map(|item| self.namespace(item)).transpose() else {
                continue;
            };
            self.slots.insert(
                line,
                Registration {
                    path: entry.path.clone(),
                    namespace,
                },
            );
        }
    }

    /// One package serves one line, and a demo package never joins others.
    fn conflict(&self, line: Line, path: &str, identity: Option<&Identity>) -> Result<(), String> {
        for (&other, entry) in &self.slots {
            if other == line {
                continue;
            }
            let known = entry.namespace.and_then(|id| self.identity(id));
            if identity.is_some_and(|item| item.demo) || known.is_some_and(|item| item.demo) {
                return Err("演示包仅能单独加载，请先移除其他资料包".into());
            }
            let same = |a: &Identity, b: &Identity| a.pack_id == b.pack_id || a.sha256 == b.sha256;
            if entry.path.eq_ignore_ascii_case(path)
                || identity.zip(known).is_some_and(|(a, b)| same(a, b))
            {
                return Err("此资料包已登记在其他位置".into());
            }
        }
        Ok(())
    }

    /// The number this project uses for a pack version, saved before anything refers to it.
    fn project_namespace(db: &UserDb, identity: &Identity) -> Result<i64, String> {
        let saved = Self::read(db)?;
        // A legacy catalog must be stored too, or its numbers could be issued again.
        let known = saved.as_ref().map(|item| item.identities.len());
        let mut catalog = saved.map_or_else(|| Self::for_legacy(db), Ok)?;
        let namespace = catalog.namespace(identity)?;
        if Some(catalog.identities.len()) != known {
            catalog.write(db)?;
        }
        Ok(namespace)
    }

    fn identity(&self, namespace: i64) -> Option<&Identity> {
        (namespace > 0 && namespace <= MAX_NAMESPACE)
            .then(|| self.identities.get((namespace - 1) as usize))
            .flatten()
    }

    fn namespace(&mut self, identity: &Identity) -> Result<i64, String> {
        for (index, previous) in self.identities.iter().enumerate() {
            if previous.pack_id == identity.pack_id
                && previous.pack_version == identity.pack_version
            {
                if previous.sha256 != identity.sha256 || previous.demo != identity.demo {
                    return Err("相同资料包编号和版本已登记过不同内容，请核对发布版本".into());
                }
                if previous.line == identity.line {
                    return Ok(index as i64 + 1);
                }
            }
        }
        let next = self.identities.len() as i64 + 1;
        if next > MAX_NAMESPACE {
            return Err("资料包版本编号已用完".into());
        }
        self.identities.push(identity.clone());
        Ok(next)
    }
}

struct Candidate {
    pack: Pack,
    sha256: String,
    stats: PackStats,
    // Keep the file read-locked for the lifetime of the SQLite handle. A file changer
    // cannot silently change the bytes represented by an already-issued identity.
    _file: File,
}

impl Candidate {
    fn verify_sealed(path: &Path) -> Result<(), String> {
        for suffix in ["-journal", "-wal", "-shm"] {
            let mut sidecar = path.as_os_str().to_os_string();
            sidecar.push(suffix);
            if plain_entry(Path::new(&sidecar))?.is_some() {
                return Err("资料包有未封存的 SQLite 日志，请选用已打包文件".into());
            }
        }
        Ok(())
    }

    fn open(path: &str) -> Result<Self, String> {
        let path = Path::new(path);
        pack_path(path)?;
        let mut file = OpenOptions::new()
            .read(true)
            .share_mode(1) // FILE_SHARE_READ
            .open(path)
            .map_err(|e| format!("无法锁定资料包进行只读访问：{e}"))?;
        Self::verify_sealed(path)?;
        let pack = Pack::open(path).map_err(|e| e.to_string())?;
        let stats = pack
            .stats()
            .map_err(|e| format!("资料包数据结构不可用：{e}"))?;
        pack.validate_read_schema(ID_STRIDE - 1)
            .map_err(|e| format!("资料包数据结构不可用：{e}"))?;
        Self::verify_sealed(path)?;
        let mut digest = Sha256::new();
        let mut buffer = [0u8; 64 * 1024];
        loop {
            let read = file
                .read(&mut buffer)
                .map_err(|e| format!("无法核对资料包内容：{e}"))?;
            if read == 0 {
                break;
            }
            digest.update(&buffer[..read]);
        }
        let sha256 = digest
            .finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        Ok(Self {
            pack,
            sha256,
            stats,
            _file: file,
        })
    }

    fn verify_line(&self, line: Line, explicit_or_registered: bool) -> Result<(), String> {
        match Line::for_pack(&self.pack.meta().pack_id) {
            Some(expected) if expected == line => Ok(()),
            None if explicit_or_registered => Ok(()),
            Some(_) => Err("资料包的产品分类与所选位置不一致".into()),
            None => Err("资料包编号未声明变频器、伺服或 PLC 产品分类".into()),
        }
    }

    fn identity(&self, line: Line) -> Identity {
        Identity {
            line,
            pack_id: self.pack.meta().pack_id.clone(),
            pack_version: self.pack.meta().pack_version.clone(),
            sha256: self.sha256.clone(),
            demo: self.pack.meta().demo,
        }
    }
}

pub(super) struct LoadedPack {
    line: Line,
    namespace: i64,
    candidate: Candidate,
}

impl LoadedPack {
    pub(super) fn line(&self) -> Line {
        self.line
    }

    pub(super) fn pack(&self) -> &Pack {
        &self.candidate.pack
    }

    pub(super) fn sha256(&self) -> &str {
        &self.candidate.sha256
    }

    pub(super) fn has_series(&self, series: &str) -> bool {
        !series.trim().is_empty()
            && self
                .pack()
                .meta()
                .product_series
                .iter()
                .any(|item| item == series)
    }

    pub(super) fn source(&self) -> PackSource {
        let meta = self.pack().meta();
        PackSource {
            line: self.line.name().into(),
            pack_id: meta.pack_id.clone(),
            pack_version: meta.pack_version.clone(),
            sha256: self.sha256().to_string(),
            title: meta.title.clone(),
            demo: meta.demo,
        }
    }

    pub(super) fn encode_id(&self, local: i64) -> Result<i64, String> {
        if !(1..ID_STRIDE).contains(&local) {
            return Err("资料包记录编号超出支持范围".into());
        }
        Ok(self.namespace * ID_STRIDE + local)
    }

    fn member(&self) -> PackMember {
        PackMember {
            meta: self.pack().meta().into(),
            line: self.line,
            sha256: self.sha256().to_string(),
        }
    }
}

#[derive(Default)]
pub(super) struct PackLibrary {
    loaded: BTreeMap<Line, LoadedPack>,
    failures: BTreeMap<Line, String>,
    filter: Option<Line>,
}

impl PackLibrary {
    #[cfg(test)]
    pub(super) fn invalidate_digest_for_test(&mut self, line: Line) {
        self.loaded.get_mut(&line).unwrap().candidate.sha256 = "0".repeat(64);
    }

    pub(super) fn selected(&self) -> impl Iterator<Item = &LoadedPack> {
        self.loaded
            .values()
            .filter(|item| self.filter.is_none_or(|line| item.line == line))
    }

    pub(super) fn all(&self) -> impl Iterator<Item = &LoadedPack> {
        self.loaded.values()
    }

    pub(super) fn require_selected(&self) -> Result<impl Iterator<Item = &LoadedPack>, String> {
        if self.selected().next().is_none() {
            return Err(NO_PACK.into());
        }
        Ok(self.selected())
    }

    pub(super) fn resolve(&self, id: i64) -> Result<(&LoadedPack, i64), String> {
        let namespace = id / ID_STRIDE;
        let local = id % ID_STRIDE;
        if local <= 0 || !(0..=MAX_NAMESPACE).contains(&namespace) {
            return Err("资料包记录编号无效".into());
        }
        let item = if namespace > 0 {
            self.all().find(|item| item.namespace == namespace)
        } else {
            self.loaded
                .get(&Line::Vfd)
                .filter(|item| item.pack().meta().pack_id != "invt-vfd")
        };
        item.map(|item| (item, local))
            .ok_or_else(|| MISSING_SOURCE.into())
    }

    pub(super) fn info(&self) -> Option<PackInfoDto> {
        let selected: Vec<_> = self.selected().map(LoadedPack::member).collect();
        let first = selected.first()?;
        let mut meta = first.meta.clone();
        if selected.len() > 1 {
            let mut seen = BTreeSet::new();
            meta.pack_id = "multi-pack".into();
            meta.pack_version = aggregate_version(
                selected
                    .iter()
                    .map(|item| (item.line.name(), item.sha256.as_str())),
            );
            meta.title = format!("全部资料 · {} 个产品包", selected.len());
            meta.product_series = selected
                .iter()
                .flat_map(|item| item.meta.product_series.iter())
                .filter(|series| seen.insert(*series))
                .cloned()
                .collect();
            meta.built_at = selected
                .iter()
                .map(|item| item.meta.built_at.as_str())
                .max()
                .unwrap_or("")
                .into();
            meta.format_version = selected
                .iter()
                .map(|item| item.meta.format_version)
                .max()
                .unwrap_or(1);
            meta.demo = false; // Installation never permits mixing demo and other packages.
        }
        Some(PackInfoDto {
            meta,
            members: self.all().map(LoadedPack::member).collect(),
            filter: self.filter.map_or("all", Line::name),
        })
    }
}

fn install(
    state: &mut AppState,
    path: String,
    line: Option<Line>,
    recent: Option<&RecentPack>,
) -> Result<PackInfoDto, String> {
    let candidate = Candidate::open(&path)?;
    if let Some(recent) = recent {
        recent.verify(candidate.pack.meta(), &candidate.sha256)?;
    }
    let target = line
        .or_else(|| Line::for_pack(&candidate.pack.meta().pack_id))
        .ok_or("资料包编号未声明产品分类，请在设置中指定加载位置")?;
    candidate.verify_line(target, line.is_some())?;
    let mut shared = SharedLibrary::read(&state.root)?;
    let identity = candidate.identity(target);
    shared.catalog.conflict(target, &path, Some(&identity))?;
    let shared_namespace = shared.catalog.namespace(&identity)?;
    let namespace = Catalog::project_namespace(&state.userdb, &identity)?;
    shared.catalog.slots.insert(
        target,
        Registration {
            path: path.clone(),
            namespace: Some(shared_namespace),
        },
    );
    shared.remember(RecentPack::opened(
        &path,
        &candidate.pack.meta().into(),
        &candidate.sha256,
    ));
    shared.write(&state.root)?;
    state.packs.loaded.insert(
        target,
        LoadedPack {
            line: target,
            namespace,
            candidate,
        },
    );
    state.packs.failures.remove(&target);
    state.packs.filter = None;
    Ok(state.packs.info().expect("a package was installed"))
}

pub fn open_pack(state: &mut AppState, path: String) -> Result<PackInfoDto, String> {
    install(state, path, None, None)
}

pub fn install_pack(
    state: &mut AppState,
    line: Line,
    path: String,
) -> Result<Option<PackInfoDto>, String> {
    install(state, path, Some(line), None).map(Some)
}

pub fn restore_recent_pack(
    state: &mut AppState,
    line: Line,
    path: String,
    pack_id: String,
    pack_version: String,
) -> Result<Option<PackInfoDto>, String> {
    let recent = recent_for_restore(state, &path, &pack_id, &pack_version)?;
    install(state, path, Some(line), Some(&recent)).map(Some)
}

pub fn remove_pack(state: &mut AppState, line: Line) -> Result<Option<PackInfoDto>, String> {
    let mut shared = SharedLibrary::read(&state.root)?;
    shared.catalog.slots.remove(&line);
    shared.write(&state.root)?;
    state.packs.loaded.remove(&line);
    state.packs.failures.remove(&line);
    state.packs.filter = None;
    Ok(state.packs.info())
}

pub fn select_pack_line(state: &mut AppState, line: String) -> Result<Option<PackInfoDto>, String> {
    let filter = Line::from_filter(&line)?;
    if filter.is_some_and(|line| !state.packs.loaded.contains_key(&line)) {
        return Err("该分类的资料包尚未加载".into());
    }
    state.packs.filter = filter;
    Ok(state.packs.info())
}

pub fn current_pack(state: &AppState) -> Result<Option<PackInfoDto>, String> {
    Ok(state.packs.info())
}

pub fn pack_slots(state: &AppState) -> Result<Vec<PackSlot>, String> {
    let catalog = SharedLibrary::read(&state.root)?.catalog;
    Ok(catalog
        .slots
        .iter()
        .map(|(&line, entry)| {
            let loaded = state.packs.loaded.get(&line);
            PackSlot {
                line,
                path: entry.path.clone(),
                info: loaded.map(|item| item.pack().meta().into()),
                sha256: entry
                    .namespace
                    .and_then(|id| catalog.identity(id))
                    .map(|item| item.sha256.clone())
                    .unwrap_or_default(),
                error: state
                    .packs
                    .failures
                    .get(&line)
                    .cloned()
                    .or_else(|| loaded.is_none().then(|| "资料包尚未加载".into())),
                stats: loaded.map(|item| item.candidate.stats.clone()),
            }
        })
        .collect())
}

fn restore_candidate(
    catalog: &mut Catalog,
    userdb: &UserDb,
    line: Line,
    entry: &mut Registration,
) -> Result<LoadedPack, String> {
    let candidate = Candidate::open(&entry.path)?;
    candidate.verify_line(line, true)?;
    let identity = candidate.identity(line);
    if let Some(number) = entry.namespace {
        if catalog.identity(number) != Some(&identity) {
            return Err("登记的资料包内容已变更，请手动核对并更新".into());
        }
    } else {
        entry.namespace = Some(catalog.namespace(&identity)?);
    }
    Ok(LoadedPack {
        line,
        namespace: Catalog::project_namespace(userdb, &identity)?,
        candidate,
    })
}

pub fn restore_last_pack(state: &mut AppState) -> Result<RestoreResult, String> {
    let mut shared = SharedLibrary::read(&state.root)?;
    let mut changed = false;
    let catalog = &mut shared.catalog;
    let mut library = PackLibrary {
        filter: state.packs.filter,
        ..Default::default()
    };
    for (line, mut entry) in catalog.slots.clone() {
        let unnumbered = entry.namespace.is_none();
        match restore_candidate(catalog, &state.userdb, line, &mut entry) {
            Ok(item) if item.pack().meta().demo && catalog.slots.len() > 1 => {
                library
                    .failures
                    .insert(line, "演示包仅能单独加载，请先移除其他资料包".into());
            }
            Ok(item) => {
                if unnumbered {
                    catalog.slots.insert(line, entry);
                    changed = true;
                }
                library.loaded.insert(line, item);
            }
            Err(error) => {
                library.failures.insert(line, error);
            }
        }
    }
    if library
        .filter
        .is_some_and(|line| !library.loaded.contains_key(&line))
    {
        library.filter = None;
    }
    let path = catalog
        .slots
        .get(&Line::Vfd)
        .map(|entry| entry.path.clone())
        .or_else(|| {
            catalog
                .slots
                .values()
                .next()
                .map(|entry| entry.path.clone())
        });
    if changed {
        shared.write(&state.root)?;
    }
    let result = RestoreResult {
        path,
        info: library.info(),
        error: if library.loaded.is_empty() {
            library.failures.values().next().cloned()
        } else {
            None
        },
    };
    state.packs = library;
    Ok(result)
}

pub fn pack_stats(state: &AppState) -> Result<PackStats, String> {
    let mut stats = state
        .packs
        .require_selected()?
        .map(|item| item.candidate.stats.clone());
    let mut total = stats.next().expect("a package is selected");
    for item in stats {
        total.documents += item.documents;
        total.manuals += item.manuals;
        total.fault_tables += item.fault_tables;
        total.app_notes += item.app_notes;
        total.faqs += item.faqs;
        total.case_documents += item.case_documents;
        total.cases += item.cases;
        total.fault_codes += item.fault_codes;
        total.chunks += item.chunks;
    }
    Ok(total)
}
