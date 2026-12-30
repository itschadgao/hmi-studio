"""MCP tools for generated source files and for running a station with its own logic."""
from __future__ import annotations

import re
from typing import Any, Literal
from urllib.parse import urlencode

from .storage import valid_id

_KINDS = {"sequence": "sequences", "timing": "timings", "cam": "cams", "pid": "pid-loops", "sizing": "sizings", "motion": "motions"}
_CONTENT_LIMIT = 60_000


def _short_id(value: str) -> str:
    if not re.fullmatch(r"[0-9a-f]{12}", value or ""):
        raise ValueError("id 须为对应列表工具返回的 12 位 id")
    return value


def register(tool, client):
    def work(operation: str, workspace_id: str, body: dict[str, Any]) -> dict[str, Any]:
        if workspace_id != "local":
            valid_id(workspace_id)
        # The desktop service stops a calculation after two minutes and then answers.
        return client.request(f"/plc/agent-work/{operation}?" + urlencode({"workspaceId": workspace_id}), "POST", body, timeout=170)

    @tool(read_only=False)
    def plc_export_source(kind: Literal["sequence", "timing", "cam", "pid", "sizing", "motion"], ident: str, format: str,
                          workspace_id: str = "local", save: bool = True) -> dict[str, Any]:
        """把已保存的逻辑、时序图、凸轮曲线、PID 回路、伺服选型或运动规划生成程序或表格，内容与窗口中「导出」相同。
        ident 为 plc_list_sequences、plc_list_timings、plc_list_cams、plc_list_pid_loops、plc_list_sizings、plc_list_motions 返回的 id。
        format：sequence 用 siemens_scl、codesys_st、steps_csv（步序文本）、alarms_csv（超时报警）；timing 用 siemens_scl、codesys_st、csv；
        cam 用 siemens_scl、codesys_st、twincat_csv、mitsubishi_csv、omron_csv、points_csv、coupling_csv、vdi_report、json；
        pid 用 siemens_scl、codesys_st、params_md、trace_csv；sizing 用 report_md、phases_csv；motion 用 params_md、setpoints_csv。
        save=true 时在项目的导出目录新建文件，不覆盖以前的导出，file 为路径；false 时只返回内容。
        help 是使用说明，warning 是需要核对的问题。所属 PLC 工程为 S7-200 SMART 的逻辑不能保存 siemens_scl 和 codesys_st。生成的程序须在 TIA Portal 或 CODESYS 中编译后才能使用。"""
        result = work("export", workspace_id, {"kind": _KINDS[kind], "id": _short_id(ident), "format": format, "save": save})
        content = result.get("content", "")
        if len(content) > _CONTENT_LIMIT:
            result.update(content=content[:_CONTENT_LIMIT], content_truncated=True, content_length=len(content))
        return result

    @tool(read_only=False)
    def plc_export_blocks(names: list[str], platform: Literal["tia", "codesys"], include_dependencies: bool = True) -> dict[str, Any]:
        """把功能块库中的块导出为可导入 TIA Portal 或 CODESYS 的源文件，默认连同依赖的块。
        names 用 plc_list_blocks 返回的块名，块须支持所选 platform。每次导出到新目录，返回文件路径。"""
        return client.request("/plc/library/exports", "POST",
                              {"names": names, "platform": platform, "include_dependencies": include_dependencies})

    @tool(read_only=False)
    def plc_run_vsim(vsim: str, workspace_id: str = "local", cycles: int = 10, max_seconds: float = 600,
                     with_faults: bool = True, save_report: bool = True) -> dict[str, Any]:
        """按工站关联的逻辑（sequenceId）离线运行工站，不占用窗口，也不需要仿真联动授权。先正常运行 cycles 个循环，再逐个注入工站中保存的故障，
        与窗口「运行」中的故障检查相同。max_seconds 为每个场景的仿真时长上限（最大 3600），不是实际耗时；实际计算超过 2 分钟会停止。
        baseline 为正常运行结果，scenarios 为各故障场景。outcome：passed 通过、alarm 已报警（expect 为 alarm 的故障须得到它）、deadlock 卡死无报警、
        unaffected 未受影响（expect 为 any 时也算通过，但说明逻辑没有察觉该故障）、collision 干涉、interlock 互锁违反、issues 发现问题、incomplete 未完成。
        deadlock 时看 waiting 中正在等待的条件。没有人操作手动信号，逻辑等待按钮时会报 deadlock，可把该信号改为脉冲。cycles 大于 1 时脉冲还要设周期 every（毫秒），否则第 2 圈起等不到按钮。
        missedSteps 和 missedTransitions 是没有执行到的步和转移。save_report=true 时覆盖该工站上一次的报告，完整报告用 plc_get_vsim_report 读取。
        由外部 PLC 程序控制工站时用 hmi_start_line。"""
        if not 0 < max_seconds <= 3600:
            raise ValueError("max_seconds 须大于 0，最大 3600")
        return work("run", workspace_id, {"id": _short_id(vsim), "cycles": cycles, "maxMs": max(1, round(max_seconds * 1000)),
                                          "faults": with_faults, "save": save_report})
