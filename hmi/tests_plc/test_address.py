"""Unit tests for address parsing and conversion."""

import pytest

from plc_kernel.address import (
    Address,
    infer_signal,
    is_codesys_aligned,
    normalize_address_text,
    parse_address,
    parse_split_address,
    to_codesys,
    to_tia,
)


class TestAddressNormalization:
    """Test full-width characters and whitespace normalization."""

    def test_full_width_characters(self):
        assert normalize_address_text("％Ｉ０．０") == "%I0.0"
        assert normalize_address_text("Ｑ１．７") == "Q1.7"
        assert normalize_address_text("％ＩＸ０．０") == "%IX0.0"
        assert normalize_address_text("ＩＷ６４") == "IW64"

    def test_whitespace_removal(self):
        assert normalize_address_text("  I 0 . 0  ") == "I0.0"
        assert normalize_address_text("　％　Ｉ　Ｘ　０　．　０　") == "%IX0.0"
        assert normalize_address_text("PIW 256") == "PIW256"


class TestSiemensAddresses:
    """Test Siemens address parsing."""

    def test_bit_addresses(self):
        a1 = parse_address("I0.0")
        assert a1 == Address(area="I", width="X", byte=0, bit=0, raw="I0.0")

        a2 = parse_address("%I0.0")
        assert a2 == Address(area="I", width="X", byte=0, bit=0, raw="%I0.0")

        a3 = parse_address("Q1.7")
        assert a3 == Address(area="Q", width="X", byte=1, bit=7, raw="Q1.7")

        a4 = parse_address("M0.0")
        assert a4 == Address(area="M", width="X", byte=0, bit=0, raw="M0.0")

        a5 = parse_address("%M10.5")
        assert a5 == Address(area="M", width="X", byte=10, bit=5, raw="%M10.5")

    def test_byte_word_dword(self):
        a_ib = parse_address("IB2")
        assert a_ib == Address(area="I", width="B", byte=2, bit=None, raw="IB2")

        a_iw = parse_address("IW64")
        assert a_iw == Address(area="I", width="W", byte=64, bit=None, raw="IW64")

        a_piw = parse_address("%IW64")
        assert a_piw == Address(area="I", width="W", byte=64, bit=None, raw="%IW64")

        a_qw = parse_address("QW80")
        assert a_qw == Address(area="Q", width="W", byte=80, bit=None, raw="QW80")

        a_id = parse_address("ID100")
        assert a_id == Address(area="I", width="D", byte=100, bit=None, raw="ID100")

    def test_peripheral_prefix(self):
        a_piw = parse_address("PIW256")
        assert a_piw == Address(area="I", width="W", byte=256, bit=None, raw="PIW256")

        a_pqw = parse_address("PQW256")
        assert a_pqw == Address(area="Q", width="W", byte=256, bit=None, raw="PQW256")

        a_pid = parse_address("PID100")
        assert a_pid == Address(area="I", width="D", byte=100, bit=None, raw="PID100")


class TestGermanMnemonics:
    """Test German mnemonic address parsing (E=I, A=Q)."""

    def test_german_bit(self):
        a1 = parse_address("E0.0")
        assert a1 == Address(area="I", width="X", byte=0, bit=0, raw="E0.0")

        a2 = parse_address("A0.0")
        assert a2 == Address(area="Q", width="X", byte=0, bit=0, raw="A0.0")

    def test_german_byte_word(self):
        a_ew = parse_address("EW64")
        assert a_ew == Address(area="I", width="W", byte=64, bit=None, raw="EW64")

        a_aw = parse_address("AW80")
        assert a_aw == Address(area="Q", width="W", byte=80, bit=None, raw="AW80")

        a_eb = parse_address("EB2")
        assert a_eb == Address(area="I", width="B", byte=2, bit=None, raw="EB2")

        a_ad = parse_address("AD100")
        assert a_ad == Address(area="Q", width="D", byte=100, bit=None, raw="AD100")

        a_pew = parse_address("PEW256")
        assert a_pew == Address(area="I", width="W", byte=256, bit=None, raw="PEW256")


class TestCodesysAddresses:
    """Test CODESYS address parsing and word addressing conversion."""

    def test_codesys_bit(self):
        a1 = parse_address("%IX0.0")
        assert a1 == Address(area="I", width="X", byte=0, bit=0, raw="%IX0.0")

        a2 = parse_address("%QX1.7")
        assert a2 == Address(area="Q", width="X", byte=1, bit=7, raw="%QX1.7")

        a3 = parse_address("%MX0.0")
        assert a3 == Address(area="M", width="X", byte=0, bit=0, raw="%MX0.0")

    def test_codesys_word_and_dword_addressing(self):
        # With address_style="codesys", %IW n has byte offset 2n, %ID n has byte offset 4n
        a_iw = parse_address("%IW32", address_style="codesys")
        assert a_iw == Address(area="I", width="W", byte=64, bit=None, raw="%IW32")

        a_qw = parse_address("%QW40", address_style="codesys")
        assert a_qw == Address(area="Q", width="W", byte=80, bit=None, raw="%QW40")

        a_id = parse_address("%ID10", address_style="codesys")
        assert a_id == Address(area="I", width="D", byte=40, bit=None, raw="%ID10")

        a_ib = parse_address("%IB5", address_style="codesys")
        assert a_ib == Address(area="I", width="B", byte=5, bit=None, raw="%IB5")


class TestSplitColumns:
    """Test address split into byte and bit columns."""

    def test_split_columns(self):
        a1 = parse_split_address(0, 0, area="I")
        assert a1 == Address(area="I", width="X", byte=0, bit=0, raw="I0.0")

        a2 = parse_split_address(1, 7, area="Q")
        assert a2 == Address(area="Q", width="X", byte=1, bit=7, raw="Q1.7")

        a3 = parse_split_address(64, None, area="I", hint_signal="AI")
        assert a3 == Address(area="I", width="W", byte=64, bit=None, raw="IW64")


class TestInvalidAndEdgeCases:
    """Test invalid addresses and edge conditions."""

    def test_invalid_bit_number(self):
        # Bits must be 0..7
        assert parse_address("I0.8") is None
        assert parse_address("Q1.9") is None

    def test_invalid_strings(self):
        assert parse_address("not_an_address") is None
        assert parse_address("") is None
        assert parse_address(None) is None
        assert parse_address("XYZ123") is None


class TestAddressFormattingAndConversion:
    """Test to_tia, to_codesys, and signal inference."""

    def test_to_tia(self):
        addr_bit = Address(area="I", width="X", byte=0, bit=0)
        assert to_tia(addr_bit) == "%I0.0"

        addr_word = Address(area="I", width="W", byte=64)
        assert to_tia(addr_word) == "%IW64"

        addr_dword = Address(area="Q", width="D", byte=100)
        assert to_tia(addr_dword) == "%QD100"

        addr_byte = Address(area="I", width="B", byte=2)
        assert to_tia(addr_byte) == "%IB2"

    def test_to_codesys_and_alignment(self):
        addr_bit = Address(area="I", width="X", byte=0, bit=0)
        assert to_codesys(addr_bit) == "%IX0.0"
        assert is_codesys_aligned(addr_bit) is True

        addr_word_aligned = Address(area="I", width="W", byte=64)
        assert to_codesys(addr_word_aligned) == "%IW32"
        assert is_codesys_aligned(addr_word_aligned) is True

        addr_word_unaligned = Address(area="I", width="W", byte=65)
        assert to_codesys(addr_word_unaligned) is None
        assert is_codesys_aligned(addr_word_unaligned) is False

        addr_dword_aligned = Address(area="I", width="D", byte=40)
        assert to_codesys(addr_dword_aligned) == "%ID10"
        assert is_codesys_aligned(addr_dword_aligned) is True

        addr_dword_unaligned = Address(area="I", width="D", byte=42)
        assert to_codesys(addr_dword_unaligned) is None
        assert is_codesys_aligned(addr_dword_unaligned) is False

    def test_infer_signal(self):
        assert infer_signal(Address(area="I", width="X", byte=0, bit=0)) == "DI"
        assert infer_signal(Address(area="Q", width="X", byte=1, bit=7)) == "DO"
        assert infer_signal(Address(area="I", width="W", byte=64)) == "AI"
        assert infer_signal(Address(area="I", width="D", byte=100)) == "AI"
        assert infer_signal(Address(area="Q", width="W", byte=80)) == "AO"
        assert infer_signal(Address(area="Q", width="D", byte=120)) == "AO"
        assert infer_signal(Address(area="M", width="X", byte=0, bit=0)) is None
        assert infer_signal(Address(area="I", width="B", byte=2)) is None
        assert infer_signal(None) is None
