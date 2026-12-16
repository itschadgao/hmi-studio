# HMI Studio 组态内核与运维说明

## 目录说明

- [独立桌面应用](../app/desktop/)启动本机内核。该内核承载工作区、画布修订、平台适配和原生导入导出。
- [mcp_stdio.py](mcp_stdio.py)提供外部 Agent 的启动入口。 [MCP 接入](../docs/manuals/MCP接入.md)
- `backend/` & `vendor/`：Python FastAPI 组态内核、MCGS Pro / 威纶通 EasyBuilder Pro 导出引擎与受保护原厂组件
- `tests/`：Python 内核、平台适配和项目协作测试。Windows 测试可用临时 .NET Framework 程序集独立运行博途连接器，不需要打开生产工程。
- [根目录 scripts/](../scripts/)提供 Tauri 启停、隔离验证、本机 MCP 启动及离线授权工具。

## 启动桌面版

```powershell
# 启动独立桌面应用
powershell -ExecutionPolicy Bypass -File "..\scripts\start-hmi-tauri.ps1"

# 停止
powershell -ExecutionPolicy Bypass -File "..\scripts\start-hmi-tauri.ps1" -Stop
```

## 客户离线授权签发

```powershell
node ..\scripts\license-keygen.mjs issue `
  --private-key .\secrets\license-keys\private.pem `
  --machine-id HMIS-XXXX-XXXX-XXXX-XXXX `
  --customer "客户名称" `
  --edition pro `
  --products hmi,plc `
  --days 365 `
  --out .\customer.hmilic
```

`--products` 指定授权模块：`hmi` 为画面组态（新建、导出工程），`plc` 为 IO 点表（导入、命名、导出点表），默认只含 `hmi`。旧证书没有该字段，按只含 `hmi` 处理；试用期内两个模块都可用。没有 `plc` 模块时，已有点表仍可查看。

## 原厂样例

[繁易 FE6370WE 官方源工程](samples/FStudio_FE6370WE_1024x600_源工程.zip)与历次[验证记录](../docs/design/验收/)配合使用。
