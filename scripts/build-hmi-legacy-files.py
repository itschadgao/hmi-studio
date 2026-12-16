"""生成旧版 HMI Studio 程序文件的 SHA-256 清单，仅在 Windows 上运行。"""

import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess


# These exact packages were verified with /S /EXTRACTONLY in T095–T100.
RELEASES = {
    "0.4.0": ("526fc552ec9cdb7b91eb7ac19a03740c3f284912e6e613fa50e6b29cddabef00", 2734),
    "0.4.1": ("3389a0867e6caafcf6acc8536b218bcdbcc8472815d41c5d73757ca98ac0ad6e", 2734),
    "0.4.2": ("fb62d90415b5bde3403fa58b62a28dfff8aa9574f83f9c90a90bc0183ab1ee03", 2742),
    "0.4.3": ("f8bdd6c093f060f8d36b94aa8ac4ce139eb282d294835863c8b7ab12d6a8b3be", 2747),
    "0.4.4": ("41da962a877a41dd8225ce936b6c70a023563ffe33762db2e4e52a29a9ec4d47", 2750),
    "0.4.5": ("ea049d5673d96a9b8012db5c0c81b5ddbf16864adeefc9e792b2224e002a2bd9", 2750),
}
OUTPUT_NAME = "hmi-legacy-files.json.gz"
PROJECT = Path(os.path.abspath(__file__)).parent.parent


def plain_stat(path):
    info = path.lstat()
    if stat.S_ISLNK(info.st_mode) or info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError(f"路径包含链接或重解析点 {path}")
    return info


def plain_directory(path):
    for part in (*reversed(path.parents), path):
        if not stat.S_ISDIR(plain_stat(part).st_mode):
            raise ValueError(f"不是普通目录 {part}")


def sha256(path):
    if not stat.S_ISREG(plain_stat(path).st_mode):
        raise ValueError(f"不是普通文件 {path}")
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def verify_packages():
    packages = {}
    for version, (expected_hash, _) in RELEASES.items():
        directory = PROJECT / "releases" / version
        plain_directory(directory)
        package = directory / f"HMIStudio-{version}-win-x64-Setup.exe"
        checksum = package.with_suffix(".exe.sha256")
        if not stat.S_ISREG(plain_stat(checksum).st_mode):
            raise ValueError(f"不是普通摘要文件 {checksum}")
        if checksum.read_text(encoding="ascii").split() != [expected_hash, package.name]:
            raise ValueError(f"版本发布摘要不匹配 {checksum}")
        if sha256(package) != expected_hash:
            raise ValueError(f"版本安装包校验失败 {package}")
        packages[version] = package
    return packages


def extract(package, version, directory):
    directory.mkdir()
    copy = directory / package.name
    with package.open("rb") as source, copy.open("xb") as destination:
        shutil.copyfileobj(source, destination)
    if sha256(copy) != RELEASES[version][0]:
        raise ValueError(f"安装包副本校验失败 {copy}")

    environment = os.environ.copy()
    isolation = directory / "isolation"
    isolation.mkdir()
    for name in ("APPDATA", "LOCALAPPDATA", "HMI_STUDIO_DATA", "AIPM_DATA_DIR", "TEMP", "TMP"):
        isolated_path = isolation / name
        isolated_path.mkdir()
        environment[name] = str(isolated_path)
    environment["HMI_LEGACY_EXTRACT_PACKAGE"] = str(copy)
    powershell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    subprocess.run(
        [
            str(powershell), "-NoProfile", "-NonInteractive", "-Command",
            "$ErrorActionPreference = 'Stop'; "
            "$result = Start-Process -FilePath $env:HMI_LEGACY_EXTRACT_PACKAGE "
            "-ArgumentList '/S','/EXTRACTONLY' -WindowStyle Hidden -Wait -PassThru; "
            "exit $result.ExitCode",
        ],
        cwd=directory,
        env=environment,
        check=True,
    )
    return directory / f"HMIStudio-{version}"


def inventory(root, version):
    plain_directory(root)
    files = {}
    directories = [root]
    while directories:
        directory = directories.pop()
        for path in directory.iterdir():
            mode = plain_stat(path).st_mode
            if stat.S_ISDIR(mode):
                directories.append(path)
                continue
            if not stat.S_ISREG(mode):
                raise ValueError(f"不是普通文件 {path}")
            relative = path.relative_to(root).as_posix()
            if relative.casefold() != "uninstall.exe":
                files[relative] = sha256(path)

    if len({path.casefold() for path in files}) != len(files):
        raise ValueError(f"{version} 的清单包含大小写冲突的路径")
    if len(files) != RELEASES[version][1]:
        raise ValueError(f"{version} 解包文件数不匹配，得到 {len(files)} 项")
    if "VERSION.txt" not in files or (root / "VERSION.txt").read_text(encoding="utf-8-sig").strip() != version:
        raise ValueError(f"解包内容的版本号不匹配 {root}")
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("work_dir", type=Path, help="项目 tmp 下尚未创建的子目录，父目录必须已存在")
    parser.add_argument("--publish", action="store_true", help="把验证通过的清单写入 scripts")
    args = parser.parse_args()
    if os.name != "nt":
        parser.error("仅支持 Windows")
    work_dir = Path(os.path.abspath(args.work_dir))
    if (PROJECT / "tmp") not in work_dir.parents:
        parser.error("工作目录必须在项目 tmp 内")
    plain_directory(work_dir.parent)
    plain_directory(PROJECT / "scripts")
    packages = verify_packages()
    work_dir.mkdir()
    manifest = {}
    for version, package in packages.items():
        manifest[version] = inventory(extract(package, version, work_dir / version), version)
        print(f"{version} 校验通过，{len(manifest[version])} 个文件", flush=True)

    staged = work_dir / OUTPUT_NAME
    data = json.dumps(manifest, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    with staged.open("xb") as destination:
        with gzip.GzipFile(filename="", mode="wb", fileobj=destination, mtime=0) as compressed:
            compressed.write(data)
    with gzip.open(staged, "rt", encoding="utf-8") as source:
        if json.load(source) != manifest:
            raise ValueError(f"压缩清单读回复核失败 {staged}")
    if args.publish:
        output = PROJECT / "scripts" / OUTPUT_NAME
        try:
            mode = plain_stat(output).st_mode
        except FileNotFoundError:
            pass
        else:
            if not stat.S_ISREG(mode):
                raise ValueError(f"不是普通文件 {output}")
        staged.replace(output)
    else:
        output = staged
    print(f"{output} · {output.stat().st_size:,} 字节 · SHA-256 {sha256(output)}")


if __name__ == "__main__":
    main()
