"""Command line interface (plck) for PLC Kernel."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Optional

from . import __version__
from .address import infer_signal, parse_address, to_codesys, to_tia
from .errors import KernelError
from .excel import (
    inspect_workbook,
    list_profiles,
    load_points,
    load_profile,
    save_profile,
    suggest_mapping,
)
from .export import export_codesys, export_organized, export_tia
from .naming import get_pending_terms, list_points, name_points, set_names
from .organize import organize
from .paths import get_project_root, profiles_dir, resolve_project_path, rules_dir
from .rules import add_terms, parse_rules
from .validate import validate
from .workfile import load as load_workfile, save as save_workfile


def find_project_root() -> Path:
    """Locate the project root directory (kernel/..)."""
    return get_project_root()


def get_kernel_info(root: Optional[Path] = None) -> dict[str, Any]:
    """Retrieve kernel version, rules status, and available profile templates."""
    project_root = root or find_project_root()
    if root is None:
        # Follow PLC_STUDIO_DATA when set (installed build); in development
        # these are identical to the project-root locations.
        rules_file = rules_dir() / "naming.md"
        profiles_path = profiles_dir()
    else:
        rules_file = project_root / "rules" / "naming.md"
        profiles_path = project_root / "profiles"

    profiles = []
    if profiles_path.is_dir():
        profiles = sorted([p.stem for p in profiles_path.glob("*.json") if p.is_file()])

    try:
        rules_display = str(rules_file.relative_to(project_root)).replace("\\", "/")
    except ValueError:
        rules_display = str(rules_file)
    if not rules_file.is_file():
        rules_display = "rules/naming.md"

    return {
        "name": "plc-kernel",
        "version": __version__,
        "rules_path": rules_display,
        "rules_exists": rules_file.is_file(),
        "profiles": profiles,
        "project_root": str(project_root),
    }


def handle_info(args: argparse.Namespace) -> int:
    """Handle `plck info`."""
    info = get_kernel_info()
    sys.stdout.write(json.dumps(info, ensure_ascii=False, indent=2) + "\n")
    return 0


def handle_address(args: argparse.Namespace) -> int:
    """Handle `plck address <text>`."""
    addr = parse_address(
        args.text,
        hint_signal=args.signal,
        address_style=args.style,
    )
    if not addr:
        err = {
            "error": True,
            "code": "INVALID_ADDRESS",
            "message": f"Unable to parse address from: {args.text!r}",
        }
        sys.stderr.write(json.dumps(err, ensure_ascii=False, indent=2) + "\n")
        return 1

    res = {
        "parsed": True,
        "address": addr.to_dict(),
        "tia": to_tia(addr),
        "codesys": to_codesys(addr),
        "signal": infer_signal(addr),
    }
    sys.stdout.write(json.dumps(res, ensure_ascii=False, indent=2) + "\n")
    return 0


def handle_inspect(args: argparse.Namespace) -> int:
    """Handle `plck inspect <path>`."""
    target_path = resolve_project_path(args.path)
    res = inspect_workbook(target_path)
    sys.stdout.write(json.dumps(res, ensure_ascii=False, indent=2) + "\n")
    return 0


def handle_suggest_mapping(args: argparse.Namespace) -> int:
    """Handle `plck suggest-mapping <path>`."""
    if getattr(args, "inspect", None):
        content = resolve_project_path(args.inspect).read_text(encoding="utf-8")
        inspection = json.loads(content)
        res = suggest_mapping(inspection)
    else:
        target_path = resolve_project_path(args.path)
        res = suggest_mapping(target_path)
    sys.stdout.write(json.dumps(res, ensure_ascii=False, indent=2) + "\n")
    return 0


def handle_load(args: argparse.Namespace) -> int:
    """Handle `plck load <path>`."""
    mapping = None
    if getattr(args, "mapping", None):
        m_path = resolve_project_path(args.mapping)
        if not m_path.is_file():
            raise KernelError("FILE_NOT_FOUND", f"Mapping file not found: {m_path}")
        mapping = json.loads(m_path.read_text(encoding="utf-8"))

    target_path = resolve_project_path(args.path)
    out_path = resolve_project_path(args.out)
    rules_path = resolve_project_path(args.rules)

    wf = load_points(
        path=target_path,
        mapping=mapping,
        out_workfile=out_path,
        rules_path=str(rules_path),
        profile=args.profile,
        overwrite=args.overwrite,
    )

    if out_path:
        summary = {
            "success": True,
            "out_workfile": str(out_path),
            "points_count": len(wf.points),
            "schema_version": wf.schema_version,
        }
        sys.stdout.write(json.dumps(summary, ensure_ascii=False, indent=2) + "\n")
    else:
        sys.stdout.write(json.dumps(wf.to_dict(), ensure_ascii=False, indent=2) + "\n")
    return 0


def handle_profile_save(args: argparse.Namespace) -> int:
    """Handle `plck profile save <name> <file>`."""
    f_path = resolve_project_path(args.file)
    if not f_path.is_file():
        raise KernelError("FILE_NOT_FOUND", f"Mapping file not found: {f_path}")
    mapping = json.loads(f_path.read_text(encoding="utf-8"))
    saved_path = save_profile(args.name, mapping)
    sys.stdout.write(json.dumps({"success": True, "profile": args.name, "path": str(saved_path)}, ensure_ascii=False, indent=2) + "\n")
    return 0


def handle_profile_get(args: argparse.Namespace) -> int:
    """Handle `plck profile get <name>`."""
    data = load_profile(args.name)
    sys.stdout.write(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    return 0


def handle_profile_list(args: argparse.Namespace) -> int:
    """Handle `plck profile list`."""
    profiles = list_profiles()
    sys.stdout.write(json.dumps(profiles, ensure_ascii=False, indent=2) + "\n")
    return 0


def handle_get_rules(args: argparse.Namespace) -> int:
    """Handle `plck get-rules [path]`."""
    rules_path = resolve_project_path(args.path or "rules/naming.md")
    rules = parse_rules(rules_path)
    sys.stdout.write(json.dumps(rules.to_dict(), ensure_ascii=False, indent=2) + "\n")
    return 0


def handle_add_terms(args: argparse.Namespace) -> int:
    """Handle `plck add-terms <path> <terms_json_or_file>`."""
    terms_src = args.terms
    p = resolve_project_path(terms_src)
    if p and p.is_file():
        terms_data = json.loads(p.read_text(encoding="utf-8"))
    else:
        terms_data = json.loads(terms_src)

    if isinstance(terms_data, dict):
        terms_data = [terms_data]

    rules_path = resolve_project_path(args.path)
    res = add_terms(rules_path, terms_data)
    sys.stdout.write(json.dumps(res, ensure_ascii=False, indent=2) + "\n")
    return 0


def handle_organize(args: argparse.Namespace) -> int:
    """Handle `plck organize <workfile>`."""
    wf_path = resolve_project_path(args.workfile)
    wf = load_workfile(wf_path)
    rules_p = resolve_project_path(args.rules) if args.rules else None
    wf = organize(wf, rules=rules_p)
    out_p = resolve_project_path(args.out or args.workfile)
    save_workfile(wf, out_p, overwrite=True)
    summary = {
        "success": True,
        "action": "organize",
        "workfile": str(out_p),
        "points_count": len(wf.points),
    }
    sys.stdout.write(json.dumps(summary, ensure_ascii=False, indent=2) + "\n")
    return 0


def handle_name(args: argparse.Namespace) -> int:
    """Handle `plck name <workfile>`."""
    wf_path = resolve_project_path(args.workfile)
    wf = load_workfile(wf_path)
    rules_p = resolve_project_path(args.rules) if args.rules else None
    wf = name_points(wf, rules=rules_p)
    out_p = resolve_project_path(args.out or args.workfile)
    save_workfile(wf, out_p, overwrite=True)
    auto_cnt = sum(1 for p in wf.points if p.name_status == "auto")
    pending_cnt = sum(1 for p in wf.points if p.name_status == "pending")
    summary = {
        "success": True,
        "action": "name",
        "workfile": str(out_p),
        "points_count": len(wf.points),
        "auto_named_count": auto_cnt,
        "pending_count": pending_cnt,
        "pending_terms_count": len(wf.pending_terms),
    }
    sys.stdout.write(json.dumps(summary, ensure_ascii=False, indent=2) + "\n")
    return 0


def handle_validate(args: argparse.Namespace) -> int:
    """Handle `plck validate <workfile>`."""
    wf_path = resolve_project_path(args.workfile)
    wf = load_workfile(wf_path)
    rules_p = resolve_project_path(args.rules) if args.rules else None
    res = validate(wf, rules=rules_p)
    out_p = resolve_project_path(args.out or args.workfile)
    save_workfile(wf, out_p, overwrite=True)
    sys.stdout.write(json.dumps(res, ensure_ascii=False, indent=2) + "\n")
    return 0


def handle_pending_terms(args: argparse.Namespace) -> int:
    """Handle `plck pending-terms <workfile>`."""
    wf_path = resolve_project_path(args.workfile)
    wf = load_workfile(wf_path)
    terms = get_pending_terms(wf)
    sys.stdout.write(json.dumps(terms, ensure_ascii=False, indent=2) + "\n")
    return 0


def handle_set_names(args: argparse.Namespace) -> int:
    """Handle `plck set-names <workfile> <names_json_or_file>`."""
    names_src = args.names
    p = resolve_project_path(names_src)
    if p and p.is_file():
        names_data = json.loads(p.read_text(encoding="utf-8"))
    else:
        names_data = json.loads(names_src)

    if isinstance(names_data, dict):
        names_data = [names_data]

    wf_path = resolve_project_path(args.workfile)
    wf = load_workfile(wf_path)
    wf = set_names(wf, names_data)
    out_p = resolve_project_path(args.out or args.workfile)
    save_workfile(wf, out_p, overwrite=True)
    summary = {
        "success": True,
        "action": "set_names",
        "workfile": str(out_p),
        "updated_count": len(names_data),
    }
    sys.stdout.write(json.dumps(summary, ensure_ascii=False, indent=2) + "\n")
    return 0


def handle_list_points(args: argparse.Namespace) -> int:
    """Handle `plck list-points <workfile>`."""
    wf_path = resolve_project_path(args.workfile)
    wf = load_workfile(wf_path)
    has_issues = None
    if args.has_issues:
        has_issues = True
    elif args.no_issues:
        has_issues = False

    res = list_points(
        workfile=wf,
        signal=args.signal,
        status=args.status,
        has_issues=has_issues,
        page=args.page,
        page_size=args.page_size,
    )
    sys.stdout.write(json.dumps(res, ensure_ascii=False, indent=2) + "\n")
    return 0


def handle_export_tia(args: argparse.Namespace) -> int:
    """Handle `plck export_tia <workfile> <out>`."""
    wf_path = resolve_project_path(args.workfile)
    out_path = resolve_project_path(args.out)
    rules_p = resolve_project_path(args.rules) if args.rules else None
    wf = load_workfile(wf_path)
    res = export_tia(
        workfile=wf,
        out_path=out_path,
        rules=rules_p,
        force=args.force,
        overwrite=args.overwrite,
    )
    save_workfile(wf, wf_path, overwrite=True)
    sys.stdout.write(json.dumps(res, ensure_ascii=False, indent=2) + "\n")
    return 0


def handle_export_codesys(args: argparse.Namespace) -> int:
    """Handle `plck export_codesys <workfile> <out>`."""
    wf_path = resolve_project_path(args.workfile)
    out_dir = resolve_project_path(args.out)
    rules_p = resolve_project_path(args.rules) if args.rules else None
    wf = load_workfile(wf_path)
    res = export_codesys(
        workfile=wf,
        out_dir_or_file=out_dir,
        rules=rules_p,
        force=args.force,
        overwrite=args.overwrite,
    )
    save_workfile(wf, wf_path, overwrite=True)
    sys.stdout.write(json.dumps(res, ensure_ascii=False, indent=2) + "\n")
    return 0


def handle_export_organized(args: argparse.Namespace) -> int:
    """Handle `plck export_organized <workfile> <out>`."""
    wf_path = resolve_project_path(args.workfile)
    out_path = resolve_project_path(args.out)
    rules_p = resolve_project_path(args.rules) if args.rules else None
    wf = load_workfile(wf_path)
    res = export_organized(
        workfile=wf,
        out_path=out_path,
        rules=rules_p,
        force=args.force,
        overwrite=args.overwrite,
    )
    save_workfile(wf, wf_path, overwrite=True)
    sys.stdout.write(json.dumps(res, ensure_ascii=False, indent=2) + "\n")
    return 0


def handle_rpc(args: argparse.Namespace) -> int:
    """Handle `plck rpc` single JSON-RPC execution."""
    import warnings
    from .api import execute_rpc

    warnings.filterwarnings("ignore")

    try:
        if hasattr(sys.stdin, "buffer"):
            raw_bytes = sys.stdin.buffer.read()
            raw_input = raw_bytes.decode("utf-8", errors="replace")
        else:
            raw_input = sys.stdin.read()
    except Exception as exc:
        err_res = {
            "ok": False,
            "error": {
                "code": "IO_ERROR",
                "message": f"Failed reading stdin: {exc}",
                "detail": None,
            },
        }
        out_line = json.dumps(err_res, ensure_ascii=False) + "\n"
        if hasattr(sys.stdout, "buffer"):
            sys.stdout.buffer.write(out_line.encode("utf-8"))
            sys.stdout.buffer.flush()
        else:
            sys.stdout.write(out_line)
            sys.stdout.flush()
        return 0

    response = execute_rpc(raw_input)
    out_line = json.dumps(response, ensure_ascii=False) + "\n"
    if hasattr(sys.stdout, "buffer"):
        sys.stdout.buffer.write(out_line.encode("utf-8"))
        sys.stdout.buffer.flush()
    else:
        sys.stdout.write(out_line)
        sys.stdout.flush()
    return 0


def create_parser() -> argparse.ArgumentParser:
    """Build argument parser for plck."""
    parser = argparse.ArgumentParser(
        prog="plck",
        description="PLC Studio Kernel Command Line Tool",
    )
    subparsers = parser.add_subparsers(dest="command", help="Subcommand to execute")

    # plck info
    sub_info = subparsers.add_parser("info", help="Output kernel version and info as JSON")
    sub_info.set_defaults(func=handle_info)

    # plck address
    sub_addr = subparsers.add_parser("address", help="Parse and inspect a PLC address")
    sub_addr.add_argument("text", help="PLC address string (e.g. '%%IX0.0', 'IW64', 'E0.0')")
    sub_addr.add_argument("--signal", default=None, help="Hint signal type (DI/DO/AI/AO)")
    sub_addr.add_argument(
        "--style",
        default="auto",
        choices=["auto", "siemens", "codesys"],
        help="Addressing style (auto, siemens, codesys)",
    )
    sub_addr.set_defaults(func=handle_address)

    # plck inspect <path>
    sub_inspect = subparsers.add_parser("inspect", help="Inspect point table workbook structure")
    sub_inspect.add_argument("path", help="Path to point table file (.xlsx, .xlsm, .xls, .csv)")
    sub_inspect.set_defaults(func=handle_inspect)

    # plck suggest-mapping <path>
    sub_mapping = subparsers.add_parser("suggest-mapping", help="Suggest point table mapping from file or inspection")
    sub_mapping.add_argument("path", nargs="?", default="", help="Path to point table file")
    sub_mapping.add_argument("--inspect", default=None, help="Path to existing inspection JSON file")
    sub_mapping.set_defaults(func=handle_suggest_mapping)

    # plck load <path>
    sub_load = subparsers.add_parser("load", help="Load points from point table into workfile")
    sub_load.add_argument("path", help="Path to point table file (.xlsx, .xlsm, .xls, .csv)")
    sub_load.add_argument("--mapping", default=None, help="Path to mapping JSON file")
    sub_load.add_argument("--out", default=None, help="Output *.points.json workfile path")
    sub_load.add_argument("--profile", default=None, help="Profile template name")
    sub_load.add_argument("--rules", default="rules/naming.md", help="Path to naming rules markdown")
    sub_load.add_argument("--overwrite", action="store_true", help="Overwrite existing output workfile")
    sub_load.set_defaults(func=handle_load)

    # plck profile <save|get|list>
    sub_prof = subparsers.add_parser("profile", help="Manage profile templates")
    prof_sub = sub_prof.add_subparsers(dest="profile_action", help="Profile action")

    prof_save = prof_sub.add_parser("save", help="Save mapping profile")
    prof_save.add_argument("name", help="Profile name")
    prof_save.add_argument("file", help="Path to mapping JSON file")
    prof_save.set_defaults(func=handle_profile_save)

    prof_get = prof_sub.add_parser("get", help="Get profile mapping")
    prof_get.add_argument("name", help="Profile name")
    prof_get.set_defaults(func=handle_profile_get)

    prof_list = prof_sub.add_parser("list", help="List available profiles")
    prof_list.set_defaults(func=handle_profile_list)

    # plck get-rules [path]
    sub_rules = subparsers.add_parser("get-rules", help="Parse and output naming rules as JSON")
    sub_rules.add_argument("path", nargs="?", default="rules/naming.md", help="Path to naming rules markdown")
    sub_rules.set_defaults(func=handle_get_rules)

    # plck add-terms <path> <terms>
    sub_add_terms = subparsers.add_parser("add-terms", help="Append new abbreviation terms to rules markdown")
    sub_add_terms.add_argument("path", help="Path to rules markdown file")
    sub_add_terms.add_argument("terms", help="JSON string or file containing list of terms to append")
    sub_add_terms.set_defaults(func=handle_add_terms)

    # plck organize <workfile>
    sub_org = subparsers.add_parser("organize", help="Organize and sort points in workfile")
    sub_org.add_argument("workfile", help="Path to *.points.json workfile")
    sub_org.add_argument("--out", default=None, help="Output workfile path (defaults to in-place)")
    sub_org.add_argument("--rules", default=None, help="Path to rules markdown file")
    sub_org.set_defaults(func=handle_organize)

    # plck name <workfile>
    sub_name = subparsers.add_parser("name", help="Tokenize and name points in workfile")
    sub_name.add_argument("workfile", help="Path to *.points.json workfile")
    sub_name.add_argument("--out", default=None, help="Output workfile path (defaults to in-place)")
    sub_name.add_argument("--rules", default=None, help="Path to rules markdown file")
    sub_name.set_defaults(func=handle_name)

    # plck validate <workfile>
    sub_val = subparsers.add_parser("validate", help="Validate points and check for duplicate/overlapping addresses and naming issues")
    sub_val.add_argument("workfile", help="Path to *.points.json workfile")
    sub_val.add_argument("--out", default=None, help="Output workfile path (defaults to in-place)")
    sub_val.add_argument("--rules", default=None, help="Path to rules markdown file")
    sub_val.set_defaults(func=handle_validate)

    # plck pending-terms <workfile>
    sub_pterms = subparsers.add_parser("pending-terms", help="Get list of unknown pending terms requiring translation")
    sub_pterms.add_argument("workfile", help="Path to *.points.json workfile")
    sub_pterms.set_defaults(func=handle_pending_terms)

    # plck set-names <workfile> <names>
    sub_set_names = subparsers.add_parser("set-names", help="Directly set names and statuses on points")
    sub_set_names.add_argument("workfile", help="Path to *.points.json workfile")
    sub_set_names.add_argument("names", help="JSON string or file containing list of {id, name, status}")
    sub_set_names.add_argument("--out", default=None, help="Output workfile path (defaults to in-place)")
    sub_set_names.set_defaults(func=handle_set_names)

    # plck list-points <workfile>
    sub_list = subparsers.add_parser("list-points", help="Filter and paginate points in workfile")
    sub_list.add_argument("workfile", help="Path to *.points.json workfile")
    sub_list.add_argument("--signal", default=None, help="Filter by signal (DI/DO/AI/AO)")
    sub_list.add_argument("--status", default=None, help="Filter by status (auto/pending/ai/confirmed/manual)")
    sub_list.add_argument("--has-issues", action="store_true", help="Filter points that have issues")
    sub_list.add_argument("--no-issues", action="store_true", help="Filter points with no issues")
    sub_list.add_argument("--page", type=int, default=1, help="Page number (1-indexed)")
    sub_list.add_argument("--page-size", type=int, default=50, help="Page size (default 50)")
    sub_list.set_defaults(func=handle_list_points)

    # plck export_tia <workfile> <out>
    sub_exp_tia = subparsers.add_parser(
        "export_tia",
        aliases=["export-tia"],
        help="Export points to Siemens TIA Portal V20 PLC Tags xlsx",
    )
    sub_exp_tia.add_argument("workfile", help="Path to *.points.json workfile")
    sub_exp_tia.add_argument("out", help="Output .xlsx file path")
    sub_exp_tia.add_argument("--rules", default=None, help="Path to rules markdown file")
    sub_exp_tia.add_argument("--force", action="store_true", help="Force export even if validation reports errors")
    sub_exp_tia.add_argument("--overwrite", action="store_true", help="Overwrite destination if it already exists")
    sub_exp_tia.set_defaults(func=handle_export_tia)

    # plck export_codesys <workfile> <out>
    sub_exp_cds = subparsers.add_parser(
        "export_codesys",
        aliases=["export-codesys"],
        help="Export points to CODESYS 3.5.18 GVL (.st and .xml)",
    )
    sub_exp_cds.add_argument("workfile", help="Path to *.points.json workfile")
    sub_exp_cds.add_argument("out", help="Output directory or GVL file path")
    sub_exp_cds.add_argument("--rules", default=None, help="Path to rules markdown file")
    sub_exp_cds.add_argument("--force", action="store_true", help="Force export even if validation reports errors")
    sub_exp_cds.add_argument("--overwrite", action="store_true", help="Overwrite destination if it already exists")
    sub_exp_cds.set_defaults(func=handle_export_codesys)

    # plck export_organized <workfile> <out>
    sub_exp_org = subparsers.add_parser(
        "export_organized",
        aliases=["export-organized"],
        help="Export points to human review organized xlsx",
    )
    sub_exp_org.add_argument("workfile", help="Path to *.points.json workfile")
    sub_exp_org.add_argument("out", help="Output .xlsx file path")
    sub_exp_org.add_argument("--rules", default=None, help="Path to rules markdown file")
    sub_exp_org.add_argument("--force", action="store_true", help="Force export even if validation reports errors")
    sub_exp_org.add_argument("--overwrite", action="store_true", help="Overwrite destination if it already exists")
    sub_exp_org.set_defaults(func=handle_export_organized)

    # plck rpc
    sub_rpc = subparsers.add_parser(
        "rpc",
        help="JSON-RPC single invocation over stdin/stdout",
    )
    sub_rpc.set_defaults(func=handle_rpc)

    return parser


def main(argv: Optional[list[str]] = None) -> int:
    """CLI entrypoint."""
    if hasattr(sys.stdin, "reconfigure"):
        try:
            sys.stdin.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    if hasattr(sys.stderr, "reconfigure"):
        try:
            sys.stderr.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    parser = create_parser()
    args = parser.parse_args(argv if argv is not None else sys.argv[1:])

    if not args.command:
        parser.print_help(sys.stderr)
        return 1

    # Check profile subcommands
    if args.command == "profile" and not getattr(args, "func", None):
        parser.parse_args(["profile", "--help"])
        return 1

    try:
        return args.func(args)
    except KernelError as exc:
        sys.stderr.write(json.dumps(exc.to_dict(), ensure_ascii=False, indent=2) + "\n")
        return 1
    except Exception as exc:
        err = {
            "error": True,
            "code": "INTERNAL_ERROR",
            "message": str(exc),
        }
        sys.stderr.write(json.dumps(err, ensure_ascii=False, indent=2) + "\n")
        return 1


if __name__ == "__main__":
    sys.exit(main())
