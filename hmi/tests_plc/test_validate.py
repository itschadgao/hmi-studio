"""Tests for validation logic covering all KERNEL-SPEC Section 10 codes."""

from __future__ import annotations

from pathlib import Path

from plc_kernel.model import Address, Point, Workfile
from plc_kernel.rules import parse_rules
from plc_kernel.validate import validate

FIXTURE_RULES = Path(__file__).parent / "fixtures" / "naming.md"


def test_validate_all_section_10_codes():
    """Verify that all 12 issue codes from KERNEL-SPEC Section 10 are detected."""
    rules = parse_rules(FIXTURE_RULES)

    pts = [
        # 1. ADDR_MISSING (error)
        Point(id="P01", source={}, raw={}, description="缺地址", signal="DI", address=None, name="DI_P01", name_status="auto"),
        # 2. ADDR_INVALID (error)
        Point(id="P02", source={}, raw={"地址": "BadAddr999"}, description="坏地址", signal="DI", address=None, name="DI_P02", name_status="auto"),
        # 3. ADDR_DUPLICATE (error)
        Point(id="P03", source={}, raw={}, description="重复1", signal="DI", address=Address("I", "X", 0, 0, "I0.0"), name="DI_P03", name_status="auto"),
        Point(id="P04", source={}, raw={}, description="重复2", signal="DI", address=Address("I", "X", 0, 0, "I0.0"), name="DI_P04", name_status="auto"),
        # 4. ADDR_OVERLAP (error)
        Point(id="P05", source={}, raw={}, description="重叠字", signal="AI", address=Address("I", "W", 0, None, "IW0"), name="AI_P05", name_status="auto"),
        Point(id="P06", source={}, raw={}, description="重叠位", signal="DI", address=Address("I", "X", 1, 3, "I1.3"), name="DI_P06", name_status="auto"),
        # 5. SIGNAL_MISMATCH (error)
        Point(id="P07", source={}, raw={}, description="信号不匹配", signal="DI", address=Address("Q", "X", 2, 0, "Q2.0"), name="DI_P07", name_status="auto"),
        # 6. SIGNAL_UNKNOWN (warning)
        Point(id="P08", source={}, raw={}, description="未知信号", signal=None, address=Address("I", "X", 3, 0, "I3.0"), name="P08", name_status="auto"),
        # 7. NAME_MISSING (warning)
        Point(id="P09", source={}, raw={}, description="缺名称", signal="DI", address=Address("I", "X", 4, 0, "I4.0"), name=None, name_status="pending"),
        # 8. NAME_DUPLICATE (error)
        Point(id="P10", source={}, raw={}, description="名称重复1", signal="DI", address=Address("I", "X", 5, 0, "I5.0"), name="DI_DupName", name_status="auto"),
        Point(id="P11", source={}, raw={}, description="名称重复2", signal="DI", address=Address("I", "X", 5, 1, "I5.1"), name="di_dupname", name_status="auto"),
        # 9. NAME_INVALID (error)
        Point(id="P12", source={}, raw={}, description="非法名称", signal="DI", address=Address("I", "X", 6, 0, "I6.0"), name="DI_Bad__Name_", name_status="auto"),
        # 10. NAME_KEYWORD (error)
        Point(id="P13", source={}, raw={}, description="关键字名称", signal="DI", address=Address("I", "X", 7, 0, "I7.0"), name="BOOL", name_status="auto"),
        # 11. NAME_TOO_LONG (warning)
        Point(id="P14", source={}, raw={}, description="超长名称", signal="DI", address=Address("I", "X", 8, 0, "I8.0"), name="DI_Extremely_Long_Variable_Name_Exceeding_Limit", name_status="auto"),
        # 12. CODESYS_ADDR_ALIGN (warning)
        Point(id="P15", source={}, raw={}, description="对齐警告", signal="AI", address=Address("I", "W", 3, None, "IW3"), name="AI_P15", name_status="auto"),
    ]

    wf = Workfile(points=pts)
    res = validate(wf, rules)

    assert res["valid"] is False
    summary = res["summary"]
    issues_by_code = summary["issues_by_code"]

    expected_codes = {
        "ADDR_MISSING",
        "ADDR_INVALID",
        "ADDR_DUPLICATE",
        "ADDR_OVERLAP",
        "SIGNAL_MISMATCH",
        "SIGNAL_UNKNOWN",
        "NAME_MISSING",
        "NAME_DUPLICATE",
        "NAME_INVALID",
        "NAME_KEYWORD",
        "NAME_TOO_LONG",
        "CODESYS_ADDR_ALIGN",
    }

    for code in expected_codes:
        assert code in issues_by_code, f"Expected issue code '{code}' not reported in validation summary"
        assert issues_by_code[code] > 0, f"Expected issue code '{code}' count > 0"
