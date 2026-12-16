"""Windows per-user install transaction. Only files owned by the selected installation can be retired."""
from __future__ import annotations

import ctypes
import gzip
import hashlib
import json
import os
import re
import stat
import sys
import time
import uuid
import winreg
from pathlib import Path, PurePosixPath

BASE = Path(__file__).resolve().parent
UNINSTALL = r"Software\Microsoft\Windows\CurrentVersion\Uninstall"
ACTIVE = UNINSTALL + r"\HMIStudio.Current"
SHORTCUT = r"Software\HMIStudio\UpdateLauncher"
INDEX = "HMIStudio.install.json"
VERSION = re.compile(r"\d{1,6}\.\d{1,6}\.\d{1,6}")
REQUIRED = ("VERSION.txt", "app/tauri/bin/HMIStudio-Tauri.exe", "app/desktop/dist/index.html",
            "scripts/start-hmi-tauri.ps1", "Uninstall.exe")


def registry(key, name):
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key, 0, winreg.KEY_READ | winreg.KEY_WOW64_64KEY) as handle:
            value, kind = winreg.QueryValueEx(handle, name)
            return value if kind == winreg.REG_SZ else ""
    except FileNotFoundError:
        return ""


class InstallError(ValueError):
    def __init__(self, message, code):
        super().__init__(message)
        self.code = code


def require(ok, message, code=18):
    if not ok:
        raise InstallError(message, code)


def error_code(error):
    if isinstance(error, InstallError):
        return error.code
    if getattr(error, "winerror", None) in (39, 112) or getattr(error, "errno", None) == 28:
        return 15
    if getattr(error, "winerror", None) == 206:
        return 18
    if isinstance(error, PermissionError):
        return 14
    return 10


def filesystem_path(path: Path):
    """Use extended Win32 paths for local file IO only. Keep registry and inventory names portable."""
    require(path.is_absolute() and ".." not in path.parts and re.fullmatch(r"[A-Za-z]:", path.drive),
            "安装位置必须是本机绝对路径")
    return Path("\\\\?\\" + str(path))


def plain(path: Path, *, missing=False):
    try:
        info = path.lstat()
    except FileNotFoundError:
        if missing:
            return False
        raise
    require(not info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT, "安装路径包含链接")
    return True


def sha(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def validate_paths(root, names):
    """Check each path component, including unknown directories that might mask a known file."""
    plain(root)
    checked = set()
    for name in names:
        rel = PurePosixPath(name)
        require(name and rel.as_posix() == name and not rel.is_absolute() and ":" not in name and "\\" not in name
                and all(p not in ("", ".", "..") and not p.endswith((" ", ".")) for p in rel.parts)
                and not name.lower().startswith("hmi/secrets/"), "程序清单含无效路径")
        path = root
        for part in rel.parts:
            path /= part
            if path not in checked:
                plain(path, missing=True)
                checked.add(path)


def bundle(stage, directories=None):
    files = {}
    def unreadable(error):
        raise error

    for folder, dirs, names in os.walk(stage, onerror=unreadable):
        parent = Path(folder)
        for name in dirs:
            plain(parent / name)
            if directories is not None:
                directories.append((parent / name).relative_to(stage).as_posix())
        for name in names:
            file = parent / name
            plain(file)
            files[file.relative_to(stage).as_posix()] = sha(file)
    require(all(name in files for name in REQUIRED) and INDEX not in files, "程序文件不完整")
    return files


def number(version):
    require(VERSION.fullmatch(version), "安装版本号无效")
    return tuple(map(int, version.split(".")))


def select_previous(root, legacy, read):
    """No version guessing when multiple historical installations share a machine."""
    stable = read(ACTIVE, "InstallLocation")
    if stable:
        previous = Path(stable)
        require(previous.parent == root and (previous.name == "Current" or VERSION.fullmatch(previous.name)),
                "当前安装位置不匹配")
        plain(previous)
        record = previous / INDEX
        plain(record)
        require(sha(record) == read(ACTIVE, "InventorySHA256"), "程序清单已改变")
        info = json.loads(record.read_bytes())
        require(info["version"] == read(ACTIVE, "DisplayVersion") and info["slot"] == previous.name,
                "安装记录与版本不匹配")
        return previous, info["version"], {**info["files"], INDEX: sha(record)}, False

    location = read(SHORTCUT, "Location")
    choices = []
    for version in legacy:
        key = UNINSTALL + "\\HMIStudio.Test." + version
        old = root / version
        if (Path(read(key, "InstallLocation")) == old and read(key, "DisplayVersion") == version
                and read(key, "UninstallString").strip('"').casefold() == str(old / "Uninstall.exe").casefold()):
            if location and Path(location) != old:
                continue
            if plain(old, missing=True):
                choices.append((old, version))
    if len(choices) != 1:
        return None, "", {}, False
    old, version = choices[0]
    return old, version, legacy[version], True


def ensure_closed(file):
    # A running image cannot be opened for exclusive write. Do not terminate any process.
    create = ctypes.windll.kernel32.CreateFileW
    create.restype = ctypes.c_void_p
    handle = create(str(file), 0x40000000, 0, None, 3, 0, None)
    if handle == ctypes.c_void_p(-1).value:
        raise PermissionError("旧版程序正在使用或不可写")
    ctypes.windll.kernel32.CloseHandle(ctypes.c_void_p(handle))


def prune(root, names, directories=()):
    """Only remove empty directories that were parents of managed files."""
    parents = {p for name in names for p in (root / name).parents if p.is_relative_to(root)}
    parents.update(root / name for name in directories)
    for path in sorted(parents, key=lambda p: len(p.parts), reverse=True):
        try:
            if plain(path, missing=True):
                path.rmdir()
        except OSError:
            pass


def move_file(src, dst):
    # A scanning process may briefly hold an image after the startup checks.
    for delay in (0.15, 0.35, 0.75):
        try:
            src.rename(dst)
            return
        except PermissionError as error:
            if getattr(error, "winerror", None) not in (5, 32, 33):
                raise
            time.sleep(delay)
    src.rename(dst)


def install(root, stage, mode, legacy, read=registry, receipt=None):
    for path in (root.parent.parent, root.parent, root, stage):
        plain(filesystem_path(path))
    require(stage.parent == root and re.fullmatch(r"\.hmi-update-[a-fA-F0-9-]{12,40}", stage.name), "暂存目录无效")
    require(mode in ("manual", "update"), "安装方式无效")
    directories = []
    # Several vendor files exceed MAX_PATH even with short Windows account names.
    # NSIS extracts them using the extended namespace. Use the same namespace for
    # enumeration, validation, replacement, rollback and retirement, regardless of OS policy.
    stage = filesystem_path(stage)
    incoming = bundle(stage, directories)
    version = (stage / "VERSION.txt").read_text("utf-8-sig").strip()
    number(version)
    try:
        old, prior, owned, migrating = select_previous(root, legacy, read)
    except (FileNotFoundError, ValueError, KeyError, TypeError) as error:
        raise InstallError("安装登记与目录不匹配", 16) from error
    # The published 0.4.5 updater checks that exact directory after setup. Pin this first slot
    # for subsequent upgrades, while new/manual installs use the unversioned Current slot.
    slot = old.name if old and not migrating else (
        version if mode == "update" and prior in ("", "0.4.5") else "Current")
    root = filesystem_path(root)
    if old:
        old = filesystem_path(old)
    target = root / slot
    if old != target:
        require(not plain(target, missing=True), "目标目录已有未登记的内容", 4)
    retired = {}
    preserved = False
    if old:
        require(number(prior) <= number(version), "请勿覆盖较新的程序", 17)
        validate_paths(old, set(owned).union(REQUIRED, incoming if old == target else (), directories))
        executable = old / "app/tauri/bin/HMIStudio-Tauri.exe"
        if executable.exists():
            ensure_closed(executable)
        try:
            require((old / "VERSION.txt").read_text("utf-8-sig").strip() == prior and
                    all((old / name).is_file() for name in REQUIRED), "原有安装无法核实", 16)
            if migrating:
                # Legacy NSIS generates this file during setup, outside the payload.
                with (old / "Uninstall.exe").open("rb") as stream:
                    require(stream.read(2) == b"MZ", "无法确认旧卸载程序", 16)
                owned = {**owned, "Uninstall.exe": sha(old / "Uninstall.exe")}
            for name, digest in owned.items():
                src = old / name
                if src.is_file() and sha(src) == digest:
                    retired[name] = digest
            require(all(name in retired for name in REQUIRED), "原版关键文件与发行清单不符", 16)
        except (OSError, ValueError):
            # A separate, previously absent slot is safe even if a legacy file cannot be retired.
            # Never make this exception when replacing files in the active slot.
            if not migrating or old == target:
                raise
            preserved = True
            retired.clear()
        if old == target:
            for name in incoming:
                require(name in retired or not (target / name).exists(), "目标包含同名自定义或已更改的文件", 17)
    index = stage / INDEX
    index.write_text(json.dumps({"version": version, "slot": slot, "files": incoming},
                                ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    inventory_hash = sha(index)
    archive = root / (".hmi-retiring-" + uuid.uuid4().hex)
    moved, added = [], []
    published = False

    def restore_previous():
        while moved:
            name = moved[-1]
            move_file(archive / name, old / name)
            moved.pop()

    try:
        if old != target:
            # Commit to a new directory before attempting any optional retirement.
            move_file(stage, target)
            published = True
        if retired:
            try:
                archive.mkdir()
                for name in retired:
                    dest = archive / name
                    dest.parent.mkdir(exist_ok=True, parents=True)
                    move_file(old / name, dest)
                    moved.append(name)
            except OSError:
                if not migrating or not published:
                    raise
                restore_previous()
                preserved = True
        if old == target:
            for relative in directories:
                (target / relative).mkdir(exist_ok=True, parents=True)
            for name in (*incoming, INDEX):
                dest = target / name
                dest.parent.mkdir(exist_ok=True, parents=True)
                move_file(stage / name, dest)
                added.append(name)
        previous = prior if migrating and not preserved else ""
        if receipt:
            receipt.write_text(f"[Install]\nSlot={slot}\nPrevious={previous}\nHash={inventory_hash}\n"
                               f"Preserved={int(preserved)}\n", encoding="ascii")
    except BaseException:
        for name in reversed(added):
            move_file(target / name, stage / name)
        restore_previous()
        if published:
            move_file(target, stage)
        prune(archive, retired)
        raise
    # Only verified program files, never unlisted user files, entered the retirement directory.
    if old:
        for name in moved:
            try:
                (archive / name).unlink()
            except OSError:
                pass
        prune(archive, retired)
        if preserved:
            return slot, "", inventory_hash
        if migrating:
            # The two sample workspaces ship with deliberately empty projects directories.
            sample_dirs = [name for name in directories if name.startswith("examples/") and
                           any(path.startswith(name.split("/.hmi-studio")[0]+"/") for path in retired)]
            prune(old, moved, sample_dirs)
        else:
            prune(stage, added, directories)
    return slot, previous, inventory_hash


def main():
    stage = Path(sys.argv[1])
    root = Path(os.environ["LOCALAPPDATA"]) / "Programs" / "HMI Studio"
    with gzip.open(BASE / "hmi-legacy-files.json.gz", "rt", encoding="utf-8") as stream:
        legacy = json.load(stream)
    install(root, stage, sys.argv[2], legacy, receipt=BASE / "install.ini")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError) as error:
        sys.exit(error_code(error))
