"""PLC address parsing, conversion and validation."""

from __future__ import annotations

import re
import unicodedata
from typing import Any, Optional, Union

from .model import Address


def normalize_address_text(text: str) -> str:
    """Normalize full-width characters, symbols, and remove whitespace."""
    if not text:
        return ""
    # Unicode NFKC transforms full-width letters, digits, and % into half-width
    s = unicodedata.normalize("NFKC", str(text))
    # Replace Chinese dot or comma with standard period
    s = s.replace("。", ".").replace("，", ".").replace("．", ".")
    # Remove all whitespace characters
    s = re.sub(r"\s+", "", s)
    return s


# Regex components
# Optional % prefix
# Optional peripheral P prefix (Siemens PIW, PQW, etc.)
# Area: I/E (Input), Q/A (Output), M (Memory)
# Width: X/B/W/D or omitted for bit address (e.g. I0.0)
_RE_BIT_ADDRESS = re.compile(
    r"^%?(?:P)?([IQEAM])(?:X)?(\d+)\.([0-7])$",
    re.IGNORECASE,
)

_RE_BYTE_WORD_DWORD = re.compile(
    r"^%?(?:P)?([IQEAM])([BWD])(\d+)$",
    re.IGNORECASE,
)

# S7-200 SMART areas: V memory and the analog channels, which have their own process image.
_RE_SMART_BIT = re.compile(r"^%?(V)(\d+)\.([0-7])$", re.IGNORECASE)
_RE_SMART_WORD = re.compile(r"^%?(?:(V)([BWD])|(AI|AQ)(W))(\d+)$", re.IGNORECASE)
SMART_AREAS = ("V", "AI", "AQ")

# Numeric only with dot e.g. "0.0" when hint_signal is provided
_RE_NUMERIC_BIT = re.compile(
    r"^%?(\d+)\.([0-7])$",
)

# Numeric only integer e.g. "64" when hint_signal is provided
_RE_NUMERIC_INT = re.compile(
    r"^%?(\d+)$",
)


def _normalize_area(raw_area: str) -> str:
    """Convert German mnemonics (E/A) to standard IEC (I/Q)."""
    upper = raw_area.upper()
    if upper == "E":
        return "I"
    if upper == "A":
        return "Q"
    return upper


def parse_address(
    text: Any,
    hint_signal: Optional[str] = None,
    address_style: str = "auto",
    **kwargs: Any,
) -> Optional[Address]:
    """
    Parse a PLC address string into an Address object.

    Args:
        text: Raw address string, e.g. "I0.0", "%IX0.0", "EW64", "QW80", "PIW256".
        hint_signal: Optional signal type hint ("DI", "DO", "AI", "AO").
        address_style: "siemens" | "codesys" | "auto" (default: "auto").
                       Also accepts `style=` keyword.

    Returns:
        Address object or None if unparseable.
    """
    if text is None:
        return None

    raw_str = str(text).strip()
    if not raw_str:
        return None

    norm = normalize_address_text(raw_str)
    if not norm:
        return None

    # Handle style alias
    style = kwargs.get("style", address_style).lower()

    # 1. Check Bit address with Area: I0.0, %I0.0, %IX0.0, Q1.7, E0.0, A0.0, M0.0
    m_bit = _RE_BIT_ADDRESS.match(norm)
    if m_bit:
        raw_area, byte_s, bit_s = m_bit.groups()
        area = _normalize_area(raw_area)
        byte_num = int(byte_s)
        bit_num = int(bit_s)
        return Address(
            area=area,
            width="X",
            byte=byte_num,
            bit=bit_num,
            raw=raw_str,
        )

    # 2. Check Byte/Word/DWord with Area: IB2, IW64, %IW64, QW80, ID100, PIW256, EW64, %ID10
    m_bwd = _RE_BYTE_WORD_DWORD.match(norm)
    if m_bwd:
        raw_area, raw_width, num_s = m_bwd.groups()
        area = _normalize_area(raw_area)
        width = raw_width.upper()
        num = int(num_s)

        # Handle CODESYS word/dword addressing
        # In CODESYS: %IW n -> byte 2n, %ID n -> byte 4n
        # If style == "codesys": multiply
        # If style == "auto": default is Siemens ("否则按西门子") unless style == "codesys"
        if style == "codesys":
            if width == "W":
                byte_offset = num * 2
            elif width == "D":
                byte_offset = num * 4
            else:
                byte_offset = num
        else:
            byte_offset = num

        return Address(
            area=area,
            width=width,
            byte=byte_offset,
            bit=None,
            raw=raw_str,
        )

    m_smart = _RE_SMART_BIT.match(norm)
    if m_smart:
        return Address(area="V", width="X", byte=int(m_smart[2]), bit=int(m_smart[3]), raw=raw_str)
    m_smart = _RE_SMART_WORD.match(norm)
    if m_smart:
        return Address(area=(m_smart[1] or m_smart[3]).upper(), width=(m_smart[2] or m_smart[4]).upper(),
                       byte=int(m_smart[5]), bit=None, raw=raw_str)

    # 3. Handle pure numeric addresses when hint_signal is available
    if hint_signal:
        upper_signal = hint_signal.strip().upper()
        area_from_hint = "I" if upper_signal in ("DI", "AI") else ("Q" if upper_signal in ("DO", "AO") else None)

        if area_from_hint:
            # e.g. "0.0" -> %I0.0 or %Q0.0
            m_num_bit = _RE_NUMERIC_BIT.match(norm)
            if m_num_bit:
                byte_s, bit_s = m_num_bit.groups()
                return Address(
                    area=area_from_hint,
                    width="X",
                    byte=int(byte_s),
                    bit=int(bit_s),
                    raw=raw_str,
                )

            # e.g. "64" -> %IW64 or %QW64 if analog, or %IB64
            m_num_int = _RE_NUMERIC_INT.match(norm)
            if m_num_int:
                num = int(m_num_int.group(1))
                if upper_signal in ("AI", "AO"):
                    width = "W"
                    byte_offset = num * 2 if style == "codesys" else num
                else:
                    width = "B"
                    byte_offset = num
                return Address(
                    area=area_from_hint,
                    width=width,
                    byte=byte_offset,
                    bit=None,
                    raw=raw_str,
                )

    return None


def parse_split_address(
    byte_val: Any,
    bit_val: Any = None,
    area: str = "I",
    width: Optional[str] = None,
    hint_signal: Optional[str] = None,
    address_style: str = "auto",
) -> Optional[Address]:
    """Parse address split across separate byte and bit columns."""
    if byte_val is None or str(byte_val).strip() == "":
        return None

    try:
        norm_byte_s = normalize_address_text(str(byte_val))
        # If byte_val itself contains a full address like "I0.0", defer to parse_address
        if re.search(r"[IQEAMV]", norm_byte_s, re.IGNORECASE) or "." in norm_byte_s:
            return parse_address(byte_val, hint_signal=hint_signal, address_style=address_style)

        byte_num = int(norm_byte_s)
    except (ValueError, TypeError):
        return None

    area_clean = _normalize_area(area)

    # Has bit value
    if bit_val is not None and str(bit_val).strip() != "":
        try:
            norm_bit_s = normalize_address_text(str(bit_val))
            bit_num = int(norm_bit_s)
            if not 0 <= bit_num <= 7:
                return None
            return Address(
                area=area_clean,
                width="X",
                byte=byte_num,
                bit=bit_num,
                raw=f"{area_clean}{byte_num}.{bit_num}",
            )
        except (ValueError, TypeError):
            return None

    # No bit value: determine width (B/W/D)
    w = width.upper() if width else None
    if not w:
        if hint_signal in ("AI", "AO"):
            w = "W"
        else:
            w = "B"

    style = address_style.lower()
    if style == "codesys":
        if w == "W":
            byte_offset = byte_num * 2
        elif w == "D":
            byte_offset = byte_num * 4
        else:
            byte_offset = byte_num
    else:
        byte_offset = byte_num

    return Address(
        area=area_clean,
        width=w,
        byte=byte_offset,
        bit=None,
        raw=f"{area_clean}{w}{byte_num}",
    )


def to_tia(addr: Union[Address, dict[str, Any]]) -> str:
    """Format an Address for Siemens TIA Portal (%I0.0, %IW64). Areas only S7-200 SMART has give an empty text."""
    if isinstance(addr, dict):
        area = addr.get("area", "")
        width = addr.get("width", "")
        byte_num = addr.get("byte", 0)
        bit_num = addr.get("bit")
    else:
        area = addr.area
        width = addr.width
        byte_num = addr.byte
        bit_num = addr.bit

    if area in SMART_AREAS:
        return ""
    if width == "X":
        return f"%{area}{byte_num}.{bit_num}"
    return f"%{area}{width}{byte_num}"


def to_s7_200_smart(addr: Union[Address, dict[str, Any]]) -> str:
    """Format an Address the way STEP 7-Micro/WIN SMART writes it (I0.0, AIW16, VW100)."""
    if isinstance(addr, dict):
        addr = Address.from_dict(addr)
    if addr.width == "X":
        return f"{addr.area}{addr.byte}.{addr.bit}"
    return f"{addr.area}{addr.width}{addr.byte}"


def to_codesys(addr: Union[Address, dict[str, Any]]) -> Optional[str]:
    """
    Format an Address for CODESYS (%IX0.0, %IW32).

    Returns None if byte offset is not properly aligned for Word/DWord.
    """
    if isinstance(addr, dict):
        area = addr.get("area", "")
        width = addr.get("width", "")
        byte_num = int(addr.get("byte", 0))
        bit_num = addr.get("bit")
    else:
        area = addr.area
        width = addr.width
        byte_num = addr.byte
        bit_num = addr.bit

    if area in SMART_AREAS:
        return None
    if width == "X":
        return f"%{area}X{byte_num}.{bit_num}"
    if width == "B":
        return f"%{area}B{byte_num}"
    if width == "W":
        if byte_num % 2 != 0:
            return None
        return f"%{area}W{byte_num // 2}"
    if width == "D":
        if byte_num % 4 != 0:
            return None
        return f"%{area}D{byte_num // 4}"

    return None


def is_codesys_aligned(addr: Union[Address, dict[str, Any]]) -> bool:
    """Check if address meets CODESYS word (2-byte) or dword (4-byte) alignment."""
    if isinstance(addr, dict):
        width = addr.get("width", "")
        byte_num = int(addr.get("byte", 0))
    else:
        width = addr.width
        byte_num = addr.byte

    if width == "W":
        return byte_num % 2 == 0
    if width == "D":
        return byte_num % 4 == 0
    return True


def infer_signal(addr: Optional[Union[Address, dict[str, Any]]]) -> Optional[str]:
    """
    Infer signal type from address:
    I + X -> DI
    Q + X -> DO
    I + W/D -> AI
    Q + W/D -> AO
    """
    if addr is None:
        return None

    if isinstance(addr, dict):
        area = addr.get("area", "")
        width = addr.get("width", "")
    else:
        area = addr.area
        width = addr.width

    if area in ("AI", "AQ"):
        return "AI" if area == "AI" else "AO"
    if area == "I":
        if width == "X":
            return "DI"
        if width in ("W", "D"):
            return "AI"
    elif area == "Q":
        if width == "X":
            return "DO"
        if width in ("W", "D"):
            return "AO"

    return None
