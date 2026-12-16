"""PLC Kernel MCP Server providing tools for AI agents conforming to KERNEL-SPEC Section 13 and 12.1."""

from __future__ import annotations

import functools
from typing import Any, Optional, Union

from mcp.server.mcpserver import MCPServer

from . import api
from .errors import KernelError

server = MCPServer("plc-kernel")


def _mcp_tool_wrapper(func):
    """
    Decorator catching KernelError and unhandled exceptions to return
    structured error dictionaries (code + message) without stack traces.
    """
    @functools.wraps(func)
    def wrapper(*args, **kwargs):
        try:
            return func(*args, **kwargs)
        except KernelError as exc:
            return exc.to_dict()
        except Exception as exc:
            return {
                "error": True,
                "code": "INTERNAL_ERROR",
                "message": str(exc),
            }
    return wrapper


@server.tool(
    name="kernel_info",
    description=(
        "Retrieve PLC Kernel environment and runtime status including version, naming rules file path, "
        "rules file existence, available customer profile templates, and project root path. "
        "Call this tool at session start or before IO processing to inspect kernel environment."
    ),
)
@_mcp_tool_wrapper
def kernel_info() -> dict[str, Any]:
    """Retrieve kernel version, rules status, and available profile templates."""
    return api.kernel_info()


@server.tool(
    name="inspect_workbook",
    description=(
        "Inspect an Excel (.xlsx, .xls) or CSV point table file to analyze sheet structures, "
        "identify header candidate rows, detect column roles with confidence scores (0.0-1.0) and evidence, "
        "and sample data rows. Use this tool when encountering a new or unfamiliar customer point table to discover table layout."
    ),
)
@_mcp_tool_wrapper
def inspect_workbook(path: str) -> dict[str, Any]:
    """
    Inspect workbook layout and column roles.

    Args:
        path: Path to Excel or CSV point table file (relative to project root or absolute).
    """
    return api.inspect_workbook(path)


@server.tool(
    name="suggest_mapping",
    description=(
        "Generate a suggested column mapping configuration based on workbook path or prior inspection results. "
        "Evaluates columns for address, description, signal type, byte/bit columns, etc. "
        "Returns mapping dictionary ready to be reviewed by user or used in load_points."
    ),
)
@_mcp_tool_wrapper
def suggest_mapping(
    path: Optional[str] = None,
    inspection: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """
    Suggest column mapping from workbook path or previous inspection.

    Args:
        path: Optional path to point table file (analyzed if inspection is omitted).
        inspection: Optional inspection dictionary returned by inspect_workbook.
    """
    return api.suggest_mapping(path=path, inspection=inspection)


@server.tool(
    name="save_profile",
    description=(
        "Save a verified point table column mapping configuration as a reusable customer profile template in profiles/<name>.json. "
        "Call this tool after verifying or adjusting a column mapping for a customer-specific format."
    ),
)
@_mcp_tool_wrapper
def save_profile(name: str, mapping: dict[str, Any]) -> dict[str, Any]:
    """
    Save mapping profile template to profiles/<name>.json.

    Args:
        name: Profile template name (e.g. 'mitsubishi', 'siemens_standard').
        mapping: The column mapping configuration to store.
    """
    return api.save_profile(name=name, mapping=mapping)


@server.tool(
    name="list_profiles",
    description=(
        "List all available customer profile template names stored in the profiles/ directory. "
        "Call this tool to check if a suitable mapping template already exists for a customer table."
    ),
)
@_mcp_tool_wrapper
def list_profiles() -> Union[list[str], dict[str, Any]]:
    """List available profile templates."""
    return api.list_profiles()


@server.tool(
    name="load_points",
    description=(
        "Read IO points from an Excel or CSV point table into a Workfile (*.points.json) based on column mapping or saved profile. "
        "Parses PLC addresses (Siemens/German/CODESYS), determines signal types (DI/DO/AI/AO), marks spare points, and detects duplicate addresses. "
        "Returns a concise summary including workfile path and point counts (use list_points to inspect point details)."
    ),
)
@_mcp_tool_wrapper
def load_points(
    path: str,
    mapping: Optional[dict[str, Any]] = None,
    out_workfile: Optional[str] = None,
    rules_path: str = "rules/naming.md",
    profile: Optional[str] = None,
    overwrite: bool = False,
) -> dict[str, Any]:
    """
    Load points from file into a workfile and return a summary.

    Args:
        path: Path to source Excel or CSV file.
        mapping: Optional explicit column mapping configuration.
        out_workfile: Optional output workfile path (*.points.json). Defaults to work/<stem>.points.json.
        rules_path: Path to naming rules markdown file (defaults to rules/naming.md).
        profile: Optional profile template name to load mapping from.
        overwrite: Whether to overwrite existing output workfile.
    """
    return api.load_points(
        path=path,
        mapping=mapping,
        out_workfile=out_workfile,
        rules_path=rules_path,
        profile=profile,
        overwrite=overwrite,
    )


@server.tool(
    name="get_rules",
    description=(
        "Parse naming rules and abbreviation dictionary from rules/naming.md. "
        "Returns naming conventions (casing, separator, max length, number position), signal type definitions, "
        "abbreviation dictionary terms, organization rules, export settings, and user guidance notes (ai_notes). "
        "Always inspect ai_notes before translating new terms."
    ),
)
@_mcp_tool_wrapper
def get_rules(path: str = "rules/naming.md") -> dict[str, Any]:
    """
    Get parsed naming rules, dictionary, and ai_notes.

    Args:
        path: Path to naming rules markdown file (defaults to rules/naming.md).
    """
    return api.get_rules(path=path)


@server.tool(
    name="add_terms",
    description=(
        "Append newly translated terms to the abbreviation dictionary table in rules/naming.md. "
        "Preserves existing markdown formatting and rejects duplicate Chinese terms. "
        "Always confirm proposed translations with the user before calling this tool."
    ),
)
@_mcp_tool_wrapper
def add_terms(
    path: str = "rules/naming.md",
    terms: list[dict[str, Any]] = None,
) -> dict[str, Any]:
    """
    Append new terms to naming rules dictionary.

    Args:
        path: Path to rules markdown file (defaults to rules/naming.md).
        terms: List of term objects, each containing: zh, en, abbr, optional category, optional comment.
    """
    return api.add_terms(path=path, terms=terms)


@server.tool(
    name="organize",
    description=(
        "Organize and sort points in a workfile according to rules (standard order: DI -> DO -> AI -> AO, sorted by byte and bit address). "
        "Preserves point IDs and filters out completely empty rows. Updates workfile in place or writes to out_workfile."
    ),
)
@_mcp_tool_wrapper
def organize(
    workfile: str,
    out_workfile: Optional[str] = None,
    rules_path: Optional[str] = None,
) -> dict[str, Any]:
    """
    Organize points in workfile by signal and address.

    Args:
        workfile: Path to input workfile (*.points.json).
        out_workfile: Optional target path for organized workfile. Defaults to input workfile.
        rules_path: Optional path to rules markdown file.
    """
    return api.organize(workfile=workfile, out_workfile=out_workfile, rules_path=rules_path)


@server.tool(
    name="name_points",
    description=(
        "Tokenize descriptions and generate standardized variable names for all points in workfile using rules and dictionary. "
        "Points with unknown words are marked pending and collected into pending_terms. "
        "Preserves points with confirmed or manual status. Updates workfile in place or writes to out_workfile."
    ),
)
@_mcp_tool_wrapper
def name_points(
    workfile: str,
    out_workfile: Optional[str] = None,
    rules_path: Optional[str] = None,
) -> dict[str, Any]:
    """
    Tokenize descriptions and name points.

    Args:
        workfile: Path to input workfile (*.points.json).
        out_workfile: Optional target path for named workfile. Defaults to input workfile.
        rules_path: Optional path to rules markdown file.
    """
    return api.name_points(workfile=workfile, out_workfile=out_workfile, rules_path=rules_path)


@server.tool(
    name="validate",
    description=(
        "Run complete validation checks on all points in workfile. "
        "Validates 12 standard rules including missing/invalid/duplicate/overlapping addresses, "
        "signal mismatches, duplicate/invalid identifier names, IEC 61131-3 keywords, max length, and CODESYS word alignment. "
        "Updates issue lists on all points and saves workfile."
    ),
)
@_mcp_tool_wrapper
def validate(
    workfile: str,
    out_workfile: Optional[str] = None,
    rules_path: Optional[str] = None,
) -> dict[str, Any]:
    """
    Validate all points in workfile.

    Args:
        workfile: Path to input workfile (*.points.json).
        out_workfile: Optional target path. Defaults to input workfile.
        rules_path: Optional path to rules markdown file.
    """
    return api.validate(workfile=workfile, out_workfile=out_workfile, rules_path=rules_path)


@server.tool(
    name="get_pending_terms",
    description=(
        "Retrieve unknown Chinese terms from workfile that require translation into standardized English abbreviations. "
        "Each term includes occurrence count and up to 3 example point descriptions. Use ai_notes from get_rules to guide translation."
    ),
)
@_mcp_tool_wrapper
def get_pending_terms(workfile: str) -> Union[list[dict[str, Any]], dict[str, Any]]:
    """
    Get pending terms from workfile.

    Args:
        workfile: Path to input workfile (*.points.json).
    """
    return api.get_pending_terms(workfile=workfile)


@server.tool(
    name="set_names",
    description=(
        "Directly assign or override variable names and status for specific points by point ID in a workfile. "
        "Useful for manual corrections or specific single-point name overrides."
    ),
)
@_mcp_tool_wrapper
def set_names(
    workfile: str,
    names: list[dict[str, Any]],
    out_workfile: Optional[str] = None,
) -> dict[str, Any]:
    """
    Directly set names on points by ID.

    Args:
        workfile: Path to input workfile (*.points.json).
        names: List of objects, each with 'id' (e.g. 'P0001'), 'name' (e.g. 'DI_Pmp1_Run'), and optional 'status'.
        out_workfile: Optional target path. Defaults to input workfile.
    """
    return api.set_names(workfile=workfile, names=names, out_workfile=out_workfile)


@server.tool(
    name="list_points",
    description=(
        "Query, filter, and paginate points in a workfile. "
        "Supports filtering by signal type (DI/DO/AI/AO), name status (auto/pending/confirmed/manual/ai), "
        "or presence of validation issues (has_issues=True/False). "
        "Paginates results (default 50 points per page) to control context size."
    ),
)
@_mcp_tool_wrapper
def list_points(
    workfile: str,
    signal: Optional[str] = None,
    status: Optional[str] = None,
    has_issues: Optional[bool] = None,
    page: int = 1,
    page_size: int = 50,
) -> dict[str, Any]:
    """
    Filter and paginate points in workfile.

    Args:
        workfile: Path to input workfile (*.points.json).
        signal: Filter by signal ('DI', 'DO', 'AI', 'AO').
        status: Filter by name status ('auto', 'pending', 'confirmed', 'manual', 'ai').
        has_issues: Filter by whether point has validation issues (True for issues only, False for clean points).
        page: 1-based page index (default 1).
        page_size: Number of points per page (default 50).
    """
    return api.list_points(
        workfile=workfile,
        signal=signal,
        status=status,
        has_issues=has_issues,
        page=page,
        page_size=page_size,
    )


@server.tool(
    name="export_tia",
    description=(
        "Export workfile points to Siemens TIA Portal V20 PLC Tags table (*.xlsx). "
        "Generates 'PLC Tags' worksheet with required columns (Name, Path, Data Type, Logical Address, Comment, "
        "Hmi Visible, Hmi Accessible, Hmi Writeable, Typeobject ID, Version ID). "
        "Automatically runs validation and blocks export if errors exist unless force=True. "
        "Pass overwrite=True to overwrite existing file."
    ),
)
@_mcp_tool_wrapper
def export_tia(
    workfile: str,
    out_path: str,
    rules_path: Optional[str] = None,
    force: bool = False,
    overwrite: bool = False,
) -> dict[str, Any]:
    """
    Export points to Siemens TIA Portal V20 PLC Tags xlsx.

    Args:
        workfile: Path to input workfile (*.points.json).
        out_path: Output file path (*.xlsx).
        rules_path: Optional rules markdown path.
        force: If True, proceed with export even if validation errors exist.
        overwrite: If True, overwrite destination file if it already exists.
    """
    return api.export_tia(
        workfile=workfile,
        out_path=out_path,
        rules_path=rules_path,
        force=force,
        overwrite=overwrite,
    )


@server.tool(
    name="export_codesys",
    description=(
        "Export workfile points to CODESYS 3.5.18 GVL files (.st text and standalone .xml PLCopenXML). "
        "Converts addresses to CODESYS word-addressed %IX/%IW format. Points failing byte alignment skip AT address and are reported. "
        "Automatically runs validation and blocks export if errors exist unless force=True. "
        "Pass overwrite=True to overwrite existing files."
    ),
)
@_mcp_tool_wrapper
def export_codesys(
    workfile: str,
    out_dir: str,
    rules_path: Optional[str] = None,
    force: bool = False,
    overwrite: bool = False,
) -> dict[str, Any]:
    """
    Export points to CODESYS 3.5.18 GVL (.st and .xml).

    Args:
        workfile: Path to input workfile (*.points.json).
        out_dir: Target directory or file path for output files.
        rules_path: Optional rules markdown path.
        force: If True, proceed with export even if validation errors exist.
        overwrite: If True, overwrite destination files if they already exist.
    """
    return api.export_codesys(
        workfile=workfile,
        out_dir=out_dir,
        rules_path=rules_path,
        force=force,
        overwrite=overwrite,
    )


@server.tool(
    name="export_organized",
    description=(
        "Export workfile points to a human-review formatted Excel workbook (*.xlsx). "
        "Includes Sheet 1 '整理后点表' with freeze panes, auto column widths, light background colors for issues "
        "(light red for errors, light yellow for warnings), and Sheet 2 '待翻译词' with pending unknown terms. "
        "Automatically runs validation and blocks export if errors exist unless force=True. "
        "Pass overwrite=True to overwrite existing file."
    ),
)
@_mcp_tool_wrapper
def export_organized(
    workfile: str,
    out_path: str,
    rules_path: Optional[str] = None,
    force: bool = False,
    overwrite: bool = False,
) -> dict[str, Any]:
    """
    Export points to human review organized xlsx.

    Args:
        workfile: Path to input workfile (*.points.json).
        out_path: Output Excel file path (*.xlsx).
        rules_path: Optional rules markdown path.
        force: If True, proceed with export even if validation errors exist.
        overwrite: If True, overwrite destination file if it already exists.
    """
    return api.export_organized(
        workfile=workfile,
        out_path=out_path,
        rules_path=rules_path,
        force=force,
        overwrite=overwrite,
    )


@server.tool(
    name="get_workfile",
    description=(
        "Retrieve full workfile JSON content (all points, metadata, and history) for UI table view. "
        "Returns the complete workfile dictionary without pagination."
    ),
)
@_mcp_tool_wrapper
def get_workfile(workfile: str) -> dict[str, Any]:
    """
    Retrieve full workfile data.

    Args:
        workfile: Path to input workfile (*.points.json).
    """
    return api.get_workfile(workfile=workfile)


@server.tool(
    name="list_workfiles",
    description=(
        "Scan work/ directory for all *.points.json workfiles and return summary metadata "
        "(path, filename, source_file, points_count, signal_counts, named_count, pending_count, "
        "issues_count, error_count, warning_count, updated_at). "
        "Sorted by modification time descending. Corrupted files are skipped and listed in 'corrupted'. "
        "Workfiles hidden via hide_workfile are excluded unless include_hidden is True."
    ),
)
@_mcp_tool_wrapper
def list_workfiles(
    work_dir: Optional[str] = None,
    include_hidden: bool = False,
) -> dict[str, Any]:
    """
    List summary of all workfiles in work/ directory.

    Args:
        work_dir: Optional custom work directory path. Defaults to project work/.
        include_hidden: If True, also return workfiles hidden via hide_workfile.
    """
    return api.list_workfiles(work_dir=work_dir, include_hidden=include_hidden)


@server.tool(
    name="hide_workfile",
    description=(
        "Hide a workfile from the default list_workfiles view ('Remove from list' in the UI), "
        "or unhide it again with hidden=false. The file itself is kept; the hidden list is "
        "stored in work/.recent-hidden.json."
    ),
)
@_mcp_tool_wrapper
def hide_workfile(
    name: str,
    hidden: bool = True,
) -> dict[str, Any]:
    """
    Hide or unhide a workfile from the recent list.

    Args:
        name: Workfile name, filename, or path (e.g. 'sample-A' or 'sample-A.points.json').
        hidden: True to hide, False to unhide.
    """
    return api.hide_workfile(name=name, hidden=hidden)


@server.tool(
    name="delete_workfile",
    description=(
        "Move a workfile (work/<name>.points.json plus the same-named export directory "
        "work/<name>/ when present) into the recycle bin work/.trash/<timestamp>/. "
        "The original source point-table file is never touched. Recoverable by moving files back."
    ),
)
@_mcp_tool_wrapper
def delete_workfile(name: str) -> dict[str, Any]:
    """
    Delete a workfile into the recycle bin.

    Args:
        name: Workfile name, filename, or path (e.g. 'sample-A' or 'sample-A.points.json').
    """
    return api.delete_workfile(name=name)


@server.tool(
    name="get_paths",
    description=(
        "Retrieve absolute filesystem paths of project root, user-data root "
        "(data_dir), naming rules file (rules/naming.md), "
        "profiles directory (profiles/) and work directory (work/). Call this tool and report these paths "
        "when the user asks where files went, instead of guessing directories."
    ),
)
@_mcp_tool_wrapper
def get_paths() -> dict[str, Any]:
    """Retrieve absolute system paths for kernel workspace."""
    return api.get_paths()


@server.tool(
    name="detect_engineering_tools",
    description=(
        "Detect installed Siemens TIA Portal and CODESYS versions on this machine (read-only, Windows only). "
        "Returns installed versions with install paths, TIA Openness availability with reason, "
        "and whether each software is currently running. "
        "Call this tool to show the engineering-software status on the Home page environment card."
    ),
)
@_mcp_tool_wrapper
def detect_engineering_tools(
    siemens_root: Optional[str] = None,
    program_files: Optional[str] = None,
    program_files_x86: Optional[str] = None,
) -> dict[str, Any]:
    """Detect installed TIA Portal / CODESYS versions (read-only)."""
    return api.detect_engineering_tools(
        siemens_root=siemens_root,
        program_files=program_files,
        program_files_x86=program_files_x86,
    )


def run_stdio():
    """Run MCP server over stdio."""
    server.run("stdio")


if __name__ == "__main__":
    run_stdio()
