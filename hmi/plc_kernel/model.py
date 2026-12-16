"""Data models for PLC Kernel workfiles and points."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Optional


@dataclass
class Address:
    """Parsed PLC memory address representation."""

    area: str  # "I", "Q", "M"
    width: str  # "X", "B", "W", "D"
    byte: int  # Byte offset (integer >= 0)
    bit: Optional[int] = None  # Bit offset 0..7 (only when width == 'X')
    raw: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "area": self.area,
            "width": self.width,
            "byte": self.byte,
            "bit": self.bit,
            "raw": self.raw,
        }

    @classmethod
    def from_dict(cls, data: Optional[dict[str, Any]]) -> Optional[Address]:
        if not data:
            return None
        return cls(
            area=data.get("area", ""),
            width=data.get("width", ""),
            byte=int(data.get("byte", 0)),
            bit=int(data["bit"]) if data.get("bit") is not None else None,
            raw=data.get("raw", ""),
        )


@dataclass
class PointToken:
    """Token extracted from point description during naming."""

    text: str
    kind: str  # "term" | "number" | "latin" | "unknown"
    en: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> PointToken:
        return cls(
            text=data.get("text", ""),
            kind=data.get("kind", "unknown"),
            en=data.get("en", ""),
        )


@dataclass
class Issue:
    """Validation issue on a point or workfile."""

    code: str
    level: str  # "error" | "warning"
    message: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Issue:
        return cls(
            code=data.get("code", ""),
            level=data.get("level", "warning"),
            message=data.get("message", ""),
        )


@dataclass
class PendingTerm:
    """Term not found in dictionary requiring AI or user review."""

    term: str
    count: int
    examples: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> PendingTerm:
        return cls(
            term=data.get("term", ""),
            count=int(data.get("count", 0)),
            examples=list(data.get("examples", [])),
        )


@dataclass
class HistoryItem:
    """Audit log item of operations performed on the workfile."""

    time: str
    action: str  # "load" | "organize" | "name" | "set_names" | "add_terms" | "validate" | "export"
    summary: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> HistoryItem:
        return cls(
            time=data.get("time", ""),
            action=data.get("action", ""),
            summary=data.get("summary", ""),
        )


@dataclass
class SourceInfo:
    """Source file information."""

    path: str = ""
    sheet_names: list[str] = field(default_factory=list)
    profile: Optional[str] = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "path": self.path,
            "sheet_names": list(self.sheet_names),
            "profile": self.profile,
        }

    @classmethod
    def from_dict(cls, data: Optional[dict[str, Any]]) -> SourceInfo:
        if not data:
            return cls()
        return cls(
            path=data.get("path", ""),
            sheet_names=list(data.get("sheet_names", [])),
            profile=data.get("profile"),
        )


@dataclass
class Point:
    """Individual IO point."""

    id: str  # Stable ID P0001, P0002...
    source: dict[str, Any]  # {"sheet": str, "row": int}
    raw: dict[str, Any]  # Original column values { "Header": val }
    description: str = ""  # Trimmed Chinese description
    signal: Optional[str] = None  # "DI" | "DO" | "AI" | "AO" | None
    address: Optional[Address] = None
    data_type: Optional[str] = None
    spare: bool = False
    tokens: list[PointToken] = field(default_factory=list)
    name: Optional[str] = None
    name_status: str = "pending"  # "auto" | "pending" | "ai" | "confirmed" | "manual"
    issues: list[Issue] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "source": dict(self.source),
            "raw": dict(self.raw),
            "description": self.description,
            "signal": self.signal,
            "address": self.address.to_dict() if self.address else None,
            "data_type": self.data_type,
            "spare": self.spare,
            "tokens": [t.to_dict() for t in self.tokens],
            "name": self.name,
            "name_status": self.name_status,
            "issues": [i.to_dict() for i in self.issues],
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Point:
        return cls(
            id=data.get("id", ""),
            source=dict(data.get("source", {})),
            raw=dict(data.get("raw", {})),
            description=data.get("description", ""),
            signal=data.get("signal"),
            address=Address.from_dict(data.get("address")),
            data_type=data.get("data_type"),
            spare=bool(data.get("spare", False)),
            tokens=[PointToken.from_dict(t) for t in data.get("tokens", [])],
            name=data.get("name"),
            name_status=data.get("name_status", "pending"),
            issues=[Issue.from_dict(i) for i in data.get("issues", [])],
        )


@dataclass
class Workfile:
    """Root data structure stored in *.points.json."""

    schema_version: int = 1
    source: SourceInfo = field(default_factory=SourceInfo)
    mapping: dict[str, Any] = field(default_factory=dict)
    rules_path: str = "rules/naming.md"
    points: list[Point] = field(default_factory=list)
    pending_terms: list[PendingTerm] = field(default_factory=list)
    history: list[HistoryItem] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "schema_version": self.schema_version,
            "source": self.source.to_dict(),
            "mapping": dict(self.mapping),
            "rules_path": self.rules_path,
            "points": [p.to_dict() for p in self.points],
            "pending_terms": [t.to_dict() for t in self.pending_terms],
            "history": [h.to_dict() for h in self.history],
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> Workfile:
        return cls(
            schema_version=int(data.get("schema_version", 1)),
            source=SourceInfo.from_dict(data.get("source")),
            mapping=dict(data.get("mapping", {})),
            rules_path=str(data.get("rules_path", "rules/naming.md")),
            points=[Point.from_dict(p) for p in data.get("points", [])],
            pending_terms=[PendingTerm.from_dict(t) for t in data.get("pending_terms", [])],
            history=[HistoryItem.from_dict(h) for h in data.get("history", [])],
        )
