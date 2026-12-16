"""End-to-end pipeline test for sample-A."""

from __future__ import annotations

import shutil
from pathlib import Path

from plc_kernel.excel import load_points
from plc_kernel.naming import name_points
from plc_kernel.organize import organize
from plc_kernel.rules import add_terms, parse_rules
from plc_kernel.validate import validate

FIXTURE_RULES = Path(__file__).parent / "fixtures" / "naming.md"
SAMPLE_A_PATH = Path(__file__).parent.parent / "plc_defaults" / "samples" / "io" / "sample-A-单表合并标题.xlsx"


def test_sample_a_full_pipeline(tmp_path: Path):
    """
    Test full pipeline on sample-A:
    load -> organize -> name -> validate.
    Check pending terms include '搅拌' and '冷却塔'.
    Check validation reports ADDR_DUPLICATE.
    Supplement missing terms and verify points become 'auto'.
    """
    assert SAMPLE_A_PATH.is_file(), f"Sample A file not found at {SAMPLE_A_PATH}"

    # Copy rules to temp dir so we can test add_terms without touching project rules
    temp_rules_path = tmp_path / "naming.md"
    shutil.copy2(FIXTURE_RULES, temp_rules_path)

    # 1. Load points
    wf = load_points(SAMPLE_A_PATH, rules_path=str(temp_rules_path))
    assert len(wf.points) == 67

    # 2. Organize points
    organize(wf, rules=temp_rules_path)
    assert len(wf.points) == 67

    # 3. Name points
    name_points(wf, rules=temp_rules_path)

    # Check pending terms
    pending_dict = {t.term: t for t in wf.pending_terms}
    assert "搅拌" in pending_dict, "Expected '搅拌' in pending_terms"
    assert "冷却塔" in pending_dict, "Expected '冷却塔' in pending_terms"

    # Find points with '搅拌' and '冷却塔'
    mix_pts = [p for p in wf.points if "搅拌" in p.description]
    assert len(mix_pts) > 0
    assert all(p.name_status == "pending" for p in mix_pts)

    tower_pts = [p for p in wf.points if "冷却塔" in p.description]
    assert len(tower_pts) > 0
    assert all(p.name_status == "pending" for p in tower_pts)

    # 4. Validate
    val_res = validate(wf, rules=temp_rules_path)
    issues_by_code = val_res["summary"]["issues_by_code"]
    assert "ADDR_DUPLICATE" in issues_by_code, "Sample-A must report ADDR_DUPLICATE"
    assert issues_by_code["ADDR_DUPLICATE"] >= 2

    # 5. Supplement missing terms via add_terms
    new_terms = [
        {"zh": "搅拌", "en": "Mixer", "abbr": "Mix", "category": "设备"},
        {"zh": "冷却塔", "en": "Cooling Tower", "abbr": "CTwr", "category": "设备"},
    ]
    add_terms(temp_rules_path, new_terms)

    # 6. Re-run name_points with updated rules
    updated_rules = parse_rules(temp_rules_path)
    name_points(wf, rules=updated_rules)

    # Verify that points with '搅拌' and '冷却塔' have now transitioned to 'auto'
    for p in mix_pts:
        assert p.name_status == "auto", f"Point {p.id} ({p.description}) should be auto, got {p.name_status}"
        assert p.name is not None
        assert "Mix" in p.name

    for p in tower_pts:
        assert p.name_status == "auto", f"Point {p.id} ({p.description}) should be auto, got {p.name_status}"
        assert p.name is not None
        assert "CTwr" in p.name
