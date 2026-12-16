"""Workfile (*.points.json) read and write operations."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Union

from .errors import KernelError
from .model import Workfile

SUPPORTED_SCHEMA_VERSION = 1


def load(path: Union[str, Path]) -> Workfile:
    """Load and validate a *.points.json workfile from disk."""
    p = Path(path)
    if not p.is_file():
        raise KernelError("FILE_NOT_FOUND", f"Workfile does not exist: {p}")

    try:
        content = p.read_text(encoding="utf-8")
        raw_data = json.loads(content)
    except json.JSONDecodeError as exc:
        raise KernelError("INVALID_JSON", f"Malformed JSON in workfile {p}: {exc}") from exc
    except Exception as exc:
        raise KernelError("READ_ERROR", f"Failed to read workfile {p}: {exc}") from exc

    if not isinstance(raw_data, dict):
        raise KernelError("INVALID_WORKFILE", f"Expected JSON object in workfile {p}")

    schema_version = raw_data.get("schema_version")
    if schema_version != SUPPORTED_SCHEMA_VERSION:
        raise KernelError(
            "BAD_SCHEMA_VERSION",
            f"Unsupported schema_version {schema_version} in {p} (expected {SUPPORTED_SCHEMA_VERSION})",
        )

    return Workfile.from_dict(raw_data)


def save(data: Union[Workfile, dict[str, Any]], path: Union[str, Path], overwrite: bool = False) -> None:
    """Save a Workfile or dictionary to *.points.json."""
    p = Path(path)
    if p.exists() and not overwrite:
        raise KernelError("FILE_EXISTS", f"Target file already exists: {p}")

    if isinstance(data, Workfile):
        payload = data.to_dict()
    elif isinstance(data, dict):
        payload = data
        if payload.get("schema_version") != SUPPORTED_SCHEMA_VERSION:
            raise KernelError(
                "BAD_SCHEMA_VERSION",
                f"Payload schema_version must be {SUPPORTED_SCHEMA_VERSION}",
            )
    else:
        raise KernelError("INVALID_DATA", f"Expected Workfile or dict, got {type(data).__name__}")

    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        content = json.dumps(payload, ensure_ascii=False, indent=2)
        p.write_text(content, encoding="utf-8")
    except Exception as exc:
        raise KernelError("WRITE_ERROR", f"Failed to write workfile {p}: {exc}") from exc
