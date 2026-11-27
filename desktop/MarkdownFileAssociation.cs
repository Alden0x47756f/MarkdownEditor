using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32;

namespace Moji;

internal sealed partial class AppSettings
{
    public string MarkdownAssociationChoice { get; set; } = "";
}

internal static class MarkdownFileAssociation
{
    const string AppName = Program.ProductName;
    internal const string ProgId = "MarkdownEditor.Markdown";
    const string Classes = @"Software\Classes\";
    const string Capabilities = @"Software\MarkdownEditor\Capabilities";
    internal static bool Disabled => Environment.GetEnvironmentVariable("MARKDOWNEDITOR_DISABLE_SHELL_INTEGRATION") == "1";

    static string Executable
    {
        get
        {
            string exe = Environment.ProcessPath ?? Application.ExecutablePath;
            return Path.GetFileName(exe).Equals("dotnet.exe", StringComparison.OrdinalIgnoreCase)
                ? Path.Combine(AppContext.BaseDirectory, AppName + ".exe") : exe;
        }
    }

    internal static bool IsShellError(Exception e) =>
        e is Win32Exception or IOException or UnauthorizedAccessException or SecurityException or InvalidOperationException;

    public static void RegisterForCurrentUser()
    {
        if (Disabled)
            throw new InvalidOperationException("当前环境已停用 Windows 文件关联。");
        string exe = Executable;
        if (!File.Exists(exe)) throw new FileNotFoundException("找不到 MarkdownEditor.exe。", exe);
        if (Register(Registry.CurrentUser, exe))
            SHChangeNotify(0x08000000 /* SHCNE_ASSOCCHANGED */, 0, IntPtr.Zero, IntPtr.Zero);
    }

    static string DocumentIcon(string exe)
    {
        using var artwork = typeof(Program).Assembly.GetManifestResourceStream(typeof(Program), AppName + ".ico");
        if (artwork is null) return exe;
        string hash = Convert.ToHexString(SHA256.HashData(artwork))[..16];
        string path = Path.Combine(Path.GetDirectoryName(exe)!, "icons", $"md-{hash}.ico");
        return File.Exists(path) ? path : exe;
    }

    // The root is HKCU in the app. Registration only advertises a handler and can be
    // repeated after the portable directory moves without touching the chosen handler.
    internal static bool Register(RegistryKey root, string executable)
    {
        string exe = Path.GetFullPath(executable);
        string command = $"\"{exe}\" \"%1\"";
        string icon = $"\"{DocumentIcon(exe)}\",0";
        string handler = Classes + ProgId;
        string application = Classes + @"Applications\" + Path.GetFileName(exe);
        bool changed = false;
        void Write(string path, string name, string value)
        {
            using var key = root.CreateSubKey(path);
            if (key.GetValue(name) is string old && old == value) return;
            key.SetValue(name, value, RegistryValueKind.String);
            changed = true;
        }

        Write(handler, "", "Markdown 文档");
        Write(handler + @"\DefaultIcon", "", icon);
        Write(handler + @"\shell\open\command", "", command);
        Write(application, "FriendlyAppName", AppName);
        Write(application + @"\DefaultIcon", "", icon);
        Write(application + @"\SupportedTypes", ".md", "");
        Write(application + @"\shell\open\command", "", command);
        Write(Capabilities, "ApplicationName", AppName);
        Write(Capabilities, "ApplicationDescription", "阅读和编辑 Markdown 文档");
        Write(Capabilities, "ApplicationIcon", icon);
        Write(Capabilities + @"\FileAssociations", ".md", ProgId);
        Write(@"Software\RegisteredApplications", AppName, Capabilities);
        using var candidates = root.CreateSubKey(Classes + @".md\OpenWithProgids");
        if (!candidates.GetValueNames().Contains(ProgId, StringComparer.OrdinalIgnoreCase))
        {
            candidates.SetValue(ProgId, Array.Empty<byte>(), RegistryValueKind.None);
            changed = true;
        }
        return changed;
    }

    public static bool IsCurrentDefault()
    {
        // Query the effective open command through the shell. A user may have
        // selected the executable through "Browse", independently of our ProgID.
        uint length = 0;
        const int executable = 2; // ASSOCSTR_EXECUTABLE
        AssocQueryString(0, executable, ".md", "open", null, ref length);
        if (length == 0 || length > 32768) return false;
        var result = new StringBuilder((int)length);
        return AssocQueryString(0, executable, ".md", "open", result, ref length) == 0
            && string.Equals(result.ToString(), Executable, StringComparison.OrdinalIgnoreCase);
    }

    public static void OpenDefaultApps()
    {
        string uri = "ms-settings:defaultapps";
        if (OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22000))
            uri += "?registeredAppUser=" + Uri.EscapeDataString(AppName);
        using var process = Process.Start(new ProcessStartInfo(uri) { UseShellExecute = true });
    }

    internal static bool ShouldOffer(string? choice) => choice is null or "" or "deferred";

    internal static void Offer(AppSettings settings, bool alreadyDefault, Func<DialogResult> ask, Action requestDefault)
    {
        if (!ShouldOffer(settings.MarkdownAssociationChoice)) return;
        if (alreadyDefault) settings.MarkdownAssociationChoice = "already-default";
        else
        {
            switch (ask())
            {
                case DialogResult.Yes:
                    requestDefault();
                    settings.MarkdownAssociationChoice = "requested";
                    break;
                case DialogResult.No:
                    settings.MarkdownAssociationChoice = "declined";
                    break;
                default:
                    settings.MarkdownAssociationChoice = "deferred";
                    break;
            }
        }
        settings.Write();
    }

    [DllImport("shell32.dll")]
    static extern void SHChangeNotify(int eventId, uint flags, IntPtr item1, IntPtr item2);

    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
    static extern int AssocQueryString(uint flags, int association, string extension, string verb,
        StringBuilder? result, ref uint length);
}
