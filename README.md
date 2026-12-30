# HMI Studio · 画面工坊

面向工业自动化工程师的 Windows 工作台。每个项目把 HMI 画面、PLC 点表、设备资料、工站仿真和变量放在一起。

**[下载安装包](https://github.com/itschadgao/hmi-studio/releases/latest)** · Windows 10/11 x64

## 快速使用

1. 双击 [HMIStudio.exe](scripts/HMIStudio.exe)。点左侧「项目」旁的加号，选「新建项目」，或用「打开项目索引」打开已有的项目。
2. 新建时先选用途：HMI 项目、PLC 项目、HMI + PLC 项目、空白项目、技术支持或其他模板，再核对项目位置。画面、PLC 和仿真工程在项目上右键「添加工程」。已有项目双击它文件夹里的 `.hmistudio` 索引文件，或从「打开项目索引」选择。旧版本机数据在「本机项目」。
3. 在「项目概览 → 工程清单」打开画面、PLC 或仿真。联合项目首次使用时，先点「启用画面与 PLC」。
4. 在「变量中心」管理项目变量。打开工站可直接运行仿真，多个工站在仿真页一起运行。需要同机双向交换时，在变量中心选择「连接 LinkScope」。

[工作台使用手册](docs/manuals/README.md) · [两工位包装线示例](docs/design/产线仿真与变量联动.md) · [项目数据与迁移](docs/manuals/项目数据与迁移.md)

## Agent 接入

点击窗口右上角「MCP 接入」，复制配置到支持本机 stdio 的 Agent。Agent 可以读取当前画面及选区、查询项目、新建工程、校验、提交草案和查询离线导出。在工程右侧打开「Agent 草案」可定位、预览、应用或放弃。 [接入与工具说明](docs/manuals/MCP接入.md)

## 工程交付

- **昆仑通态 MCGS Pro** 支持生成项目包及使用示例模拟。
- **威纶通 EasyBuilder Pro** 使用原厂空白工程底板或导入现有工程。变量与状态绑定需要在原厂编辑器中确认。
- **西门子 WinCC Unified V21.0** 支持离线画布创作。写入原厂工程前，在应用中连接并选定博途实例、工程、设备和画面。真实博途连接验收待完成。
- **繁易 FStudio** 使用经校验的 FE6370WE 系列 1024×600 官方示例。应用可生成离线验收包，原厂编辑器验收待完成。 [HMI 组态内核](hmi/README.md)

## 项目资料

- [文档总览](docs/README.md)按操作、设计和验收分类。[项目说明](PROJECT.md)介绍功能范围和目录分工。
- [任务清单](pm/tasks.md)记录当前状态。[交接](pm/handoff/)记录每轮改动、检查和遗留项。[更新记录](CHANGELOG.md)按版本整理。
- [桌面构建与隔离预览](app/README.md) · [维护规则](AGENTS.md) · [示例与复测资料](examples/README.md) · [稳定版恢复](pm/maintenance/稳定版恢复.md)
