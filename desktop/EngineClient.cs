using System.Diagnostics;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;

namespace Moji;

/// <summary>One ordered request stream owns the currently open document.</summary>
internal sealed class EngineClient : IDisposable
{
    private readonly Process process;
    private static readonly JsonSerializerOptions WireOptions = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
    private readonly object gate = new();
    private bool disposed;

    public EngineClient()
    {
        var utf8 = new UTF8Encoding(false);
        process = Process.Start(new ProcessStartInfo
        {
            FileName = Path.Combine(AppContext.BaseDirectory, "engine.exe"),
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            StandardInputEncoding = utf8,
            StandardOutputEncoding = utf8
        }) ?? throw new IOException("无法启动文件引擎。");
    }

    public JsonElement Call(object request)
    {
        lock (gate)
        {
            ObjectDisposedException.ThrowIf(disposed, this);
            process.StandardInput.WriteLine(JsonSerializer.Serialize(request, WireOptions));
            var line = process.StandardOutput.ReadLine() ?? throw new IOException("文件引擎已停止响应。");
            using var response = JsonDocument.Parse(line);
            var data = response.RootElement;
            if (!data.GetProperty("ok").GetBoolean())
                throw new IOException(data.GetProperty("error").GetString());
            return data.Clone();
        }
    }

    public void Dispose()
    {
        lock (gate)
        {
            if (disposed) return;
            disposed = true;
            try
            {
                process.StandardInput.Close();
                if (!process.WaitForExit(1500)) process.Kill();
            }
            finally { process.Dispose(); }
        }
    }
}
