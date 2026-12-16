# 产线仿真示例

从当前 HMI Studio 源码目录双击 [试用产线仿真.cmd](试用产线仿真.cmd)。需要已有的 Python 环境、Node.js、工作台和 Tauri 主程序构建产物。预览使用本机端口 20493。项目操作见 [产线仿真与变量联动](../../docs/design/产线仿真与变量联动.md)。

- **包装生产线**。在「虚拟调试 → 产线仿真」启动模拟，将 `FeedBox` 设为开，观察检重和光电定位工位。再关闭 `FeedBox`，让两站复位。
- **刚体夹取线**。启动仿真，将 `CloseJaw`、`Raise` 依次设为开。等夹爪升起后关闭 `CloseJaw`，观察工件落到承台。

示例首次使用时从 `templates/` 复制两个工程，在源码根目录的 `tmp/line-simulation-example/` 下为当前源码位置准备单独的工作区登记、运行工程和窗口数据。再次打开会复用这些目录中的改动，已运行的示例窗口保持当前项目。迁移示例时随源码保留本目录即可。

在源码根目录运行下面的命令可只准备工作区并获取运行目录。无需启动窗口或准备前端构建产物。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File '.\examples\产线仿真\Start-LineExample.ps1' -PrepareOnly
```
