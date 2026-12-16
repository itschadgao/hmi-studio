"""Tests for point organization logic."""

from __future__ import annotations

from pathlib import Path

from plc_kernel.model import Address, Point, Workfile
from plc_kernel.organize import organize
from plc_kernel.rules import parse_rules

FIXTURE_RULES = Path(__file__).parent / "fixtures" / "naming.md"


def test_organize_sort_and_id_stability():
    """Test organizing points by signal and address while preserving IDs."""
    rules = parse_rules(FIXTURE_RULES)

    p1 = Point(id="P0001", source={}, raw={}, description="DO 2", signal="DO", address=Address("Q", "X", 0, 1, "Q0.1"))
    p2 = Point(id="P0002", source={}, raw={}, description="DI 1", signal="DI", address=Address("I", "X", 0, 0, "I0.0"))
    p3 = Point(id="P0003", source={}, raw={}, description="DO 1", signal="DO", address=Address("Q", "X", 0, 0, "Q0.0"))
    p4 = Point(id="P0004", source={}, raw={}, description="AI 1", signal="AI", address=Address("I", "W", 64, None, "IW64"))
    p5 = Point(id="P0005", source={}, raw={}, description="DI 无地址", signal="DI", address=None)

    wf = Workfile(points=[p1, p2, p3, p4, p5])
    organize(wf, rules)

    expected_ids = ["P0002", "P0005", "P0003", "P0001", "P0004"]
    actual_ids = [p.id for p in wf.points]

    assert actual_ids == expected_ids
    # Verify IDs themselves were not re-numbered
    assert wf.points[0].id == "P0002"
    assert wf.points[0].description == "DI 1"


def test_organize_filter_blank():
    """Test filtering completely blank points."""
    p_valid = Point(id="P0001", source={}, raw={}, description="有效", signal="DI", address=Address("I", "X", 0, 0, "I0.0"))
    p_blank = Point(id="P0002", source={}, raw={}, description="", signal=None, address=None)

    wf = Workfile(points=[p_valid, p_blank])
    organize(wf)

    assert len(wf.points) == 1
    assert wf.points[0].id == "P0001"
