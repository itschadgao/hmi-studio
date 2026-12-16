"""Tests for rules parser and terms management."""

from __future__ import annotations

import shutil
from pathlib import Path

import pytest

from plc_kernel.errors import KernelError
from plc_kernel.rules import add_terms, parse_rules

FIXTURE_RULES = Path(__file__).parent / "fixtures" / "naming.md"


def test_parse_rules_valid():
    """Test parsing standard naming.md rules."""
    rules = parse_rules(FIXTURE_RULES)

    assert rules.naming_format["case_style"] == "PascalCase"
    assert rules.naming_format["separator"] == "_"
    assert rules.naming_format["max_length"] == 32
    assert rules.naming_format["number_position"] == "设备后"
    assert "{地址}" in rules.naming_format["spare_format"]

    assert "DI" in rules.signals
    assert rules.signals["DI"].prefix == "DI_"
    assert rules.signals["DI"].tia_type == "Bool"
    assert rules.signals["DI"].codesys_type == "BOOL"

    # Test dictionary terms and synonyms
    assert "泵" in rules.dictionary
    assert rules.dictionary["泵"].abbr == "Pmp"
    assert rules.dictionary["泵"].category == "设备"

    # Synonyms / split
    assert "阀" in rules.dictionary
    assert "阀门" in rules.dictionary
    assert rules.dictionary["阀"].abbr == "Vlv"
    assert rules.dictionary["阀门"].abbr == "Vlv"

    assert "启动" in rules.dictionary
    assert "起动" in rules.dictionary

    assert rules.organize_rules["signal_order"] == ["DI", "DO", "AI", "AO"]
    assert "备用" in rules.organize_rules["spare_keywords"]
    assert "spare" in rules.organize_rules["spare_keywords"]

    assert rules.export_settings["codesys_write_at"] is True
    assert len(rules.ai_notes) > 0
    assert len(rules.warnings) == 0


def test_parse_rules_file_not_found():
    """Test error when rules file does not exist."""
    with pytest.raises(KernelError) as exc_info:
        parse_rules("non_existent_rules.md")
    assert exc_info.value.code == "FILE_NOT_FOUND"


def test_add_terms_success(tmp_path: Path):
    """Test appending terms preserving rest of file byte-for-byte."""
    temp_rules = tmp_path / "naming.md"
    shutil.copy2(FIXTURE_RULES, temp_rules)

    original_bytes = temp_rules.read_bytes()

    new_terms = [
        {"zh": "搅拌", "en": "Mixer", "abbr": "Mix", "category": "设备", "comment": "测试"},
        {"zh": "冷却塔", "en": "Cooling Tower", "abbr": "CTwr", "category": "设备", "comment": ""},
    ]

    res = add_terms(temp_rules, new_terms)
    assert res["added"] == 2

    # Parse again to verify
    updated_rules = parse_rules(temp_rules)
    assert "搅拌" in updated_rules.dictionary
    assert updated_rules.dictionary["搅拌"].abbr == "Mix"
    assert "冷却塔" in updated_rules.dictionary
    assert updated_rules.dictionary["冷却塔"].abbr == "CTwr"

    # Check that new row exists and rest of file is intact
    updated_text = temp_rules.read_text(encoding="utf-8")
    assert "| 搅拌 | Mixer | Mix | 设备 | 测试 |" in updated_text
    assert "## 补充说明" in updated_text


def test_add_terms_conflict(tmp_path: Path):
    """Test conflict when term already exists in dictionary."""
    temp_rules = tmp_path / "naming.md"
    shutil.copy2(FIXTURE_RULES, temp_rules)
    original_bytes = temp_rules.read_bytes()

    # '泵' already exists
    with pytest.raises(KernelError) as exc_info:
        add_terms(temp_rules, [{"zh": "泵", "en": "Pump", "abbr": "Pmp"}])
    assert exc_info.value.code == "TERM_CONFLICT"

    # '阀门' exists via '阀/阀门'
    with pytest.raises(KernelError) as exc_info:
        add_terms(temp_rules, [{"zh": "阀门", "en": "Valve", "abbr": "Vlv"}])
    assert exc_info.value.code == "TERM_CONFLICT"

    # Verify file was not modified
    assert temp_rules.read_bytes() == original_bytes
