"""Naming logic for IO points conforming to KERNEL-SPEC Section 8."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional, Union

from ..errors import KernelError
from ..model import HistoryItem, Issue, PendingTerm, Point, PointToken, Workfile
from ..paths import resolve_rules_ref
from ..rules.parser import DictTerm, NamingRules, parse_rules
from .tokenizer import tokenize


def _format_spare_name(point: Point, template: str) -> str:
    """Format spare point name using template (e.g. Spare_{地址})."""
    if point.address:
        # Generate safe identifier representation of address
        addr_str = point.address.raw
        if addr_str:
            clean = addr_str.replace("%", "").replace(".", "_").strip()
        else:
            if point.address.width == "X":
                clean = f"{point.address.area}{point.address.byte}_{point.address.bit}"
            else:
                clean = f"{point.address.area}{point.address.width}{point.address.byte}"
    else:
        clean = point.id

    res = template.replace("{地址}", clean).replace("{address}", clean)
    return res


def _apply_casing(parts: list[str], style: str) -> list[str]:
    """Apply casing style to token parts."""
    style_lower = style.lower()
    if style_lower == "pascalcase":
        res = []
        for p in parts:
            if not p:
                continue
            # If word already has uppercase letters beyond index 0 (e.g. EStop, OpnLs), preserve it
            if any(c.isupper() for c in p[1:]):
                res.append(p[:1].upper() + p[1:])
            else:
                res.append(p[:1].upper() + p[1:].lower())
        return res

    elif style_lower == "camelcase":
        res = []
        for idx, p in enumerate(parts):
            if not p:
                continue
            if idx == 0:
                res.append(p[:1].lower() + p[1:])
            else:
                if any(c.isupper() for c in p[1:]):
                    res.append(p[:1].upper() + p[1:])
                else:
                    res.append(p[:1].upper() + p[1:].lower())
        return res

    elif style_lower in ("upper_snake", "upper"):
        return [p.upper() for p in parts if p]

    elif style_lower in ("lower_snake", "lower"):
        return [p.lower() for p in parts if p]

    return parts


def _build_point_name(
    tokens: list[PointToken],
    signal: Optional[str],
    rules: NamingRules,
    dictionary: dict[str, DictTerm],
) -> str:
    """Combine tokens into standard identifier name."""
    fmt = rules.naming_format
    number_pos = fmt.get("number_position", "设备后")
    case_style = fmt.get("case_style", "PascalCase")
    sep = fmt.get("separator", "_")

    # 1. Handle number positioning (设备后)
    processed_tokens: list[dict[str, Any]] = [
        {"kind": t.kind, "en": t.en, "text": t.text, "category": dictionary.get(t.text, DictTerm("", "", "")).category}
        for t in tokens
    ]

    if number_pos == "设备后":
        idx = 0
        while idx < len(processed_tokens):
            item = processed_tokens[idx]
            if item["kind"] == "number":
                # Look for device term to attach to
                attached = False
                # First check subsequent tokens for device category
                for j in range(idx + 1, len(processed_tokens)):
                    target = processed_tokens[j]
                    if target["kind"] in ("term", "latin"):
                        if target["category"] == "设备" or not attached:
                            target["en"] = f"{target['en']}{item['en']}"
                            attached = True
                            break

                # If no subsequent term, look backward
                if not attached and idx > 0:
                    for j in range(idx - 1, -1, -1):
                        target = processed_tokens[j]
                        if target["kind"] in ("term", "latin"):
                            target["en"] = f"{target['en']}{item['en']}"
                            attached = True
                            break

                if attached:
                    # Remove the standalone number token
                    processed_tokens.pop(idx)
                    continue
            idx += 1

    # 2. Extract string components
    parts = [t["en"] for t in processed_tokens if t["en"]]

    # 3. Apply casing
    cased_parts = _apply_casing(parts, case_style)
    core_name = sep.join(cased_parts)

    # 4. Attach prefix and suffix
    prefix = ""
    suffix = ""
    if signal:
        sig_rule = rules.signals.get(signal.upper())
        if sig_rule:
            prefix = sig_rule.prefix
            suffix = sig_rule.suffix
        else:
            prefix = f"{signal.upper()}_"

    if prefix:
        if prefix.endswith(sep) or not core_name:
            full_name = f"{prefix}{core_name}{suffix}"
        else:
            full_name = f"{prefix}{sep}{core_name}{suffix}"
    else:
        full_name = f"{core_name}{suffix}"

    return full_name


def name_points(
    workfile: Workfile,
    rules: Optional[Union[NamingRules, dict[str, Any], str, Path]] = None,
) -> Workfile:
    """
    Tokenize descriptions and generate standardized variable names for all points in workfile.
    Conforms to KERNEL-SPEC Section 8.
    """
    # Resolve rules
    if rules is None:
        rules_path = resolve_rules_ref(workfile.rules_path)
        rules_obj = parse_rules(rules_path)
    elif isinstance(rules, (str, Path)):
        rules_obj = parse_rules(rules)
    elif isinstance(rules, dict):
        # Already parsed dict
        rules_obj = NamingRules(
            naming_format=rules.get("naming_format", {}),
            signals=rules.get("signals", {}),
            dictionary={k: DictTerm(**v) if isinstance(v, dict) else v for k, v in rules.get("dictionary", {}).items()},
            raw_terms=rules.get("raw_terms", []),
            organize_rules=rules.get("organize_rules", {}),
            export_settings=rules.get("export_settings", {}),
            ai_notes=rules.get("ai_notes", ""),
            warnings=rules.get("warnings", []),
        )
    else:
        rules_obj = rules

    spare_template = rules_obj.naming_format.get("备用点命名") or rules_obj.naming_format.get("spare_format", "Spare_{地址}")
    max_length = rules_obj.naming_format.get("最大长度") or rules_obj.naming_format.get("max_length", 32)
    try:
        max_length = int(max_length)
    except (ValueError, TypeError):
        max_length = 32

    # Map of unknown terms: term -> list of example descriptions
    unknown_map: dict[str, list[str]] = {}
    unknown_counts: dict[str, int] = {}

    auto_count = 0
    pending_count = 0

    for point in workfile.points:
        # Confirmed and manual points are never overwritten
        if point.name_status in ("confirmed", "manual"):
            continue

        # Spare points
        if point.spare:
            point.name = _format_spare_name(point, spare_template)
            point.name_status = "auto"
            point.tokens = []
            auto_count += 1
            continue

        desc = point.description.strip()
        if not desc:
            point.name = None
            point.name_status = "pending"
            point.tokens = []
            pending_count += 1
            continue

        # Tokenize
        tokens = tokenize(desc, rules_obj.dictionary)
        point.tokens = tokens

        unknowns = [t for t in tokens if t.kind == "unknown"]
        if unknowns:
            point.name = None
            point.name_status = "pending"
            pending_count += 1
            for unk in unknowns:
                w = unk.text
                unknown_counts[w] = unknown_counts.get(w, 0) + 1
                if w not in unknown_map:
                    unknown_map[w] = []
                if desc not in unknown_map[w] and len(unknown_map[w]) < 3:
                    unknown_map[w].append(desc)
            continue

        # All tokens known: build name
        generated_name = _build_point_name(
            tokens=tokens,
            signal=point.signal,
            rules=rules_obj,
            dictionary=rules_obj.dictionary,
        )

        point.name = generated_name
        point.name_status = "auto"
        auto_count += 1

        # Check maximum length warning
        if len(generated_name) > max_length:
            warn_msg = f"名称长度 {len(generated_name)} 超过最大长度限制 {max_length}"
            if not any(i.code == "NAME_TOO_LONG" for i in point.issues):
                point.issues.append(Issue(code="NAME_TOO_LONG", level="warning", message=warn_msg))

    # Compile pending_terms sorted by count descending
    pending_list: list[PendingTerm] = []
    for term, count in sorted(unknown_counts.items(), key=lambda kv: (-kv[1], kv[0])):
        pending_list.append(
            PendingTerm(
                term=term,
                count=count,
                examples=unknown_map.get(term, []),
            )
        )
    workfile.pending_terms = pending_list

    workfile.history.append(
        HistoryItem(
            time=datetime.now(timezone.utc).isoformat(),
            action="name",
            summary=f"完成命名处理，自动命名 {auto_count} 个点位，待确认 {pending_count} 个点位，未知词 {len(pending_list)} 个",
        )
    )

    return workfile


def set_names(
    workfile: Workfile,
    names: list[dict[str, Any]],
) -> Workfile:
    """
    Update point names directly (e.g. from AI translation or user manual edits).
    """
    id_map = {p.id: p for p in workfile.points}
    updated = 0

    for item in names:
        pt_id = item.get("id")
        if not pt_id or pt_id not in id_map:
            continue
        pt = id_map[pt_id]
        if "name" in item:
            pt.name = item["name"]
        pt.name_status = item.get("status", "ai")
        updated += 1

    workfile.history.append(
        HistoryItem(
            time=datetime.now(timezone.utc).isoformat(),
            action="set_names",
            summary=f"更新了 {updated} 个点位的名称与状态",
        )
    )

    return workfile


def get_pending_terms(workfile: Workfile) -> list[dict[str, Any]]:
    """Return current pending unknown terms requiring translation."""
    return [t.to_dict() for t in workfile.pending_terms]


def list_points(
    workfile: Workfile,
    signal: Optional[str] = None,
    status: Optional[str] = None,
    has_issues: Optional[bool] = None,
    page: int = 1,
    page_size: int = 50,
) -> dict[str, Any]:
    """
    Filter and paginate points in workfile.
    """
    filtered = workfile.points

    if signal:
        sig_upper = signal.upper()
        filtered = [p for p in filtered if p.signal and p.signal.upper() == sig_upper]

    if status:
        stat_lower = status.lower()
        filtered = [p for p in filtered if p.name_status.lower() == stat_lower]

    if has_issues is not None:
        if has_issues:
            filtered = [p for p in filtered if len(p.issues) > 0]
        else:
            filtered = [p for p in filtered if len(p.issues) == 0]

    total = len(filtered)
    p_num = max(1, page)
    p_size = max(1, page_size)
    start_idx = (p_num - 1) * p_size
    end_idx = start_idx + p_size
    page_items = filtered[start_idx:end_idx]

    return {
        "total": total,
        "page": p_num,
        "page_size": p_size,
        "points": [p.to_dict() for p in page_items],
    }
