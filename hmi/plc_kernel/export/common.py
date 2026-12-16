"""Common utilities and pre-export validation for export modules."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Optional, Union

from ..errors import KernelError
from ..model import Workfile
from ..paths import resolve_rules_ref
from ..rules.parser import NamingRules, parse_rules
from ..validate import validate


def resolve_rules(
    workfile: Workfile,
    rules: Optional[Union[NamingRules, dict[str, Any], str, Path]] = None,
) -> NamingRules:
    """Resolve and parse NamingRules from various input types."""
    if rules is None:
        rules_path = resolve_rules_ref(workfile.rules_path)
        return parse_rules(rules_path)
    if isinstance(rules, NamingRules):
        return rules
    if isinstance(rules, (str, Path)):
        return parse_rules(rules)
    if isinstance(rules, dict):
        return NamingRules(
            naming_format=rules.get("naming_format", {}),
            signals=rules.get("signals", {}),
            export_settings=rules.get("export_settings", {}),
            organize_rules=rules.get("organize_rules", {}),
        )
    return parse_rules(resolve_rules_ref("rules/naming.md"))


def validate_before_export(
    workfile: Workfile,
    rules_obj: NamingRules,
    force: bool = False,
) -> dict[str, Any]:
    """
    Run validation before export.
    If error_count > 0 and force is False, raises KernelError('VALIDATION_ERROR').
    Returns validation result dict.
    """
    val_res = validate(workfile, rules=rules_obj)
    err_count = val_res.get("summary", {}).get("error_count", 0)
    if err_count > 0 and not force:
        raise KernelError(
            code="VALIDATION_ERROR",
            message=f"Validation failed with {err_count} errors. Export refused. Pass force=True to force export.",
            detail=val_res,
        )
    return val_res


def check_file_overwrite(target_path: Path, overwrite: bool = False) -> None:
    """Ensure target path does not exist or overwrite is enabled."""
    if target_path.exists() and not overwrite:
        raise KernelError(
            code="FILE_EXISTS",
            message=f"Output file already exists: {target_path}. Pass overwrite=True to overwrite.",
        )
    target_path.parent.mkdir(parents=True, exist_ok=True)
