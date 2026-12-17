"""创建、检查和恢复 HMI Studio 的稳定版 ZIP 归档。"""

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import json
import ntpath
import os
from pathlib import Path
import re
import shutil
import stat
import zipfile
import zlib


ROOT_FILES = {"AGENTS.md", "PROJECT.md", "README.md", "CHANGELOG.md", ".gitignore"}
ROOT_DIRECTORIES = {"app", "hmi", "scripts", "docs", "pm", "examples"}
EXCLUDED_NAMES = {
    ".build", ".cache", ".claude", ".codex", ".git", ".hg", ".hmi-studio",
    ".idea", ".mypy_cache", ".pnpm-store", ".pytest_cache", ".ruff_cache", ".svn",
    ".venv", ".vscode", "__pycache__", "_backup", "_release", "_scratch",
    "appdata", "backup", "backups", "cache", "coverage", "desktop.ini", "local-config",
    "logs", "node_modules", "playwright-report", "release", "releases", "secrets",
    "target", "tauri-userdata", "temp", "test-results", "thumbs.db", "tmp", "user-data",
    "userdata", "本地数据", "备份", "待删除", "发布包",
    ".npmrc", ".pypirc", "private.pem", "credentials.json", "settings.local.json",
}
EXCLUDED_SUFFIXES = (
    ".egg-info", ".key", ".key.pem", ".log", ".p12", ".pfx", ".pyc", ".pyo",
    ".tmp", ".tsbuildinfo", ".whl",
)
SAMPLE_WORKSPACES = {
    ("examples", "io监控草案", "workspaces", "一号泵站", ".hmi-studio"),
    ("examples", "产线仿真", "templates", "包装生产线", ".hmi-studio"),
    ("examples", "产线仿真", "templates", "刚体夹取线", ".hmi-studio"),
    ("examples", "完整示例项目", "templates", "workspace", ".hmi-studio"),
}
VERIFICATION_LOGS = {
    ("docs", "验收", "sim-review", "visual", "cv_debug.log"),
    ("examples", "io监控草案", "exports", "5f62dacb8af843559345ae7161663542", "build.log"),
    *(("scripts", "算法复核", name) for name in (
        "existing-backend.log", "existing-frontend.log", "independent.log",
        "parity.log", "schema.log", "sequence-check.log",
    )),
}
MANIFEST = "STABLE-BACKUP-MANIFEST.json"
README = "STABLE-BACKUP-README.txt"
METADATA = {MANIFEST, README}
README_CONTENT = """HMI Studio 稳定版备份

项目文件使用相对于项目根目录的路径。清单记录每个文件的字节数、SHA-256 和修改时间。
在项目外的空目录中恢复。使用 scripts/stable_backup.py 的 verify 和 extract-to-empty 命令逐项核验。
本包保留正式桌面产物、原厂资源、项目源码、示例和资料。依赖、缓存、授权私钥、日常数据和本地配置另行维护。
""".encode("utf-8")
BLOCK_SIZE = 1024 * 1024
INVALID_WINDOWS_CHARS = re.compile(r'[<>:"\\|?*\x00-\x1f]')


def require(condition, message):
    if not condition:
        raise ValueError(message)


def excluded(parts):
    folded = tuple(part.casefold() for part in parts)
    if folded in SAMPLE_WORKSPACES or folded in VERIFICATION_LOGS:
        return False
    name = folded[-1]
    return (
        folded[:2] == ("hmi", "data")
        or folded[:3] == ("app", "tauri", "prerequisites")  # downloaded official installers
        or name in EXCLUDED_NAMES
        or name.endswith(EXCLUDED_SUFFIXES)
        or ".local." in name
        or name == ".env"
        or (name.startswith(".env.") and name not in {".env.example", ".env.sample", ".env.template"})
    )


def check_name(name, directory):
    parts = name.split("/")
    require(
        all(part and not INVALID_WINDOWS_CHARS.search(part) and not ntpath.isreserved(part)
            for part in parts),
        f"无效的 Windows 相对路径：{name!r}",
    )
    if name in METADATA and not directory:
        return
    require(
        (len(parts) == 1 and not directory and name in ROOT_FILES)
        or (parts[0] in ROOT_DIRECTORIES and (directory or len(parts) > 1)),
        f"不属于稳定版备份范围：{name!r}",
    )
    require(not any(excluded(parts[:end]) for end in range(1, len(parts) + 1)),
            f"不允许归档此路径：{name!r}")


def checked_stat(path, expected=None):
    info = path.lstat()
    attributes = getattr(info, "st_file_attributes", 0)
    require(not stat.S_ISLNK(info.st_mode) and not attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT,
            f"路径为链接或重解析点：{path}")
    kind = stat.S_IFMT(info.st_mode)
    require(kind in {stat.S_IFDIR, stat.S_IFREG} and (expected is None or kind == expected),
            f"路径类型无效：{path}")
    return info


def checked_directory(path):
    for parent in reversed(path.parents):
        checked_stat(parent, stat.S_IFDIR)
    return checked_stat(path, stat.S_IFDIR)


def signature(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns


@contextmanager
def open_input(path):
    checked_directory(path.parent)
    original = checked_stat(path, stat.S_IFREG)
    with path.open("rb") as stream:
        opened = os.fstat(stream.fileno())
        require(signature(opened) == signature(original),
                f"读取前文件发生变化：{path}")
        yield stream, original
        checked_directory(path.parent)
        current = os.fstat(stream.fileno())
        require(current.st_ctime_ns == opened.st_ctime_ns and signature(current) == signature(original)
                == signature(checked_stat(path, stat.S_IFREG)), f"读取期间文件发生变化：{path}")


def source_entries(root):
    checked_directory(root)
    entries = {}
    keys = set()

    def visit(path, parts, expected=None):
        if excluded(parts):
            return
        info = checked_stat(path, expected)
        directory = stat.S_ISDIR(info.st_mode)
        name = "/".join(parts)
        check_name(name, directory)
        key = name.casefold()
        require(key not in keys, f"路径重复：{name!r}")
        keys.add(key)
        entries[name] = (directory, signature(info))
        if directory:
            for child in sorted(path.iterdir()):
                visit(child, parts + (child.name,))

    for item in sorted(root.iterdir()):
        if item.name in ROOT_FILES:
            visit(item, (item.name,), stat.S_IFREG)
        elif item.name in ROOT_DIRECTORIES:
            visit(item, (item.name,), stat.S_IFDIR)
    require(any(not directory for directory, _ in entries.values()), "项目根目录中没有可归档的文件")
    return entries


def digest(stream, destination=None):
    checksum = hashlib.sha256()
    size = 0
    while block := stream.read(BLOCK_SIZE):
        checksum.update(block)
        size += len(block)
        if destination is not None:
            destination.write(block)
    return {"bytes": size, "sha256": checksum.hexdigest()}


def create(root, output):
    require(output.suffix.casefold() == ".zip", "归档文件名必须以 .zip 结尾")
    checked_directory(output.parent)
    if output.is_relative_to(root):
        parts = output.relative_to(root).parts
        require(parts and (parts[0].casefold() not in ROOT_DIRECTORIES
                           or any(excluded(parts[:end]) for end in range(1, len(parts) + 1))),
                "归档文件必须位于项目备份内容之外")
    source = source_entries(root)
    created = datetime.now(timezone.utc)
    manifest = {"format": 1, "created_utc": created.isoformat(), "directories": {}, "files": {}}
    with output.open("xb") as stream, zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, (directory, original) in source.items():
            if directory:
                archive.mkdir(name)
                manifest["directories"][name] = original[-1]
                continue
            with open_input(root / name) as (reader, info):
                require(signature(info) == original, f"归档期间文件发生变化：{name}")
                entry = zipfile.ZipInfo(name, created.timetuple()[:6])
                entry.compress_type = zipfile.ZIP_DEFLATED
                entry.file_size = info.st_size
                entry.external_attr = (stat.S_IFREG | 0o644) << 16
                with archive.open(entry, "w") as writer:
                    metadata = digest(reader, writer)
                require(metadata["bytes"] == info.st_size, f"归档期间文件长度发生变化：{name}")
                manifest["files"][name] = {**metadata, "mtime_ns": info.st_mtime_ns}
        require(source_entries(root) == source, "归档期间项目内容发生变化，请使用新的候选文件重试")
        archive.writestr(README, README_CONTENT)
        manifest["readme"] = {"bytes": len(README_CONTENT), "sha256": hashlib.sha256(README_CONTENT).hexdigest()}
        archive.writestr(MANIFEST, json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    return inspect_archive(output)


def unique_json_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, f"清单字段重复：{key!r}")
        result[key] = value
    return result


def read_manifest(archive):
    entries = {}
    keys = set()
    for entry in archive.infolist():
        filename = entry.filename
        require(filename == entry.orig_filename, f"ZIP 条目名称无效：{entry.orig_filename!r}")
        directory = entry.is_dir()
        name = filename[:-1] if directory else filename
        check_name(name, directory)
        key = name.casefold()
        require(key not in keys, f"ZIP 条目重复：{filename!r}")
        keys.add(key)
        kind = stat.S_IFMT(entry.external_attr >> 16)
        flags = entry.external_attr & 0xFFFF
        require(kind in {0, stat.S_IFDIR if directory else stat.S_IFREG}
                and not flags & stat.FILE_ATTRIBUTE_REPARSE_POINT
                and (directory or not flags & stat.FILE_ATTRIBUTE_DIRECTORY),
                f"ZIP 条目类型无效：{filename!r}")
        require(not entry.flag_bits & 1 and entry.compress_type in {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED},
                f"ZIP 条目编码无效：{filename!r}")
        if directory:
            require(entry.file_size == entry.compress_size == entry.CRC == 0,
                    f"ZIP 目录包含数据：{filename!r}")
            with archive.open(entry) as marker:
                require(not marker.read(1), f"ZIP 目录包含数据：{filename!r}")
        entries[name] = entry

    require(METADATA <= entries.keys(), "ZIP 缺少备份清单或说明")
    with archive.open(entries[MANIFEST]) as stream:
        contents = stream.read(16 * BLOCK_SIZE + 1)
    require(len(contents) <= 16 * BLOCK_SIZE, "备份清单超过 16 MiB")
    manifest = json.loads(contents.decode("utf-8"), object_pairs_hook=unique_json_object)
    require(isinstance(manifest, dict) and set(manifest) == {"format", "created_utc", "directories", "files", "readme"}
            and type(manifest["format"]) is int and manifest["format"] == 1
            and isinstance(manifest["created_utc"], str) and isinstance(manifest["directories"], dict)
            and isinstance(manifest["files"], dict) and manifest["files"], "备份清单格式不受支持")
    created = datetime.fromisoformat(manifest["created_utc"])
    require(created.tzinfo == timezone.utc, "清单的创建时间缺少 UTC 时区")

    directories = manifest["directories"]
    files = manifest["files"]
    require(directories.keys() == {name for name, entry in entries.items() if entry.is_dir()}
            and files.keys() == entries.keys() - directories.keys() - METADATA,
            "ZIP 条目与清单不一致")
    for name in directories.keys() | files.keys():
        parent = name.rpartition("/")[0]
        require(not parent or parent in directories, f"清单缺少父目录：{name!r}")
    for name, mtime in directories.items():
        require(type(mtime) is int and -(2**63) <= mtime < 2**63, f"目录时间无效：{name!r}")

    for name, metadata in {**files, README: manifest["readme"]}.items():
        expected = {"bytes", "sha256"} if name == README else {"bytes", "sha256", "mtime_ns"}
        require(isinstance(metadata, dict) and set(metadata) == expected
                and type(metadata["bytes"]) is int and metadata["bytes"] == entries[name].file_size
                and isinstance(metadata["sha256"], str) and re.fullmatch(r"[0-9a-f]{64}", metadata["sha256"])
                and (name == README or (type(metadata["mtime_ns"]) is int and -(2**63) <= metadata["mtime_ns"] < 2**63)),
                f"文件清单无效：{name!r}")
        with archive.open(entries[name]) as reader:
            actual = digest(reader)
        require(actual["bytes"] == metadata["bytes"] and actual["sha256"] == metadata["sha256"],
                f"文件校验失败：{name!r}")
    return manifest


def restore_mtime(path, kind, time_ns):
    info = checked_stat(path, kind)
    os.utime(path, ns=(info.st_atime_ns, time_ns))
    require(checked_stat(path, kind).st_mtime_ns == time_ns, f"文件系统无法精确恢复修改时间：{path}")


def extract(archive, manifest, destination):
    checked_directory(destination.parent)
    try:
        checked_stat(destination, stat.S_IFDIR)
    except FileNotFoundError:
        destination.mkdir()
    require(not any(destination.iterdir()), f"恢复目标目录必须为空：{destination}")
    directories = sorted(manifest["directories"], key=lambda name: (name.count("/"), name))
    for name in directories:
        path = destination / name
        checked_directory(path.parent)
        path.mkdir()
    for name, expected in manifest["files"].items():
        path = destination / name
        checked_directory(path.parent)
        with archive.open(name) as reader, path.open("xb") as writer:
            shutil.copyfileobj(reader, writer, BLOCK_SIZE)
        with open_input(path) as (reader, _):
            actual = digest(reader)
        require(actual["bytes"] == expected["bytes"] and actual["sha256"] == expected["sha256"],
                f"恢复文件校验失败：{name!r}")
        restore_mtime(path, stat.S_IFREG, expected["mtime_ns"])
    for name in reversed(directories):
        restore_mtime(destination / name, stat.S_IFDIR, manifest["directories"][name])


def inspect_archive(path, destination=None):
    with open_input(path) as (stream, info):
        with zipfile.ZipFile(stream) as archive:
            manifest = read_manifest(archive)
            if destination is not None:
                extract(archive, manifest, destination)
        stream.seek(0)
        checksum = hashlib.file_digest(stream, "sha256").hexdigest()
    return {
        "created_utc": manifest["created_utc"],
        "files": len(manifest["files"]),
        "directories": len(manifest["directories"]),
        "bytes": sum(item["bytes"] for item in manifest["files"].values()),
        "archive_bytes": info.st_size,
        "archive_sha256": checksum,
    }


def absolute(argument):
    return Path(os.path.abspath(argument))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("create", "verify", "extract-to-empty"):
        command = commands.add_parser(name)
        command.add_argument("--archive", required=True, type=absolute)
        if name == "create":
            command.add_argument("--project-root", required=True, type=absolute)
        elif name == "extract-to-empty":
            command.add_argument("--destination", required=True, type=absolute)
    args = parser.parse_args()
    try:
        if args.command == "create":
            summary = create(args.project_root, args.archive)
        else:
            summary = inspect_archive(args.archive, getattr(args, "destination", None))
    except (OSError, ValueError, RuntimeError, EOFError, zipfile.BadZipFile, zlib.error) as error:
        parser.exit(1, f"稳定版备份操作失败：{error}\n")
    print(json.dumps(summary, ensure_ascii=False))


if __name__ == "__main__":
    main()
