using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;

internal static class HmiStudioLauncher
{
    [STAThread]
    private static int Main(string[] args)
    {
        // The installer uses this read-only check before replacing a desktop shortcut.
        if (args.Length > 0 && args[0] == "--matches-shortcut")
            return args.Length == 4 && ShortcutMatches(args[1], args[2], args[3]) ? 0 : 1;

        bool check = args.Length == 1 && args[0] == "--check";
        try
        {
            string directory = AppDomain.CurrentDomain.BaseDirectory;
            bool source = File.Exists(Path.Combine(directory, "start-hmi-window.ps1"));
            string scripts = source ? directory : Path.Combine(directory, "scripts");
            string root = source ? Path.GetDirectoryName(directory.TrimEnd(Path.DirectorySeparatorChar)) : directory;
            string option = args.Length == 1 ? args[0] : "";
            string example = option == "--line-example" ? "LineExample"
                : option == "--complete-example" ? "CompleteExample" : null;
            // Explorer passes the path of a double-clicked project index.
            string index = args.Length == 1 && option.EndsWith(".hmistudio", StringComparison.OrdinalIgnoreCase)
                ? Path.GetFullPath(option) : null;
            if (args.Length != 0 && !check && example == null && index == null)
                throw new ArgumentException("无法识别启动参数。");

            string script = Path.Combine(scripts, "start-hmi-window.ps1");
            RequireScript(script);
            RequireScript(example == "LineExample"
                ? Path.Combine(root, "examples", "产线仿真", "Start-LineExample.ps1")
                : example == "CompleteExample"
                ? Path.Combine(root, "examples", "完整示例项目", "Start-CompleteExample.ps1")
                : Path.Combine(scripts, "start-hmi-tauri.ps1"));
            if (check)
                return 0;

            Launch(root, script, example, index);
            return 0;
        }
        catch (Exception error)
        {
            if (!check)
                MessageBox.Show(error.Message, "HMI Studio · 启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    private static void RequireScript(string path)
    {
        if (!File.Exists(path))
            throw new FileNotFoundException("缺少启动文件，请检查 HMI Studio 的安装或源码目录。\r\n" + path);
    }

    private static void Launch(string root, string script, string example, string index)
    {
        string system = Environment.GetFolderPath(Environment.SpecialFolder.System);
        var start = new ProcessStartInfo
        {
            FileName = Path.Combine(system, @"WindowsPowerShell\v1.0\powershell.exe"),
            Arguments = "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \""
                + script + "\"" + (example == null ? "" : " -" + example)
                + (index == null ? "" : " -OpenIndex \"" + index + "\""),
            WorkingDirectory = root,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardErrorEncoding = Encoding.UTF8,
            StandardOutputEncoding = Encoding.UTF8,
        };
        using (var process = Process.Start(start))
        {
            int window = 0;
            process.OutputDataReceived += (sender, line) =>
            {
                Match match = Regex.Match(line.Data ?? "", @"PID (\d+)");
                if (match.Success) window = Int32.Parse(match.Groups[1].Value);
            };
            process.BeginOutputReadLine();
            var errorOutput = process.StandardError.ReadToEndAsync();
            // Wait for PowerShell itself. A child process can keep inherited pipe handles open after it exits.
            if (!process.WaitForExit(Int32.MaxValue))
                throw new InvalidOperationException("HMI Studio 启动脚本未退出。");
            if (process.ExitCode != 0)
            {
                string error = errorOutput.Wait(1000) ? errorOutput.Result.Trim() : "";
                throw new InvalidOperationException(error.Length == 0
                    ? "无法启动 HMI Studio（退出代码 " + process.ExitCode + "）。"
                    : error);
            }
            if (index != null && window != 0)
                BringForward(window);
        }
    }

    // The window may already be open behind others. Explorer gave this process the right to raise it.
    private static void BringForward(int id)
    {
        try
        {
            IntPtr handle = Process.GetProcessById(id).MainWindowHandle;
            if (handle == IntPtr.Zero) return;
            if (IsIconic(handle)) ShowWindow(handle, 9);
            SetForegroundWindow(handle);
        }
        catch (Exception) { } // The project is open. Raising the window is only a convenience.
    }

    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);

    private static bool ShortcutMatches(string linkPath, string current, string legacy)
    {
        object shell = null;
        object link = null;
        try
        {
            if (!File.Exists(linkPath) || (File.GetAttributes(linkPath) & FileAttributes.ReparsePoint) != 0)
                return false;
            shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
            link = ((dynamic)shell).CreateShortcut(linkPath);
            string target = ((dynamic)link).TargetPath;
            string arguments = ((dynamic)link).Arguments;
            return arguments.Length == 0 && (String.Equals(target, current, StringComparison.OrdinalIgnoreCase)
                || String.Equals(target, legacy, StringComparison.OrdinalIgnoreCase));
        }
        catch (Exception)
        {
            // A shortcut whose ownership cannot be verified must be preserved.
            return false;
        }
        finally
        {
            if (link != null) Marshal.ReleaseComObject(link);
            if (shell != null) Marshal.ReleaseComObject(shell);
        }
    }
}
