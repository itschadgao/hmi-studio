"""Function block library routes, under the IO point table data directory (<data>/plc/library)."""
from __future__ import annotations

from datetime import datetime
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from .. import plc
from .store import CATEGORIES, Library, LibraryError

DEFAULTS = Path(__file__).resolve().parents[2] / "plc_defaults" / "library"
MAX_IMPORT = 20 * 1024 * 1024
_library: Library | None = None


def library() -> Library:
    """One library per data directory; the first use imports the starter blocks."""
    global _library
    root = plc.PLC_ROOT / "library"
    if _library is None or _library.root != root:
        _library = Library(root)
        with plc.lock:
            _library.seed(DEFAULTS)
    return _library


def run(function, *args, **kwargs):
    with plc.lock:
        try:
            return function(*args, **kwargs)
        except LibraryError as error:
            raise HTTPException(error.status, str(error)) from error


def exports_dir(platform: str) -> Path:
    return plc.PLC_ROOT / "exports" / "library" / (datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + platform)


class SourceFile(BaseModel):
    name: str = Field(min_length=1, max_length=260)
    text: str
    platform: Literal["tia", "codesys"] | None = None


class ImportBody(BaseModel):
    files: list[SourceFile] = Field(min_length=1, max_length=200)


class CommitBody(BaseModel):
    skip: list[str] = Field(default_factory=list, max_length=5000)


class MetaBody(BaseModel):
    category: str | None = None
    description: str | None = Field(default=None, max_length=500)
    tags: list[str] | None = Field(default=None, max_length=12)
    current: str | None = Field(default=None, max_length=32)


class ExportBody(BaseModel):
    names: list[str] = Field(min_length=1, max_length=500)
    platform: Literal["tia", "codesys"]
    include_dependencies: bool = True


router = APIRouter(prefix="/api/plc/library", dependencies=[Depends(plc.ready)])


@router.get("/blocks")
def list_blocks():
    lib = library()
    return {"blocks": run(lib.list), "categories": CATEGORIES}


@router.get("/blocks/{name}")
def get_block(name: str, version: str | None = None):
    return run(library().get, name, version)


@router.post("/blocks/{name}/meta")
def update_meta(name: str, body: MetaBody):
    return run(library().update_meta, name, body.category, body.description, body.tags, body.current)


@router.delete("/blocks/{name}")
def delete_block(name: str):
    return run(library().delete, name)


@router.post("/imports")
def stage_import(body: ImportBody):
    """Parse the chosen files and report what importing them would do; nothing is written yet."""
    if sum(len(f.text) for f in body.files) > MAX_IMPORT:
        raise HTTPException(413, "导入的文件合计超过 20 MB")
    return run(library().stage, [f.model_dump() for f in body.files])


@router.post("/imports/{import_id}/commit")
def commit_import(import_id: str, body: CommitBody):
    return run(library().commit, import_id, body.skip)


@router.post("/exports")
def export_blocks(body: ExportBody):
    return run(library().export, body.names, body.platform, body.include_dependencies, exports_dir(body.platform))


@router.post("/exports/reveal")
def reveal_exports():
    return plc.reveal(plc.PLC_ROOT / "exports" / "library")
