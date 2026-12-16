"""Project paths and directory resolution for PLC Kernel.

Directory layout (D22):

- Development (running from source): everything lives under the repository
  root (the code anchor, i.e. ``kernel/..``).
- Installed (release build): read-only resources live next to the program
  (``resources/kernel``, ``resources/prompts`` ...), while user data lives in
  ``%APPDATA%\\PLC Studio`` and workfiles in ``Documents\\PLC Studio\\work``.

The desktop app (Rust ``kernel_rpc``) selects the layout at runtime and tells
the kernel about it through two environment variables:

- ``PLC_STUDIO_DATA``: user-data root (rules, profiles, logs).
- ``PLC_STUDIO_WORK``: workfile root (``*.points.json`` and exports).

When neither is set, every function below falls back to the repository root,
so development behaviour is unchanged.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Optional, Union

ENV_DATA = "PLC_STUDIO_DATA"
ENV_WORK = "PLC_STUDIO_WORK"

DEFAULT_RULES_REF = "rules/naming.md"


def get_project_root() -> Path:
    """
    Get the project root directory (code anchor).

    By definition this is the parent directory of kernel/ (kernel/..).
    In an installed build the kernel sources live in resources/kernel, so
    the anchor is the resources/ directory.
    """
    # __file__ is in kernel/plc_kernel/paths.py (dev) or
    # resources/kernel/plc_kernel/paths.py (installed).
    # .parents[0] -> plc_kernel
    # .parents[1] -> kernel
    # .parents[2] -> project root (dev) or resources/ (installed)
    # HMI Studio: the kernel lives in hmi/plc_kernel and its read-only defaults
    # (rules, prompts, samples) in hmi/plc_defaults. The desktop backend always
    # sets PLC_STUDIO_DATA / PLC_STUDIO_WORK, so this anchor only serves tests.
    return Path(__file__).resolve().parents[1] / "plc_defaults"


def _env_dir(name: str) -> Optional[Path]:
    """Read a directory from an environment variable; None when unset/empty."""
    raw = os.environ.get(name, "")
    if raw is None or not str(raw).strip():
        return None
    return Path(str(raw).strip())


def _anchor_is_installed(anchor: Path) -> bool:
    """True when the code anchor is installed read-only resources.

    The release layout stages ``rules-default/`` next to ``kernel/`` (see
    ``scripts/build-release.ps1``); the development root never has it.
    """
    try:
        return (anchor / "rules-default").is_dir()
    except OSError:
        return False


def _installed_data_dir() -> Optional[Path]:
    """User-data default for an installed build without env overrides."""
    if sys.platform != "win32":
        return None
    appdata = (os.environ.get("APPDATA") or "").strip()
    if appdata:
        return Path(appdata) / "PLC Studio"
    return None


def _installed_work_dir() -> Optional[Path]:
    """Workfile default for an installed build without env overrides."""
    if sys.platform != "win32":
        return None
    home = (os.environ.get("USERPROFILE") or "").strip()
    if home:
        return Path(home) / "Documents" / "PLC Studio" / "work"
    return None


def data_root() -> Path:
    """User-data root: ``PLC_STUDIO_DATA`` or the installed default or the
    project root (dev).

    The installed default matters when the kernel is launched without the
    app's environment (e.g. an MCP server started by an external OpenCode
    service): without it the anchor (read-only resources dir) would be used
    and AI-written files would land somewhere the app never reads.
    """
    env = _env_dir(ENV_DATA)
    if env is not None:
        return env
    anchor = get_project_root()
    if _anchor_is_installed(anchor):
        fallback = _installed_data_dir()
        if fallback is not None:
            return fallback
    return anchor


def work_dir() -> Path:
    """Workfile root: ``PLC_STUDIO_WORK``, ``<data_root>/work``, or the
    installed Documents default when neither env var is set."""
    env = _env_dir(ENV_WORK)
    if env is not None:
        return env
    data = data_root()
    # data_root() already applied the installed default when DATA is unset;
    # only fall back to Documents when DATA is also unset (i.e. data is still
    # the anchor of an installed layout).
    if _env_dir(ENV_DATA) is None and _anchor_is_installed(get_project_root()):
        fallback = _installed_work_dir()
        if fallback is not None:
            return fallback
    return data / "work"


def rules_dir() -> Path:
    """Naming-rules directory: ``<data_root>/rules``."""
    return data_root() / "rules"


def profiles_dir() -> Path:
    """Customer profile directory: ``<data_root>/profiles``."""
    return data_root() / "profiles"


def prompts_dir() -> Path:
    """
    Read-only AI workflow prompts directory.

    Prompts ship with the program (not user data), so they are resolved from
    the code anchor: ``<anchor>/prompts`` (installed) or
    ``<anchor>/kernel/prompts`` (dev). The existing directory wins; when
    neither exists yet, the installed layout is preferred.
    """
    anchor = get_project_root()
    installed = anchor / "prompts"
    dev = anchor / "kernel" / "prompts"
    if installed.is_dir():
        return installed
    if dev.is_dir():
        return dev
    return installed


def resolve_project_path(p: Union[str, Path, None]) -> Optional[Path]:
    """
    Resolve a path against the runtime directories unless already absolute.

    - absolute paths are returned unchanged;
    - relative paths starting with ``work/`` resolve against ``work_dir()``
      (so ``work/x.points.json`` follows ``PLC_STUDIO_WORK``);
    - every other relative path resolves against ``data_root()``
      (so ``rules/naming.md`` and ``profiles/*.json`` follow
      ``PLC_STUDIO_DATA``).

    With neither environment variable set this is identical to the old
    behaviour (relative to the project root). Returns None if p is None.
    """
    if p is None:
        return None
    path = Path(p)
    if path.is_absolute():
        return path
    parts = path.parts
    if parts and parts[0].lower() == "work":
        rest = Path(*parts[1:]) if len(parts) > 1 else Path()
        return (work_dir() / rest).resolve()
    return (data_root() / path).resolve()


def resolve_rules_ref(ref: Union[str, Path, None] = None) -> str:
    """
    Resolve a rules-file reference to an absolute path string.

    ``None`` (or empty) means the default ``rules/naming.md``. Relative
    references resolve against ``data_root()`` via :func:`resolve_project_path`.
    """
    if ref is None or (isinstance(ref, str) and not ref.strip()):
        ref = DEFAULT_RULES_REF
    resolved = resolve_project_path(ref)
    assert resolved is not None  # ref is not None here
    return str(resolved)
