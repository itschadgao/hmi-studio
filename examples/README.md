# 示例与复测资料

| 想做的事 | 入口 |
| --- | --- |
| 打开一个覆盖大部分功能的完整项目 | [打开示例项目](完整示例项目/打开示例项目.cmd) · [内容与演示顺序](完整示例项目/README.md) |
| 旋转查看 TS635 PLC、DA200A 伺服接口 | [离线 HTML](技术支持接线识图/index.html) · [手册出处及示例限制](技术支持接线识图/README.md) |
| 演示设备排障和工单交接 | [试用技术支持](技术支持排障/试用技术支持.cmd) · [独立副本](技术支持排障/README.md) · [九分钟讲解与备用流程](../docs/manuals/技术支持离线演示.md) |
| 运行包装生产线、刚体夹取线 | [试用产线仿真](产线仿真/试用产线仿真.cmd) · [启动说明](产线仿真/README.md) · [工位与变量操作步骤](../docs/design/产线仿真与变量联动.md) |
| 尝试 3D 导入 | [工业设备模型库](设备模型/HMI-Studio-工业设备模型库-T055.zip) · [传感器模型](设备模型/HMI-Studio-传感器模型-T060.zip) · [机械臂](设备模型/机械臂/) · [3D 使用说明](../docs/manuals/虚拟调试3D使用说明.md) |
| 复查 MCP 生成的 IO 画面 | [两份未应用草案](IO监控草案/ai-edits/)与[原隔离工程](IO监控草案/)。操作前按下文复制到独立目录 |
| 做原厂软件测试 | [威纶通、繁易实机测试包](原厂验证/实机测试包/测试清单.md) · [MCGS 绑定写回样例](MCGS绑定写回/) · [MCGS 研究说明](../docs/design/MCGS导入工程绑定写回研究.md) |
| 离线查看采集数据 | [逐帧报告](LinkScope/LinkScope-dxk9nc/report.html) · [分批报告](LinkScope/LinkScope-TU0FVs/report.html) · [另一轮采集](LinkScope/LinkScope-HA9cHn/report.html) |
| 核对算法和历史联测 | [复核报告与重跑方法](../docs/design/验收/算法复核/报告.md) · [历史控制器脚本](../scripts/产线复测/) · [按任务查验收资料](../docs/验收/README.md) |

## 复查原预览草案

从项目根目录运行。第一次将模板复制到专用预览目录，已有运行副本会保留。不要把历史采集记录中的绝对路径用作日常工程目录。

```powershell
$run = Join-Path (Get-Location) 'tmp\io-draft-preview'
if (!(Test-Path -LiteralPath $run)) {
    New-Item -ItemType Directory -Path '.\tmp' -Force | Out-Null
    Copy-Item -LiteralPath '.\examples\IO监控草案' -Destination $run -Recurse
}
.\scripts\start-hmi-tauri.ps1 -Preview -DataDir $run -Port 20494
```

结束自己启动的预览时运行 `.\scripts\start-hmi-tauri.ps1 -Preview -Stop -DataDir $run -Port 20494`。模板不包含授权和 WebView2 用户配置。预览中的改动只存在于运行副本，清理前请把需要长期保留的项目另存到工作区。

本地可选的威纶通离线组件在 `原厂验证/离线组件/`，该依赖单独管理，稳定版 ZIP 不携带它。没有组件时，相关回读测试会标为跳过。
