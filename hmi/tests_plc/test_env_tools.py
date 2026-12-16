"""Unit tests for engineering-tools detection (T29, read-only; T37 Openness rework)."""

from __future__ import annotations

from pathlib import Path

from plc_kernel import api
from plc_kernel import env_tools
from plc_kernel.env_tools import detect_engineering_tools


def _make_tia_install(root: Path, dirname: str, with_openness: bool = True) -> Path:
    portal = root / dirname
    (portal / "Bin").mkdir(parents=True)
    (portal / "Bin" / "Siemens.Automation.Portal.exe").write_bytes(b"fake")
    if with_openness:
        version = dirname.split()[-1].upper()
        dll_dir = portal / "PublicAPI" / version
        dll_dir.mkdir(parents=True)
        (dll_dir / "Siemens.Engineering.dll").write_bytes(b"fake")
    return portal


def _make_v20_net48_install(root: Path) -> Path:
    """V20 with the assembly in the net48 sub-directory."""
    portal = root / "Portal V20"
    (portal / "Bin").mkdir(parents=True)
    (portal / "Bin" / "Siemens.Automation.Portal.exe").write_bytes(b"fake")
    dll_dir = portal / "PublicAPI" / "V20" / "net48"
    dll_dir.mkdir(parents=True)
    (dll_dir / "Siemens.Engineering.dll").write_bytes(b"fake")
    return portal


def _make_v21_install(root: Path) -> Path:
    """V21 real-world layout from the user's machine: split assemblies under
    PublicAPI\\V21\\net48, no single Siemens.Engineering.dll."""
    portal = root / "Portal V21"
    (portal / "Bin").mkdir(parents=True)
    (portal / "Bin" / "Siemens.Automation.Portal.exe").write_bytes(b"fake")
    dll_dir = portal / "PublicAPI" / "V21" / "net48"
    dll_dir.mkdir(parents=True)
    for name in (
        "Siemens.Engineering.Base.dll",
        "Siemens.Engineering.Step7.dll",
        "Siemens.Engineering.WinCC.dll",
        "Siemens.Engineering.WinCCUnified.dll",
    ):
        (dll_dir / name).write_bytes(b"fake")
    return portal


def _make_codesys_install(root: Path, dirname: str) -> Path:
    codesys = root / dirname
    (codesys / "CODESYS" / "Common").mkdir(parents=True)
    (codesys / "CODESYS" / "Common" / "CODESYS.exe").write_bytes(b"fake")
    return codesys


class TestDetectEngineeringTools:
    def test_fake_tia_and_codesys_installs(self, tmp_path: Path):
        siemens = tmp_path / "Automation"
        siemens.mkdir()
        _make_tia_install(siemens, "Portal V20")
        _make_tia_install(siemens, "Portal V17", with_openness=False)
        pf = tmp_path / "PF"
        pf.mkdir()
        _make_codesys_install(pf, "CODESYS 3.5.19.50")
        pf_x86 = tmp_path / "PFx86"
        pf_x86.mkdir()

        res = detect_engineering_tools(
            siemens_root=str(siemens),
            program_files=str(pf),
            program_files_x86=str(pf_x86),
        )

        versions = [item["version"] for item in res["tia"]["installed"]]
        assert "V20" in versions
        assert "V17" in versions
        # Sorted by version descending.
        assert versions.index("V20") < versions.index("V17")
        assert res["tia"]["running"] is False
        # Openness: dll exists for V20, group check runs whoami (may fail
        # without raising); only assert shape, not availability.
        assert set(res["tia"]["openness"].keys()) == {
            "available", "reason", "assemblies", "core_dll",
        }
        assert isinstance(res["tia"]["openness"]["available"], bool)
        v20 = [a for a in res["tia"]["openness"]["assemblies"] if a["version"] == "V20"]
        assert len(v20) == 1
        assert v20[0]["core"].endswith("Siemens.Engineering.dll")
        assert v20[0]["core_name"] == "Siemens.Engineering.dll"
        assert v20[0]["framework"] == "classic"
        assert res["tia"]["openness"]["core_dll"] == v20[0]["core"]

        assert res["codesys"]["installed"] == [
            {"version": "3.5.19.50", "path": str(pf / "CODESYS 3.5.19.50")}
        ]
        assert res["codesys"]["running"] is False
        assert res["platform"] == "win32" or res["platform"]

    def test_v20_net48_subdir(self, tmp_path: Path):
        siemens = tmp_path / "Automation"
        siemens.mkdir()
        _make_v20_net48_install(siemens)

        res = detect_engineering_tools(
            siemens_root=str(siemens),
            program_files=str(tmp_path),
            program_files_x86=str(tmp_path),
        )
        assemblies = res["tia"]["openness"]["assemblies"]
        assert len(assemblies) == 1
        entry = assemblies[0]
        assert entry["version"] == "V20"
        assert entry["framework"] == "net48"
        assert entry["core"].endswith("Siemens.Engineering.dll")
        assert entry["source"] == "disk"

    def test_v21_split_assemblies(self, tmp_path: Path):
        """V21 has no Siemens.Engineering.dll; Base.dll is the core."""
        siemens = tmp_path / "Automation"
        siemens.mkdir()
        portal = _make_v21_install(siemens)

        res = detect_engineering_tools(
            siemens_root=str(siemens),
            program_files=str(tmp_path),
            program_files_x86=str(tmp_path),
        )
        assemblies = res["tia"]["openness"]["assemblies"]
        assert len(assemblies) == 1
        entry = assemblies[0]
        assert entry["version"] == "V21"
        assert entry["framework"] == "net48"
        assert entry["core_name"] == "Siemens.Engineering.Base.dll"
        assert entry["core"] == str(
            portal / "PublicAPI" / "V21" / "net48" / "Siemens.Engineering.Base.dll"
        )
        assert entry["step7"] is True
        assert entry["wincc"] is True
        assert entry["wincc_unified"] is True
        assert "Siemens.Engineering.WinCCUnified.dll" in entry["files"]
        assert "Siemens.Engineering.dll" not in entry["files"]
        assert res["tia"]["openness"]["core_dll"] == entry["core"]

    def test_v21_without_base_reports_base_name(self, tmp_path: Path):
        """V21 dir without Base.dll: reason must name Base.dll."""
        siemens = tmp_path / "Automation"
        portal = siemens / "Portal V21"
        (portal / "Bin").mkdir(parents=True)
        (portal / "Bin" / "Siemens.Automation.Portal.exe").write_bytes(b"fake")
        dll_dir = portal / "PublicAPI" / "V21" / "net48"
        dll_dir.mkdir(parents=True)
        (dll_dir / "Siemens.Engineering.Step7.dll").write_bytes(b"fake")

        res = detect_engineering_tools(
            siemens_root=str(siemens),
            program_files=str(tmp_path),
            program_files_x86=str(tmp_path),
        )
        openness = res["tia"]["openness"]
        assert openness["available"] is False
        assert openness["core_dll"] is None
        assert "Siemens.Engineering.Base.dll" in openness["reason"]

    def test_non_c_install_root(self, tmp_path: Path):
        """A non-C Automation root injected via siemens_root is fully scanned."""
        siemens = tmp_path / "D_drive" / "Siemens" / "Automation"
        siemens.mkdir(parents=True)
        _make_v21_install(siemens)

        res = detect_engineering_tools(
            siemens_root=str(siemens),
            program_files=str(tmp_path),
            program_files_x86=str(tmp_path),
        )
        assert [i["version"] for i in res["tia"]["installed"]] == ["V21"]
        assert res["tia"]["installed"][0]["path"] == str(siemens / "Portal V21")
        entry = res["tia"]["openness"]["assemblies"][0]
        assert entry["core_name"] == "Siemens.Engineering.Base.dll"
        assert entry["core"].startswith(str(siemens))

    def test_registry_pointed_path(self, tmp_path: Path, monkeypatch):
        """Fake Openness registry pointing at a non-C path is honoured even
        when the directory scan root does not contain the install."""
        target = tmp_path / "E_drive" / "Siemens" / "Automation"
        portal = _make_v21_install(target)
        base_dll = portal / "PublicAPI" / "V21" / "net48" / "Siemens.Engineering.Base.dll"

        fake_entries = [
            {
                "portal": "V21",
                "assembly_version": "21.0.0.0",
                "framework": "net48",
                "name": "Siemens.Engineering.Base",
                "path": str(base_dll),
            },
            {
                "portal": "V21",
                "assembly_version": "21.0.0.0",
                "framework": "net48",
                "name": "Siemens.Engineering.WinCCUnified",
                "path": str(base_dll.parent / "Siemens.Engineering.WinCCUnified.dll"),
            },
        ]
        monkeypatch.setattr(env_tools, "_OPENNESS_REGISTRY_READER", lambda: fake_entries)
        monkeypatch.setattr(env_tools, "_INSTALLED_SW_READER", lambda: [])

        res = detect_engineering_tools(
            program_files=str(tmp_path),
            program_files_x86=str(tmp_path),
        )
        versions = [i["version"] for i in res["tia"]["installed"]]
        assert "V21" in versions
        v21_path = next(i["path"] for i in res["tia"]["installed"] if i["version"] == "V21")
        assert v21_path == str(portal)
        entry = next(
            a for a in res["tia"]["openness"]["assemblies"] if a["version"] == "V21"
        )
        assert entry["core"] == str(base_dll)
        assert entry["framework"] == "net48"
        assert entry["wincc_unified"] is True
        assert entry["source"] in ("disk+registry", "registry")

    def test_registry_only_without_disk(self, tmp_path: Path, monkeypatch):
        """Registry entries for a path that does not exist still produce an
        assemblies entry (source registry, version known)."""
        monkeypatch.setattr(
            env_tools,
            "_OPENNESS_REGISTRY_READER",
            lambda: [{
                "portal": "V21",
                "assembly_version": "21.0.0.0",
                "framework": "net48",
                "name": "Siemens.Engineering.Base",
                "path": r"D:\\NoSuchDir\\Portal V21\\PublicAPI\\V21\\net48\\Siemens.Engineering.Base.dll",
            }],
        )
        monkeypatch.setattr(env_tools, "_INSTALLED_SW_READER", lambda: [])

        res = detect_engineering_tools(
            program_files=str(tmp_path),
            program_files_x86=str(tmp_path),
        )
        versions = [i["version"] for i in res["tia"]["installed"]]
        assert "V21" in versions
        entry = next(
            a for a in res["tia"]["openness"]["assemblies"] if a["version"] == "V21"
        )
        assert entry["core"].endswith("Siemens.Engineering.Base.dll")
        assert entry["framework"] == "net48"
        assert entry["source"] == "registry"

    def test_nothing_installed(self, tmp_path: Path):
        res = detect_engineering_tools(
            siemens_root=str(tmp_path / "empty-automation"),
            program_files=str(tmp_path / "empty-pf"),
            program_files_x86=str(tmp_path / "empty-pfx86"),
        )
        assert res["tia"]["installed"] == []
        assert res["tia"]["openness"]["available"] is False
        assert res["tia"]["openness"]["reason"] == "未检测到博途安装"
        assert res["tia"]["openness"]["assemblies"] == []
        assert res["tia"]["openness"]["core_dll"] is None
        assert res["codesys"]["installed"] == []
        assert res["codesys"]["running"] is False

    def test_tia_dir_without_exe_ignored(self, tmp_path: Path):
        siemens = tmp_path / "Automation"
        (siemens / "Portal V20").mkdir(parents=True)  # no Bin exe
        res = detect_engineering_tools(
            siemens_root=str(siemens),
            program_files=str(tmp_path),
            program_files_x86=str(tmp_path),
        )
        assert res["tia"]["installed"] == []

    def test_non_windows_returns_not_detected(self, tmp_path: Path):
        res = detect_engineering_tools(
            siemens_root=str(tmp_path),
            program_files=str(tmp_path),
            program_files_x86=str(tmp_path),
            platform="linux",
        )
        assert res["tia"]["installed"] == []
        assert res["tia"]["openness"] == {
            "available": False,
            "reason": "非 Windows 平台，未检测",
            "assemblies": [],
            "core_dll": None,
        }
        assert res["tia"]["running"] is False
        assert res["codesys"] == {"installed": [], "running": False}
        assert res["platform"] == "linux"

    def test_registered_in_api_and_rpc(self, tmp_path: Path):
        import json

        assert "detect_engineering_tools" in api.API_METHODS
        raw = json.dumps({
            "method": "detect_engineering_tools",
            "params": {
                "siemens_root": str(tmp_path),
                "program_files": str(tmp_path),
                "program_files_x86": str(tmp_path),
            },
        })
        res = api.execute_rpc(raw)
        assert res["ok"] is True
        assert "tia" in res["result"]
        assert "codesys" in res["result"]
