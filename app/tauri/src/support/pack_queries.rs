//! Scope and identify results from the per-project read-only pack library.

use std::collections::HashMap;

use tskb_core::{
    ChunkHit, ContextChunk, DocumentInfo, FaultCodeHit, OutlineEntry, PackCase, PackError,
    ParamHit, pack::PackSource, retrieval::CaseHit,
};

use super::{
    AppState,
    packs::{Line, LoadedPack},
};

pub(super) trait PackHit: Sized {
    fn attach(&mut self, pack: &LoadedPack) -> Result<(), String>;
}

impl PackHit for ParamHit {
    fn attach(&mut self, pack: &LoadedPack) -> Result<(), String> {
        self.id = pack.encode_id(self.id)?;
        self.chunk_id = pack.encode_id(self.chunk_id)?;
        self.document_id = pack.encode_id(self.document_id)?;
        self.pack_source = Some(pack.source());
        Ok(())
    }
}

impl PackHit for ChunkHit {
    fn attach(&mut self, pack: &LoadedPack) -> Result<(), String> {
        self.chunk_id = pack.encode_id(self.chunk_id)?;
        self.document_id = pack.encode_id(self.document_id)?;
        if let Some(param) = &mut self.param {
            param.attach(pack)?;
        }
        self.pack_source = Some(pack.source());
        Ok(())
    }
}

impl PackHit for ContextChunk {
    fn attach(&mut self, pack: &LoadedPack) -> Result<(), String> {
        self.chunk_id = pack.encode_id(self.chunk_id)?;
        if let Some(param) = &mut self.param {
            param.attach(pack)?;
        }
        self.pack_source = Some(pack.source());
        Ok(())
    }
}

impl PackHit for FaultCodeHit {
    fn attach(&mut self, pack: &LoadedPack) -> Result<(), String> {
        self.document_id = self.document_id.map(|id| pack.encode_id(id)).transpose()?;
        self.pack_source = Some(pack.source());
        Ok(())
    }
}

impl PackHit for OutlineEntry {
    fn attach(&mut self, pack: &LoadedPack) -> Result<(), String> {
        self.pack_source = Some(pack.source());
        Ok(())
    }
}

macro_rules! attach_id {
    ($type:ty, $id:ident) => {
        impl PackHit for $type {
            fn attach(&mut self, pack: &LoadedPack) -> Result<(), String> {
                self.$id = pack.encode_id(self.$id)?;
                self.pack_source = Some(pack.source());
                Ok(())
            }
        }
    };
}

attach_id!(DocumentInfo, document_id);
attach_id!(PackCase, case_id);
attach_id!(CaseHit, case_id);

pub(super) fn attach<T: PackHit>(pack: &LoadedPack, mut hits: Vec<T>) -> Result<Vec<T>, String> {
    for hit in &mut hits {
        hit.attach(pack)?;
    }
    Ok(hits)
}

fn query_many<T: PackHit>(
    state: &AppState,
    line: Option<Line>,
    mut query: impl FnMut(&LoadedPack) -> Result<Vec<T>, PackError>,
) -> Result<Vec<T>, String> {
    let mut hits = Vec::new();
    for pack in state
        .packs
        .require_selected()?
        .filter(|pack| line.is_none_or(|line| pack.line() == line))
    {
        hits.extend(attach(pack, query(pack).map_err(|e| e.to_string())?)?);
    }
    Ok(hits)
}

fn resolve<'a>(
    state: &'a AppState,
    id: i64,
    expected: Option<&PackSource>,
) -> Result<(&'a LoadedPack, i64), String> {
    let (pack, local) = state.packs.resolve(id)?;
    if let Some(source) = expected {
        let active = pack.source();
        if active.line != source.line
            || active.pack_id != source.pack_id
            || active.pack_version != source.pack_version
            || (!source.sha256.is_empty() && active.sha256 != source.sha256)
        {
            return Err("当前资料包与保存的依据版本不一致".into());
        }
    }
    Ok((pack, local))
}

pub fn chunk_context(
    state: &AppState,
    chunk_id: i64,
    before: u32,
    after: u32,
    pack_source: Option<PackSource>,
) -> Result<Option<Vec<ContextChunk>>, String> {
    let (item, local) = resolve(state, chunk_id, pack_source.as_ref())?;
    item.pack()
        .chunk_context(local, before as usize, after as usize)
        .map_err(|e| e.to_string())?
        .map(|hits| attach(item, hits))
        .transpose()
}

pub fn list_documents(state: &AppState) -> Result<Vec<DocumentInfo>, String> {
    query_many(state, None, |item| item.pack().list_documents())
}

pub fn document_outline(
    state: &AppState,
    document_id: i64,
    pack_source: Option<PackSource>,
) -> Result<Option<Vec<OutlineEntry>>, String> {
    let (item, local) = resolve(state, document_id, pack_source.as_ref())?;
    item.pack()
        .document_outline(local)
        .map_err(|e| e.to_string())?
        .map(|hits| attach(item, hits))
        .transpose()
}

pub fn document_chunks(
    state: &AppState,
    document_id: i64,
    from_ordinal: i64,
    limit: u32,
    pack_source: Option<PackSource>,
) -> Result<Option<Vec<ContextChunk>>, String> {
    let (item, local) = resolve(state, document_id, pack_source.as_ref())?;
    item.pack()
        .document_chunks(local, from_ordinal, limit as usize)
        .map_err(|e| e.to_string())?
        .map(|hits| attach(item, hits))
        .transpose()
}

pub fn list_fault_codes(
    state: &AppState,
    product_series: Option<String>,
    query: Option<String>,
    limit: u32,
    line: Option<Line>,
) -> Result<Vec<FaultCodeHit>, String> {
    let limit = (limit as usize).clamp(1, tskb_core::browse::MAX_LIST_FAULT_CODES);
    let mut hits = query_many(state, line, |item| {
        item.pack()
            .list_fault_codes(product_series.as_deref(), query.as_deref(), limit)
    })?;
    if line.is_none() && state.packs.selected().count() > 1 {
        hits.sort_by(|a, b| a.product_series.cmp(&b.product_series));
    }
    hits.truncate(limit);
    Ok(hits)
}

pub fn lookup_parameter(
    state: &AppState,
    code: String,
    product_series: Option<String>,
) -> Result<Vec<ParamHit>, String> {
    query_many(state, None, |item| {
        item.pack()
            .lookup_parameter(&code, product_series.as_deref())
    })
}

pub fn list_parameters(
    state: &AppState,
    document_id: i64,
    group_name: Option<String>,
    pack_source: Option<PackSource>,
) -> Result<Vec<ParamHit>, String> {
    let (item, local) = resolve(state, document_id, pack_source.as_ref())?;
    attach(
        item,
        item.pack()
            .list_parameters(local, group_name.as_deref())
            .map_err(|e| e.to_string())?,
    )
}

pub fn search_materials(
    state: &AppState,
    query: String,
    doc_type: Option<String>,
    product_series: Option<String>,
    limit: u32,
    line: Option<Line>,
) -> Result<Vec<ChunkHit>, String> {
    let limit = (limit as usize).clamp(1, tskb_core::browse::MAX_SEARCH_MATERIALS);
    let mut hits = query_many(state, line, |item| {
        item.pack().search_materials(
            &query,
            doc_type.as_deref(),
            product_series.as_deref(),
            limit,
        )
    })?;
    if line.is_none() && state.packs.selected().count() > 1 {
        sort_materials(&mut hits);
    }
    hits.truncate(limit);
    Ok(hits)
}

pub(super) fn sort_materials(hits: &mut Vec<ChunkHit>) {
    // Per-pack scores are ranked against different corpora. Interleave their
    // ranked lists after grouping verified parameters, literal hits, and fuzzy hits.
    let mut positions = HashMap::new();
    let mut ranked: Vec<_> = hits
        .drain(..)
        .map(|hit| {
            let priority = hit.match_priority();
            let line = hit.pack_source.as_ref().map(|source| source.line.clone());
            let rank = positions.entry((line, priority)).or_insert(0usize);
            let key = (priority, *rank);
            *rank += 1;
            (key, hit)
        })
        .collect();
    ranked.sort_by_key(|(key, _)| *key);
    hits.extend(ranked.into_iter().map(|(_, hit)| hit));
}

pub fn list_pack_cases(
    state: &AppState,
    query: Option<String>,
    product_series: Option<String>,
    load_type: Option<String>,
    limit: usize,
) -> Result<Vec<PackCase>, String> {
    let limit = limit.clamp(1, 500);
    let mut hits = query_many(state, None, |item| {
        item.pack().list_cases(
            query.as_deref(),
            product_series.as_deref(),
            load_type.as_deref(),
            limit,
        )
    })?;
    hits.sort_by(|a, b| b.reviewed_at.cmp(&a.reviewed_at));
    hits.truncate(limit);
    Ok(hits)
}

pub fn get_pack_case(
    state: &AppState,
    case_id: i64,
    pack_source: Option<PackSource>,
) -> Result<Option<PackCase>, String> {
    let (item, local) = resolve(state, case_id, pack_source.as_ref())?;
    let mut hit = item.pack().get_case(local).map_err(|e| e.to_string())?;
    if let Some(hit) = &mut hit {
        hit.attach(item)?;
    }
    Ok(hit)
}
