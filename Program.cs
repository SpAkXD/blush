using System.Runtime.InteropServices;
using System.Text.Json.Nodes;

namespace ClaudeModManager;

static class Program
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr FindWindow(string? cls, string title);

    [DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr hwnd, int cmd);

    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr hwnd);

    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length >= 3 && args[0] == "--cli")
        {
            JsonNode result;

            try
            {
                var json = string.IsNullOrWhiteSpace(args[2]) || args[2] == "-" ? null : JsonNode.Parse(args[2]);
                result = Backend.Handle(args[1], json).GetAwaiter().GetResult();
            }
            catch (Exception ex)
            {
                result = new JsonObject { ["ok"] = false, ["message"] = "Bad input: " + ex.Message };
            }

            File.WriteAllText(args.Length > 3 ? args[3] : "cli-out.json", result.ToJsonString());

            return 0;
        }

        using var mutex = new Mutex(true, "ClaudeModManager.SingleInstance", out var isNew);

        if (!isNew)
        {
            // already open: show that window instead of starting a second one
            var hwnd = FindWindow(null, "Blush");

            if (hwnd != IntPtr.Zero)
            {
                ShowWindow(hwnd, 9); // SW_RESTORE
                SetForegroundWindow(hwnd);
            }

            return 0;
        }

        ApplicationConfiguration.Initialize();
        Application.Run(new MainForm());

        return 0;
    }
}
