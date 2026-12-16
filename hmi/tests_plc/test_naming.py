"""Tests for naming, tokenization, and term tracking."""

from __future__ import annotations

from pathlib import Path

from plc_kernel.model import Address, Point, Workfile
from plc_kernel.naming import get_pending_terms, list_points, name_points, set_names, tokenize
from plc_kernel.rules import parse_rules

FIXTURE_RULES = Path(__file__).parent / "fixtures" / "naming.md"


def test_naming_required_cases():
    """
    Mandatory test cases from task card:
    - 1#泵运行反馈 (DI) -> DI_Pmp1_Run_Fb
    - 急停按钮 (DI) -> DI_EStop_Pb
    - 2#罐液位 (AI) -> AI_Tk2_Lvl
    """
    rules = parse_rules(FIXTURE_RULES)

    p1 = Point(id="P0001", source={}, raw={}, description="1#泵运行反馈", signal="DI")
    p2 = Point(id="P0002", source={}, raw={}, description="急停按钮", signal="DI")
    p3 = Point(id="P0003", source={}, raw={}, description="2#罐液位", signal="AI")

    wf = Workfile(points=[p1, p2, p3])
    name_points(wf, rules)

    assert p1.name == "DI_Pmp1_Run_Fb"
    assert p1.name_status == "auto"

    assert p2.name == "DI_EStop_Pb"
    assert p2.name_status == "auto"

    assert p3.name == "AI_Tk2_Lvl"
    assert p3.name_status == "auto"


def test_naming_spare_points():
    """Test spare point naming formats."""
    rules = parse_rules(FIXTURE_RULES)

    p1 = Point(
        id="P0001",
        source={},
        raw={},
        description="备用",
        signal="DI",
        spare=True,
        address=Address("I", "X", 0, 0, "I0.0"),
    )
    p2 = Point(
        id="P0002",
        source={},
        raw={},
        description="备用",
        signal="AI",
        spare=True,
        address=Address("I", "W", 64, None, "%IW64"),
    )
    p3 = Point(
        id="P0003",
        source={},
        raw={},
        description="备用",
        signal="DI",
        spare=True,
        address=None,
    )

    wf = Workfile(points=[p1, p2, p3])
    name_points(wf, rules)

    assert p1.name == "Spare_I0_0"
    assert p1.name_status == "auto"

    assert p2.name == "Spare_IW64"
    assert p2.name_status == "auto"

    assert p3.name == "Spare_P0003"
    assert p3.name_status == "auto"


def test_naming_preserved_confirmed_manual():
    """Test that confirmed and manual point names are not overwritten."""
    rules = parse_rules(FIXTURE_RULES)

    p1 = Point(id="P0001", source={}, raw={}, description="1#泵运行反馈", signal="DI", name="Custom_Pmp1", name_status="confirmed")
    p2 = Point(id="P0002", source={}, raw={}, description="急停按钮", signal="DI", name="Custom_EStop", name_status="manual")

    wf = Workfile(points=[p1, p2])
    name_points(wf, rules)

    assert p1.name == "Custom_Pmp1"
    assert p1.name_status == "confirmed"

    assert p2.name == "Custom_EStop"
    assert p2.name_status == "manual"


def test_naming_unknown_and_pending_terms():
    """Test unknown words handling and pending_terms aggregation."""
    rules = parse_rules(FIXTURE_RULES)

    p1 = Point(id="P0001", source={}, raw={}, description="1#搅拌电机运行反馈", signal="DI")
    p2 = Point(id="P0002", source={}, raw={}, description="2#搅拌电机故障", signal="DI")
    p3 = Point(id="P0003", source={}, raw={}, description="冷却塔风机运行反馈", signal="DI")

    wf = Workfile(points=[p1, p2, p3])
    name_points(wf, rules)

    assert p1.name is None
    assert p1.name_status == "pending"
    assert p2.name is None
    assert p2.name_status == "pending"
    assert p3.name is None
    assert p3.name_status == "pending"

    pending = get_pending_terms(wf)
    terms_dict = {t["term"]: t for t in pending}

    assert "搅拌" in terms_dict
    assert terms_dict["搅拌"]["count"] == 2
    assert len(terms_dict["搅拌"]["examples"]) == 2

    assert "冷却塔" in terms_dict
    assert terms_dict["冷却塔"]["count"] == 1


def test_set_names():
    """Test set_names manual / AI overrides."""
    p1 = Point(id="P0001", source={}, raw={}, description="搅拌", signal="DI", name=None, name_status="pending")
    wf = Workfile(points=[p1])

    set_names(wf, [{"id": "P0001", "name": "DI_Mix1_Run", "status": "ai"}])
    assert p1.name == "DI_Mix1_Run"
    assert p1.name_status == "ai"


def test_list_points():
    """Test filtering and pagination of points."""
    p1 = Point(id="P0001", source={}, raw={}, description="A", signal="DI", name_status="auto")
    p2 = Point(id="P0002", source={}, raw={}, description="B", signal="DO", name_status="pending")
    p3 = Point(id="P0003", source={}, raw={}, description="C", signal="DI", name_status="pending")
    wf = Workfile(points=[p1, p2, p3])

    res_all = list_points(wf, page=1, page_size=2)
    assert res_all["total"] == 3
    assert len(res_all["points"]) == 2

    res_page2 = list_points(wf, page=2, page_size=2)
    assert len(res_page2["points"]) == 1

    res_sig = list_points(wf, signal="DI")
    assert res_sig["total"] == 2

    res_stat = list_points(wf, status="pending")
    assert res_stat["total"] == 2
