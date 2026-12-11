using System.ComponentModel;
using System.Runtime.InteropServices;

namespace Moji;

internal static class DocumentClipboard
{
    [DllImport("kernel32.dll", SetLastError = true)] private static extern nint GlobalAlloc(uint flags, nuint bytes);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern nint GlobalLock(nint memory);
    [DllImport("kernel32.dll")] private static extern bool GlobalUnlock(nint memory);
    [DllImport("kernel32.dll")] private static extern nint GlobalFree(nint memory);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool OpenClipboard(nint owner);
    [DllImport("user32.dll")] private static extern bool CloseClipboard();
    [DllImport("user32.dll", SetLastError = true)] private static extern bool EmptyClipboard();
    [DllImport("user32.dll", SetLastError = true)] private static extern nint SetClipboardData(uint format, nint memory);

    // CF_UNICODETEXT needs one contiguous allocation. Write directly into the
    // transferable OS buffer without building additional full-document strings.
    internal static void Copy(nint owner, Func<IEnumerable<string>> chunks)
    {
        long chars = chunks().Sum(part => (long)part.Length);
        nint memory = GlobalAlloc(2, checked((nuint)(chars + 1) * 2)); // GMEM_MOVEABLE
        if (memory == 0) throw new Win32Exception();
        try
        {
            nint target = GlobalLock(memory);
            if (target == 0) throw new Win32Exception();
            try
            {
                foreach (string part in chunks())
                {
                    Marshal.Copy(part.ToCharArray(), 0, target, part.Length);
                    target += part.Length * 2;
                }
                Marshal.WriteInt16(target, 0);
            }
            finally { GlobalUnlock(memory); }
            if (!OpenClipboard(owner)) throw new Win32Exception();
            try
            {
                if (!EmptyClipboard() || SetClipboardData(13, memory) == 0) throw new Win32Exception();
                memory = 0; // Windows now owns the text.
            }
            finally { CloseClipboard(); }
        }
        finally { if (memory != 0) GlobalFree(memory); }
    }
}
