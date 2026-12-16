//! The resource packs registered on this computer, shared by every support project.

use std::{
    collections::BTreeMap,
    fs, io,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use tskb_core::UserDb;

use super::{
    Registration, commands,
    commands::RecentPack,
    packs::{Catalog, Line},
    plain_entry, read_identity,
};

const FILE: &str = "packs.json";
const RECENT_PER_LINE: usize = 8;

#[derive(Default, Deserialize, Serialize)]
pub(super) struct SharedLibrary {
    pub(super) catalog: Catalog,
    pub(super) recent: Vec<RecentPack>,
}

impl SharedLibrary {
    pub(super) fn read(root: &Path) -> Result<Self, String> {
        let path = root.join(FILE);
        if plain_entry(&path)?.is_none() {
            let library = Self::collect(root);
            library.write(root)?;
            return Ok(library);
        }
        let explain =
            |reason: String| format!("资源包登记无法读取（{}）：{reason}", path.display());
        let content = fs::read(&path).map_err(|e| explain(e.to_string()))?;
        serde_json::from_slice(&content).map_err(|e| explain(e.to_string()))
    }

    pub(super) fn write(&self, root: &Path) -> Result<(), String> {
        let content = serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?;
        let path = root.join(FILE);
        plain_entry(&path)?;
        let draft = root.join(format!("{FILE}.tmp"));
        plain_entry(&draft)?;
        let save = || -> io::Result<()> {
            fs::write(&draft, content)?;
            fs::rename(&draft, &path)
        };
        save().map_err(|e| format!("无法保存资源包登记：{e}"))
    }

    pub(super) fn remember(&mut self, entry: RecentPack) {
        self.recent.retain(|item| !item.same_path(&entry));
        self.recent.insert(0, entry);
        self.trim();
    }

    fn trim(&mut self) {
        self.recent.sort_by(|a, b| b.opened_at().cmp(a.opened_at()));
        let mut counts = BTreeMap::new();
        self.recent.retain(|item| {
            let count = counts.entry(Line::for_pack(item.pack_id())).or_insert(0);
            *count += 1;
            *count <= RECENT_PER_LINE
        });
    }

    /// Versions up to 0.4.12 registered packs per project. Gather them once, the most recently
    /// used project first. A project that cannot be read never blocks the others.
    fn collect(root: &Path) -> Self {
        let mut library = Self::default();
        let mut projects: Vec<_> = fs::read_dir(root)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| Self::project_database(&entry.path()))
            .collect();
        projects.sort_by(|a, b| b.0.cmp(&a.0));
        let sources: Vec<_> = projects
            .iter()
            .filter_map(|(_, path)| {
                let db = UserDb::open(path).ok()?;
                let catalog = Catalog::read_or_legacy(&db).unwrap_or_default();
                Some((catalog, commands::read_recent(&db).unwrap_or_default()))
            })
            .collect();
        // A file that still exists wins over a newer registration whose file is gone.
        for existing in [true, false] {
            for (catalog, _) in &sources {
                library.catalog.adopt(catalog, existing);
            }
        }
        for entry in sources.into_iter().flat_map(|(_, recent)| recent) {
            match library
                .recent
                .iter_mut()
                .find(|item| item.same_path(&entry))
            {
                Some(known) if known.opened_at() < entry.opened_at() => *known = entry,
                Some(_) => {}
                None => library.recent.push(entry),
            }
        }
        library.trim();
        library
    }

    fn project_database(dir: &Path) -> Option<(std::time::SystemTime, PathBuf)> {
        plain_entry(dir).ok()??;
        let entry: Registration = read_identity(&dir.join("project.json")).ok()?;
        if !entry.registered || dir.file_name()? != entry.id.as_str() {
            return None;
        }
        let path = dir.join("userdata.db");
        let meta = plain_entry(&path).ok()??;
        meta.is_file().then_some(())?;
        Some((meta.modified().ok()?, path))
    }
}
