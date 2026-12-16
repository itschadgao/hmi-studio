"""Read-only detection of installed engineering tools (TIA Portal, CODESYS).

Used by the ``detect_engineering_tools`` kernel tool (RPC + MCP) and the
HomePage "运行环境" card. Never launches any program and never writes
anything (no registry writes, no process starts).

Detection methods (Windows only):
- TIA Portal: look for ``Portal V*`` directories under the Siemens Automation
  root(s) containing ``Bin\\Siemens.Automation.Portal.exe``; additionally read
  ``HKLM\\SOFTWARE\\Siemens\\Automation\\_InstalledSW\\TIAP*`` via ``winreg``
  (failures ignored). Non-C installs are supported: extra Automation roots are
  derived from Openness registry dll paths and ``_InstalledSW`` locations.
- Openness assemblies: V21+ split the API (core is
  ``Siemens.Engineering.Base.dll``, Unified is
  ``Siemens.Engineering.WinCCUnified.dll``, PLC is
  ``Siemens.Engineering.Step7.dll``); V20 and older still ship the single
  ``Siemens.Engineering.dll`` (either directly under ``PublicAPI\\Vxx`` or in
  a ``net48`` sub-directory). Location is resolved from
  ``HKLM\\SOFTWARE\\Siemens\\Automation\\Openness`` (64-bit registry view,
  ``<ver>\\PublicAPI\\<asmver>[\\<framework>]`` values named
  ``Siemens.Engineering*`` holding dll full paths) plus a depth- and
  time-limited disk scan under each ``Portal V*`` install. Openness is
  available only when a version-appropriate core assembly exists AND the
  current user belongs to the local group "Siemens TIA Openness"
  (``whoami /groups``). Running state via ``tasklist``.
- CODESYS: look for ``CODESYS 3.5*`` directories under both Program Files
  locations containing ``CODESYS\\Common\\CODESYS.exe``. Running state via
  ``tasklist``.

Non-Windows platforms always return "not detected" without error.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Callable, Optional

_TIA_GROUP_NAME = "Siemens TIA Openness"
_TIA_PROCESS = "Siemens.Automation.Portal.exe"
_CODESYS_PROCESS = "CODESYS.exe"

_DEFAULT_SIEMENS_ROOT = r"C:\Program Files\Siemens\Automation"
_DEFAULT_PROGRAM_FILES = r"C:\Program Files"
_DEFAULT_PROGRAM_FILES_X86 = r"C:\Program Files (x86)"

# V21+ split the Openness API; V20 and older keep the single assembly.
_CORE_DLL_LEGACY = "Siemens.Engineering.dll"
_CORE_DLL_V21 = "Siemens.Engineering.Base.dll"
_V21_MIN_MAJOR = 21

# Time budget (seconds) for the recursive dll disk scan; the whole
# detect_engineering_tools call should stay around ~5 seconds.
_DLL_SCAN_BUDGET = 4.0
_DLL_SCAN_MAX_DEPTH = 6

_FRAMEWORK_RE = re.compile(r"(?i)\b(net\d+(?:\.\d+)?(?:-windows)?|netstandard\d*(?:\.\d+)?|net4\d+)\b")


def _no_window_kwargs() -> dict[str, Any]:
    """Hide console windows for child processes on Windows."""
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    if flags:
        return {"creationflags": flags}
    return {}


def _run_capture(args: list[str], timeout: float) -> Optional[str]:
    """Run a command read-only, return stdout text or None on any failure."""
    try:
        completed = subprocess.run(
            args,
            capture_output=True,
            text=True,
            timeout=timeout,
            **_no_window_kwargs(),
        )
    except Exception:
        return None
    if completed.returncode != 0 and not completed.stdout:
        return None
    return completed.stdout or ""


def _parse_tia_version_number(version: str) -> int:
    """Extract numeric part of a TIA version string like 'V20' (0 if unknown)."""
    match = re.search(r"V(\d+)", version.upper())
    return int(match.group(1)) if match else 0


def _core_dll_name(version: str) -> str:
    """Core Openness assembly file name for a TIA version."""
    if _parse_tia_version_number(version) >= _V21_MIN_MAJOR:
        return _CORE_DLL_V21
    return _CORE_DLL_LEGACY


def _infer_framework(dll_path: str) -> str:
    """Infer the target framework (net48 / net8 / ...) from a dll path."""
    match = _FRAMEWORK_RE.search(dll_path.replace("/", "\\"))
    if match:
        token = match.group(1).lower()
        # Normalise "net8.0-windows" -> "net8.0", keep net48/netstandard as-is.
        return token.split("-")[0]
    return "classic"


# ============================================================================
# Registry readers (read-only). Both are overridable module hooks so tests can
# inject fake data without touching the real registry.
# ============================================================================

# Each entry: {"portal": "V21", "assembly_version": "21.0.0.0",
#              "framework": "net48"|"", "name": "Siemens.Engineering.Base",
#              "path": "C:\\...\\Siemens.Engineering.Base.dll"}
OpennessRegistryReader = Callable[[], list[dict[str, str]]]
InstalledSwReader = Callable[[], list[dict[str, str]]]

_OPENNESS_REGISTRY_READER: Optional[OpennessRegistryReader] = None
_INSTALLED_SW_READER: Optional[InstalledSwReader] = None


def _default_openness_registry_reader() -> list[dict[str, str]]:
    """Enumerate Openness assembly paths from HKLM (64-bit view)."""
    entries: list[dict[str, str]] = []
    if sys.platform != "win32":
        return entries
    try:
        import winreg
    except ImportError:
        return entries
    access = winreg.KEY_READ | getattr(winreg, "KEY_WOW64_64KEY", 0)
    try:
        with winreg.OpenKey(
            winreg.HKEY_LOCAL_MACHINE,
            r"SOFTWARE\Siemens\Automation\Openness",
            0,
            access,
        ) as openness_key:
            index = 0
            while True:
                try:
                    ver_name = winreg.EnumKey(openness_key, index)
                except OSError:
                    break
                index += 1
                portal = _portal_version_from_registry(ver_name)
                if not portal:
                    continue
                try:
                    with winreg.OpenKey(openness_key, ver_name + r"\PublicAPI") as api_key:
                        _collect_public_api_values(api_key, access, portal, "", entries)
                except OSError:
                    continue
    except OSError:
        return entries
    return entries


def _portal_version_from_registry(ver_name: str) -> Optional[str]:
    """Turn an Openness version subkey name ('21.0') into 'V21'."""
    match = re.match(r"\s*(\d+)", ver_name.strip())
    if not match:
        return None
    return f"V{int(match.group(1))}"


def _collect_public_api_values(
    api_key: Any,
    access: int,
    portal: str,
    asm_version: str,
    entries: list[dict[str, str]],
) -> None:
    """Collect Siemens.Engineering* values at this level, then recurse into
    <asmver> and <asmver>\\<framework> sub-levels (V21 layout)."""
    import winreg

    try:
        count = winreg.QueryInfoKey(api_key)[1]
        for i in range(count):
            try:
                name, data, _kind = winreg.EnumValue(api_key, i)
            except OSError:
                continue
            if (
                isinstance(name, str)
                and name.lower().startswith("siemens.engineering")
                and isinstance(data, str)
                and data.lower().endswith(".dll")
            ):
                framework = ""
                if asm_version and "\\" in asm_version:
                    framework = asm_version.split("\\", 1)[1]
                entries.append({
                    "portal": portal,
                    "assembly_version": asm_version.split("\\")[0] if asm_version else "",
                    "framework": framework,
                    "name": name,
                    "path": data,
                })
    except OSError:
        pass
    if asm_version:
        return
    # Top level (<ver>\PublicAPI): subkeys are assembly versions ("21.0.0.0").
    try:
        sub_index = 0
        while True:
            try:
                sub = winreg.EnumKey(api_key, sub_index)
            except OSError:
                break
            sub_index += 1
            try:
                with winreg.OpenKey(api_key, sub, 0, access) as asm_key:
                    _collect_public_api_values(asm_key, access, portal, sub, entries)
                    # Framework levels ("net48") under the assembly version.
                    fw_index = 0
                    while True:
                        try:
                            fw = winreg.EnumKey(asm_key, fw_index)
                        except OSError:
                            break
                        fw_index += 1
                        try:
                            with winreg.OpenKey(asm_key, fw, 0, access) as fw_key:
                                _collect_public_api_values(
                                    fw_key, access, portal, sub + "\\" + fw, entries
                                )
                        except OSError:
                            continue
            except OSError:
                continue
    except OSError:
        pass


def _read_openness_registry() -> list[dict[str, str]]:
    """Read Openness registry entries (injectable for tests)."""
    reader = _OPENNESS_REGISTRY_READER or _default_openness_registry_reader
    try:
        return reader() or []
    except Exception:
        return []


def _default_installed_sw_reader() -> list[dict[str, str]]:
    """Read TIA install locations from _InstalledSW (best-effort).

    Returns [{"version": "V21", "path": "<Portal V21 dir>"}, ...]; path may be
    "" when only the version subkey exists.
    """
    found: list[dict[str, str]] = []
    if sys.platform != "win32":
        return found
    try:
        import winreg
    except ImportError:
        return found
    access = winreg.KEY_READ | getattr(winreg, "KEY_WOW64_64KEY", 0)
    try:
        with winreg.OpenKey(
            winreg.HKEY_LOCAL_MACHINE,
            r"SOFTWARE\Siemens\Automation\_InstalledSW",
            0,
            access,
        ) as key:
            index = 0
            while True:
                try:
                    subkey = winreg.EnumKey(key, index)
                except OSError:
                    break
                index += 1
                match = re.match(r"(?i)^TIAP(V\d+)", subkey)
                if not match:
                    continue
                version = match.group(1).upper()
                path = _installed_sw_location(key, subkey, access)
                found.append({"version": version, "path": path})
    except OSError:
        return found
    return found


def _installed_sw_location(key: Any, subkey: str, access: int) -> str:
    """Best-effort install path for one _InstalledSW subkey."""
    import winreg

    try:
        with winreg.OpenKey(key, subkey, 0, access) as sub:
            for value_name in ("InstallPath", "Path", "Location", "TargetDir", "InstallDir", ""):
                try:
                    data, _kind = winreg.QueryValueEx(sub, value_name)
                except OSError:
                    continue
                if isinstance(data, str) and re.search(r"(?i)portal\s*V\d+", data):
                    candidate = Path(data.strip().strip('"'))
                    try:
                        if candidate.is_dir():
                            return str(candidate)
                    except OSError:
                        continue
            # Fall back: any string value mentioning a Portal V* directory.
            try:
                count = winreg.QueryInfoKey(sub)[1]
                for i in range(count):
                    try:
                        _name, data, _kind = winreg.EnumValue(sub, i)
                    except OSError:
                        continue
                    if isinstance(data, str):
                        match = re.search(r"(?i)([A-Z]:\\[^\"]*?portal\s*V\d+)", data)
                        if match:
                            candidate = Path(match.group(1).strip())
                            try:
                                if candidate.is_dir():
                                    return str(candidate)
                            except OSError:
                                continue
            except OSError:
                pass
    except OSError:
        pass
    return ""


def _read_installed_sw() -> list[dict[str, str]]:
    """Read _InstalledSW entries (injectable for tests)."""
    reader = _INSTALLED_SW_READER or _default_installed_sw_reader
    try:
        return reader() or []
    except Exception:
        return []


def _automation_root_from_dll(dll_path: str) -> Optional[str]:
    """Derive '<...>/Siemens/Automation' from a 'Portal V*\\...' dll path."""
    parts = re.split(r"[\\/]", dll_path)
    for i, part in enumerate(parts):
        if re.match(r"(?i)^portal\s*V\d+$", part.strip()) and i >= 1:
            # parts[:i] == [..., 'Siemens', 'Automation'] (the Portal dir's parent).
            return "\\".join(parts[:i])
    return None


def _find_tia_installs(siemens_roots: list[Path]) -> list[dict[str, str]]:
    """Find TIA Portal installs by directory scan, sorted by version desc."""
    found: list[dict[str, str]] = []
    seen_versions: set[int] = set()
    for siemens_root in siemens_roots:
        if not siemens_root.is_dir():
            continue
        try:
            entries = list(siemens_root.iterdir())
        except OSError:
            continue
        for entry in entries:
            name = entry.name
            if not re.match(r"(?i)^portal\s*V\d+", name):
                continue
            version_match = re.search(r"(?i)V\d+", name)
            version = version_match.group(0).upper() if version_match else name
            num = _parse_tia_version_number(version)
            if num in seen_versions:
                continue
            exe = entry / "Bin" / "Siemens.Automation.Portal.exe"
            try:
                ok = exe.is_file()
            except OSError:
                ok = False
            if ok:
                found.append({"version": version, "path": str(entry)})
                seen_versions.add(num)
    found.sort(key=lambda item: _parse_tia_version_number(item["version"]), reverse=True)
    return found


def _read_tia_registry_versions() -> list[str]:
    """Installed TIA versions from _InstalledSW (kept for compatibility)."""
    return [item["version"] for item in _read_installed_sw() if item.get("version")]


def _scan_disk_assemblies(
    installs: list[dict[str, str]],
    deadline: float,
) -> dict[tuple[str, str], dict[str, Any]]:
    """Recursively find Siemens.Engineering*.dll under each install's
    PublicAPI tree (bounded depth + global deadline).

    Returns {(version, dir): {"files": {name: fullpath}, "source": "disk"}}.
    """
    groups: dict[tuple[str, str], dict[str, Any]] = {}
    checked = 0
    for install in installs:
        portal_dir = Path(install["path"])
        public_api = portal_dir / "PublicAPI"
        if not install.get("path") or not public_api.is_dir():
            continue
        stack: list[tuple[Path, int]] = [(public_api, 0)]
        while stack:
            current, depth = stack.pop()
            try:
                with os.scandir(current) as it:
                    entries = list(it)
            except OSError:
                continue
            for entry in entries:
                checked += 1
                if checked % 64 == 0 and time.monotonic() > deadline:
                    return groups
                try:
                    if entry.is_symlink():
                        continue
                    if entry.is_file():
                        if entry.name.lower().startswith("siemens.engineering") and entry.name.lower().endswith(".dll"):
                            key = (install["version"], str(current))
                            group = groups.setdefault(key, {"files": {}, "source": "disk"})
                            group["files"][entry.name] = entry.path
                    elif entry.is_dir() and depth < _DLL_SCAN_MAX_DEPTH:
                        stack.append((Path(entry.path), depth + 1))
                except OSError:
                    continue
            if time.monotonic() > deadline:
                return groups
    return groups


def _merge_registry_assemblies(
    groups: dict[tuple[str, str], dict[str, Any]],
    registry_entries: list[dict[str, str]],
) -> None:
    """Fold registry dll paths into the groups (source becomes disk+registry)."""
    for item in registry_entries:
        dll = item.get("path", "")
        if not dll.lower().endswith(".dll"):
            continue
        parent = str(Path(dll).parent)
        version = item.get("portal", "").upper() or "V?"
        key = (version, parent)
        group = groups.setdefault(key, {"files": {}, "source": "registry"})
        name = Path(dll).name
        group["files"].setdefault(name, dll)
        if group["source"] == "disk":
            group["source"] = "disk+registry"
        if not item.get("framework"):
            continue
        group.setdefault("registry_frameworks", set()).add(item["framework"])


def _build_assemblies(
    installs: list[dict[str, str]],
    registry_entries: list[dict[str, str]],
) -> list[dict[str, Any]]:
    """Build the per-(version, dir) assemblies list with core dll resolution."""
    deadline = time.monotonic() + _DLL_SCAN_BUDGET
    groups = _scan_disk_assemblies(installs, deadline)
    _merge_registry_assemblies(groups, registry_entries)

    assemblies: list[dict[str, Any]] = []
    for (version, directory), group in groups.items():
        files: dict[str, str] = group["files"]
        lower = {name.lower(): name for name in files}
        core_name = _core_dll_name(version)
        core_path = files.get(lower.get(core_name.lower(), ""), "")
        if core_path:
            framework = _infer_framework(core_path)
        else:
            frameworks = sorted(group.get("registry_frameworks", set()))
            if frameworks:
                framework = frameworks[0]
            else:
                framework = _infer_framework(next(iter(files.values()), directory))
        names_lower = set(lower)
        assemblies.append({
            "version": version,
            "framework": framework,
            "core_name": core_name,
            "core": core_path,
            "dir": directory,
            "source": group["source"],
            "step7": "siemens.engineering.step7.dll" in names_lower,
            "wincc": "siemens.engineering.wincc.dll" in names_lower,
            "wincc_unified": "siemens.engineering.winccunified.dll" in names_lower,
            "files": sorted(files),
        })
    assemblies.sort(
        key=lambda a: (_parse_tia_version_number(a["version"]), a["dir"]),
        reverse=True,
    )
    return assemblies


def _user_in_tia_group() -> tuple[bool, Optional[str]]:
    """Check membership of the 'Siemens TIA Openness' local group.

    Returns (in_group, error_message). Any detection failure yields
    (False, <reason>) instead of raising.
    """
    output = _run_capture(["whoami", "/groups"], timeout=3)
    if output is None:
        return False, "无法执行 whoami /groups 查询用户组"
    if _TIA_GROUP_NAME.lower() in output.lower():
        return True, None
    return False, f"当前用户不在 {_TIA_GROUP_NAME} 用户组"


def _process_running(image_name: str) -> bool:
    """Check whether a process image is running via tasklist (Windows only)."""
    if sys.platform != "win32":
        return False
    output = _run_capture(["tasklist", "/FI", f"IMAGENAME eq {image_name}", "/NH"], timeout=3)
    if not output:
        return False
    return image_name.lower() in output.lower()


def _find_codesys_installs(program_files_dirs: list[Path]) -> list[dict[str, str]]:
    """Find CODESYS installs by directory scan, sorted by version desc."""
    found: list[dict[str, str]] = []
    seen: set[str] = set()
    for base in program_files_dirs:
        if not base.is_dir():
            continue
        try:
            entries = list(base.iterdir())
        except OSError:
            continue
        for entry in entries:
            match = re.match(r"(?i)^CODESYS\s+(3\.5.*)$", entry.name.strip())
            if not match:
                continue
            version = match.group(1).strip()
            exe = entry / "CODESYS" / "Common" / "CODESYS.exe"
            try:
                ok = exe.is_file()
            except OSError:
                ok = False
            if not ok:
                continue
            key = version.lower()
            if key in seen:
                continue
            seen.add(key)
            found.append({"version": version, "path": str(entry)})
    found.sort(key=lambda item: item["version"], reverse=True)
    return found


def detect_engineering_tools(
    siemens_root: Optional[str] = None,
    program_files: Optional[str] = None,
    program_files_x86: Optional[str] = None,
    platform: Optional[str] = None,
) -> dict[str, Any]:
    """Detect installed TIA Portal / CODESYS versions (read-only).

    Args:
        siemens_root: Override for ``C:\\Program Files\\Siemens\\Automation``
            (used by tests to inject a fake install tree).
        program_files: Override for ``C:\\Program Files`` (test injection).
        program_files_x86: Override for ``C:\\Program Files (x86)`` (test injection).
        platform: Override for ``sys.platform`` (test injection, e.g. 'linux').

    Returns:
        ``{"tia": {...}, "codesys": {...}, "platform": sys.platform}`` where
        ``tia.openness`` holds ``available`` / ``reason`` / ``assemblies`` /
        ``core_dll``. Each assemblies entry carries ``version``,
        ``framework`` (net48 / net8 / ... from the path, "classic" when the
        dll sits directly under ``PublicAPI\\Vxx``), ``core`` / ``core_name``,
        ``dir``, ``source`` (disk / registry / disk+registry), presence flags
        ``step7`` / ``wincc`` / ``wincc_unified``, and the ``files`` name list.
    """
    current_platform = platform if platform is not None else sys.platform

    if current_platform != "win32":
        return {
            "tia": {
                "installed": [],
                "openness": {
                    "available": False,
                    "reason": "非 Windows 平台，未检测",
                    "assemblies": [],
                    "core_dll": None,
                },
                "running": False,
            },
            "codesys": {"installed": [], "running": False},
            "platform": current_platform,
        }

    siemens_dir = Path(siemens_root) if siemens_root else Path(_DEFAULT_SIEMENS_ROOT)
    pf_dirs = [
        Path(program_files) if program_files else Path(_DEFAULT_PROGRAM_FILES),
        Path(program_files_x86) if program_files_x86 else Path(_DEFAULT_PROGRAM_FILES_X86),
    ]
    program_files_env = os.environ.get("ProgramFiles")
    program_files_x86_env = os.environ.get("ProgramFiles(x86)")
    if program_files is None and program_files_env:
        pf_dirs[0] = Path(program_files_env)
    if program_files_x86 is None and program_files_x86_env:
        pf_dirs[1] = Path(program_files_x86_env)

    # Candidate Automation roots: the default (or injected) one plus anything
    # the registry reveals (non-C installs, custom locations).
    roots: list[Path] = [siemens_dir]
    registry_entries: list[dict[str, str]] = []
    installed_sw: list[dict[str, str]] = []
    if siemens_root is None:
        registry_entries = _read_openness_registry()
        installed_sw = _read_installed_sw()
        extra_roots: list[str] = []
        for item in registry_entries:
            root = _automation_root_from_dll(item.get("path", ""))
            if root:
                extra_roots.append(root)
        for item in installed_sw:
            loc = item.get("path", "")
            if loc:
                extra_roots.append(str(Path(loc).parent))
        for raw in extra_roots:
            try:
                candidate = Path(raw)
            except Exception:
                continue
            if candidate not in roots and candidate.is_dir():
                roots.append(candidate)

    tia_installed = _find_tia_installs(roots)

    # Merge registry-discovered versions (dir scan is authoritative for paths).
    if siemens_root is None:
        known = {_parse_tia_version_number(item["version"]) for item in tia_installed}
        for item in installed_sw:
            if _parse_tia_version_number(item["version"]) not in known:
                loc = item.get("path", "")
                if loc and (Path(loc) / "Bin" / "Siemens.Automation.Portal.exe").is_file():
                    tia_installed.append({"version": item["version"], "path": loc})
                else:
                    tia_installed.append({"version": item["version"], "path": ""})
                known.add(_parse_tia_version_number(item["version"]))
        # Registry openness entries may reveal versions the dir scan missed.
        for item in registry_entries:
            portal = item.get("portal", "").upper()
            if portal and _parse_tia_version_number(portal) not in known:
                tia_installed.append({"version": portal, "path": ""})
                known.add(_parse_tia_version_number(portal))
        tia_installed.sort(
            key=lambda item: _parse_tia_version_number(item["version"]), reverse=True
        )

    assemblies = _build_assemblies(tia_installed, registry_entries) if tia_installed else []
    cores = [a for a in assemblies if a.get("core")]
    core_dll = cores[0]["core"] if cores else None

    if not tia_installed:
        openness: dict[str, Any] = {
            "available": False,
            "reason": "未检测到博途安装",
            "assemblies": [],
            "core_dll": None,
        }
    elif not cores:
        expected = ", ".join(
            f"{item['version']} 需要 {_core_dll_name(item['version'])}"
            for item in tia_installed
        )
        openness = {
            "available": False,
            "reason": f"未找到 Openness 核心程序集（{expected}），请确认 Openness 已安装",
            "assemblies": assemblies,
            "core_dll": None,
        }
    else:
        in_group, group_reason = _user_in_tia_group()
        if in_group:
            openness = {
                "available": True,
                "reason": None,
                "assemblies": assemblies,
                "core_dll": core_dll,
            }
        else:
            openness = {
                "available": False,
                "reason": group_reason,
                "assemblies": assemblies,
                "core_dll": core_dll,
            }

    codesys_installed = _find_codesys_installs(pf_dirs)

    return {
        "tia": {
            "installed": tia_installed,
            "openness": openness,
            "running": _process_running(_TIA_PROCESS),
        },
        "codesys": {
            "installed": codesys_installed,
            "running": _process_running(_CODESYS_PROCESS),
        },
        "platform": current_platform,
    }
