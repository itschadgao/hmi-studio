Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# This process relays the binary frames between the local test peer and the secure Windows pipe.
$source = @'
using System;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

public static class Ls4TestPipe
{
    [StructLayout(LayoutKind.Sequential)]
    private struct SecurityAttributes
    {
        public int Length;
        public IntPtr Descriptor;
        public int InheritHandle;
    }

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(
        string sddl, uint version, out IntPtr descriptor, IntPtr size);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr address);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafePipeHandle CreateNamedPipe(
        string path, uint openMode, uint pipeMode, uint instances, uint outSize,
        uint inSize, uint timeout, ref SecurityAttributes attributes);

    private static SafePipeHandle OpenPipe(string hash)
    {
        const uint PipeAccessDuplex = 3;
        const uint FirstPipeInstance = 0x00080000;
        const uint Overlapped = 0x40000000;
        const uint RejectRemoteClients = 8;
        string sid;
        using (var identity = WindowsIdentity.GetCurrent()) sid = identity.User.Value;
        IntPtr descriptor;
        if (!ConvertStringSecurityDescriptorToSecurityDescriptor("D:P(A;;GA;;;" + sid + ")", 1,
            out descriptor, IntPtr.Zero)) throw new IOException("Could not initialize test pipe security.");
        try
        {
            var attributes = new SecurityAttributes { Length = Marshal.SizeOf(typeof(SecurityAttributes)), Descriptor = descriptor };
            return CreateNamedPipe(@"\\.\pipe\LinkScope.HMI.Vars." + hash,
                PipeAccessDuplex | FirstPipeInstance | Overlapped, RejectRemoteClients, 1,
                65536, 65536, 0, ref attributes);
        }
        finally { LocalFree(descriptor); }
    }

    public static void Run()
    {
        var input = Console.OpenStandardInput();
        var output = Console.OpenStandardOutput();
        var digest = new byte[64];
        int used = 0;
        while (used < digest.Length)
        {
            int count = input.Read(digest, used, digest.Length - used);
            if (count == 0) throw new EndOfStreamException();
            used += count;
        }
        string hash = Encoding.ASCII.GetString(digest);
        if (!Regex.IsMatch(hash, "\\A[0-9a-f]{64}\\z")) throw new IOException("Invalid test pipe digest.");
        using (var handle = OpenPipe(hash))
        {
            if (handle.IsInvalid) throw new IOException("Could not create protected test pipe.");
            using (var pipe = new NamedPipeServerStream(PipeDirection.InOut, true, false, handle))
            {
                output.WriteByte(1);
                output.Flush();
                pipe.WaitForConnectionAsync().GetAwaiter().GetResult();
                var toPublisher = input.CopyToAsync(pipe, 65536);
                var fromPublisher = pipe.CopyToAsync(output, 65536);
                Task.WhenAny(toPublisher, fromPublisher).GetAwaiter().GetResult().GetAwaiter().GetResult();
            }
        }
    }
}
'@

try {
    Add-Type -TypeDefinition $source
    [Ls4TestPipe]::Run()
} catch {
    [Console]::Error.WriteLine('LS4 隔离管道已退出。')
    exit 1
}
