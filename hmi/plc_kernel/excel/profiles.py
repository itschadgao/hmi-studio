"""Profile management for storing and loading point table mappings."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Optional, Union

from ..errors import KernelError
from ..paths import profiles_dir


def get_default_profiles_dir() -> Path:
    """Find default profiles directory (follows PLC_STUDIO_DATA)."""
    return profiles_dir()


def save_profile(
    name: str,
    mapping: dict[str, Any],
    profiles_dir: Optional[Union[str, Path]] = None,
) -> Path:
    """
    Save mapping profile to <profiles_dir>/<name>.json.
    """
    clean_name = name.strip()
    if not clean_name:
        raise KernelError("BAD_PROFILE_NAME", "Profile name cannot be empty")

    target_dir = Path(profiles_dir) if profiles_dir else get_default_profiles_dir()
    target_dir.mkdir(parents=True, exist_ok=True)

    file_path = target_dir / f"{clean_name}.json"
    try:
        content = json.dumps(mapping, ensure_ascii=False, indent=2) + "\n"
        file_path.write_text(content, encoding="utf-8")
    except Exception as exc:
        raise KernelError("PROFILE_SAVE_ERROR", f"Failed to save profile '{clean_name}': {exc}")

    return file_path


def load_profile(
    name: str,
    profiles_dir: Optional[Union[str, Path]] = None,
) -> dict[str, Any]:
    """
    Load mapping profile from <profiles_dir>/<name>.json.
    """
    clean_name = name.strip()
    target_dir = Path(profiles_dir) if profiles_dir else get_default_profiles_dir()
    file_path = target_dir / f"{clean_name}.json"

    if not file_path.is_file():
        raise KernelError("PROFILE_NOT_FOUND", f"Profile template '{clean_name}' not found at {file_path}")

    try:
        content = file_path.read_text(encoding="utf-8")
        data = json.loads(content)
        if not isinstance(data, dict):
            raise ValueError("Profile content must be a JSON object")
        return data
    except KernelError:
        raise
    except Exception as exc:
        raise KernelError("BAD_PROFILE", f"Failed to parse profile '{clean_name}': {exc}")


def list_profiles(profiles_dir: Optional[Union[str, Path]] = None) -> list[str]:
    """
    List names of available profiles in <profiles_dir>.
    """
    target_dir = Path(profiles_dir) if profiles_dir else get_default_profiles_dir()
    if not target_dir.is_dir():
        return []

    return sorted([p.stem for p in target_dir.glob("*.json") if p.is_file()])
