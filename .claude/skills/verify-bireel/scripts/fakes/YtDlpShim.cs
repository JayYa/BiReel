// Windows-only launcher compiled per run into <scratch>/bin/yt-dlp.exe. Node's execFile/spawn
// cannot run .cmd files without a shell, so the server needs a real .exe on PATH. This one runs
// "%BIREEL_VERIFY_NODE%" "%BIREEL_VERIFY_FAKE_YTDLP%" <args>, inheriting stdio, and forwards the exit code.
using System;
using System.Diagnostics;
using System.Text;

static class YtDlpShim
{
    static string Quote(string arg)
    {
        if (arg.Length > 0 && arg.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return arg;
        var sb = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in arg)
        {
            if (c == '\\') { slashes++; continue; }
            if (c == '"') { sb.Append('\\', slashes * 2 + 1); sb.Append('"'); }
            else { sb.Append('\\', slashes); sb.Append(c); }
            slashes = 0;
        }
        sb.Append('\\', slashes * 2);
        sb.Append('"');
        return sb.ToString();
    }

    static int Main(string[] args)
    {
        string node = Environment.GetEnvironmentVariable("BIREEL_VERIFY_NODE");
        string script = Environment.GetEnvironmentVariable("BIREEL_VERIFY_FAKE_YTDLP");
        if (string.IsNullOrEmpty(node) || string.IsNullOrEmpty(script))
        {
            Console.Error.WriteLine("ERROR: fake yt-dlp shim needs BIREEL_VERIFY_NODE and BIREEL_VERIFY_FAKE_YTDLP");
            return 2;
        }
        var cmd = new StringBuilder(Quote(script));
        foreach (string a in args) { cmd.Append(' '); cmd.Append(Quote(a)); }
        var psi = new ProcessStartInfo(node, cmd.ToString()) { UseShellExecute = false };
        using (var p = Process.Start(psi))
        {
            p.WaitForExit();
            return p.ExitCode;
        }
    }
}
