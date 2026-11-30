using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace ClaudeModManager;

sealed class MainForm : Form
{
    static readonly Color Bg = Color.FromArgb(0x14, 0x09, 0x10);

    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

    readonly WebView2 web = new() { DefaultBackgroundColor = Bg, Dock = DockStyle.Fill };

    public MainForm()
    {
        Text = "Blush";
        BackColor = Bg;
        ClientSize = new Size(1020, 700);
        MinimumSize = new Size(820, 580);
        StartPosition = FormStartPosition.CenterScreen;

        try
        {
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        }
        catch (Exception ex)
        {
            Backend.Note(ex);
        }

        Controls.Add(web);
        Backend.PickFolder = PickFolderAsync;
        Backend.WatchLive();
        Load += async (_, _) =>
        {
            try
            {
                await InitWeb();
            }
            catch (Exception ex)
            {
                Backend.Note(ex);
                Controls.Remove(web);
                Controls.Add(new Label
                {
                    Dock = DockStyle.Fill,
                    ForeColor = Color.FromArgb(0xFF, 0xF0, 0xF7),
                    Font = new Font("Segoe UI", 11),
                    TextAlign = ContentAlignment.MiddleCenter,
                    Text = "The manager's window needs Microsoft Edge WebView2, which didn't start:\n" + ex.Message +
                           "\n\nInstall the WebView2 Runtime from microsoft.com/edge/webview2 and open the manager again.",
                });
            }
        };
        RestoreWindow();
        FormClosing += OnClosing;
    }

    // Commands from the page still running in the backend, and how many of them change installs.
    int inflight;
    int changing;
    bool readyToClose;
    bool closing; // waiting for the last saves: further clicks on X wait too

    // Closing first asks if an install, repair or server install is still running (stopping it half way
    // can leave a mod half updated). Then it has the page send any option change still waiting (a typed
    // value included) and waits up to 3 seconds for the backend to write it.
    async void OnClosing(object? sender, FormClosingEventArgs e)
    {
        if (readyToClose || web.CoreWebView2 == null)
        {
            SaveWindow();
            SyncChannel.CloseAll();

            return;
        }

        e.Cancel = true;

        if (closing)
        {
            return; // already closing, as soon as the saves are written
        }

        if (Volatile.Read(ref changing) > 0 &&
            MessageBox.Show(this, "A task is still running (installing, repairing or updating a server). Closing now can leave it half done.\n\nClose anyway?",
                "Blush", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes)
        {
            return;
        }

        closing = true;

        try
        {
            await web.ExecuteScriptAsync("typeof flushSaves === 'function' && flushSaves()");
            var until = DateTime.UtcNow.AddSeconds(3);

            await Task.Delay(150); // let the flushed messages arrive

            while (Volatile.Read(ref inflight) > 0 && DateTime.UtcNow < until)
            {
                await Task.Delay(50);
            }
        }
        catch (Exception ex)
        {
            Backend.Note(ex);
        }

        readyToClose = true;
        Close();
    }

    static string WindowFile => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ClaudeModManager", "window.json");

    void RestoreWindow()
    {
        try
        {
            if (!File.Exists(WindowFile))
            {
                return;
            }

            var j = JsonNode.Parse(File.ReadAllText(WindowFile))!;
            var r = new Rectangle(j["x"]!.GetValue<int>(), j["y"]!.GetValue<int>(), j["w"]!.GetValue<int>(), j["h"]!.GetValue<int>());

            if (r.Width >= MinimumSize.Width && r.Height >= MinimumSize.Height && Screen.AllScreens.Any(sc => sc.WorkingArea.IntersectsWith(r)))
            {
                StartPosition = FormStartPosition.Manual;
                Bounds = r;
            }

            if (j["max"]?.GetValue<bool>() == true)
            {
                WindowState = FormWindowState.Maximized;
            }
        }
        catch
        {
        }
    }

    void SaveWindow()
    {
        try
        {
            var b = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            Directory.CreateDirectory(Path.GetDirectoryName(WindowFile)!);
            File.WriteAllText(WindowFile, new JsonObject { ["x"] = b.X, ["y"] = b.Y, ["w"] = b.Width, ["h"] = b.Height, ["max"] = WindowState == FormWindowState.Maximized }.ToJsonString());
        }
        catch
        {
        }
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        var dark = 1;
        DwmSetWindowAttribute(Handle, 20, ref dark, 4);
        var caption = 0x00100914;
        DwmSetWindowAttribute(Handle, 35, ref caption, 4);
    }

    async Task InitWeb()
    {
        // Gather the first screen's data while WebView2 starts, so the page opens already filled in.
        var init = Task.Run(async () =>
        {
            try { return (await Backend.Handle("quick", null)).ToJsonString(); }
            catch (Exception ex) { Backend.Note(ex); return "null"; }
        });
        var data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ClaudeModManager", "webview");
        var env = await CoreWebView2Environment.CreateAsync(null, data);
        await web.EnsureCoreWebView2Async(env);
        var s = web.CoreWebView2.Settings;
        s.AreDevToolsEnabled = false;
        s.AreDefaultContextMenusEnabled = false;
        s.IsStatusBarEnabled = false;
        s.IsZoomControlEnabled = false;
        web.CoreWebView2.WebMessageReceived += OnMessage;
        web.CoreWebView2.NewWindowRequested += (_, e) => e.Handled = true;
        var loaded = false;
        web.CoreWebView2.NavigationStarting += (_, e) =>
        {
            if (loaded || (!e.Uri.StartsWith("data:", StringComparison.OrdinalIgnoreCase) && e.Uri != "about:blank"))
            {
                e.Cancel = true;
            }
        };
        web.CoreWebView2.NavigationCompleted += (_, _) => loaded = true;

        using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("ui/index.html")!;
        using var reader = new StreamReader(stream, Encoding.UTF8);
        var html = await reader.ReadToEndAsync();
        var first = await init;
        var injected = System.Text.RegularExpressions.Regex.Replace(html, @"/\*__INIT__\*/\s*null", _ => first.Replace("<", "\\u003c"));
        web.CoreWebView2.NavigateToString(injected);
    }

    void OnMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        int id;
        string cmd;
        JsonNode? args;

        try
        {
            var msg = JsonNode.Parse(e.WebMessageAsJson)!;
            id = msg["id"]!.GetValue<int>();
            cmd = msg["cmd"]!.GetValue<string>();
            args = msg["args"];
        }
        catch (Exception ex)
        {
            // a malformed message from the page: note it and ignore it
            Backend.Note(ex);

            return;
        }

        Interlocked.Increment(ref inflight);
        var changes = Backend.IsChanging(cmd);

        if (changes)
        {
            Interlocked.Increment(ref changing);
        }

        _ = Task.Run(async () =>
        {
            JsonNode result;

            try
            {
                result = await Backend.Handle(cmd, args);
            }
            catch (Exception ex)
            {
                result = new JsonObject { ["ok"] = false, ["message"] = ex.Message };
            }
            finally
            {
                Interlocked.Decrement(ref inflight);

                if (changes)
                {
                    Interlocked.Decrement(ref changing);
                }
            }

            var reply = new JsonObject { ["id"] = id, ["result"] = result }.ToJsonString();
            // the window may have closed while the command ran
            if (IsDisposed || !IsHandleCreated)
            {
                return;
            }

            try
            {
                BeginInvoke(() =>
                {
                    if (!IsDisposed && web.CoreWebView2 != null)
                    {
                        web.CoreWebView2.PostWebMessageAsJson(reply);
                    }
                });
            }
            catch (Exception ex) when (ex is InvalidOperationException or ObjectDisposedException)
            {
                // closed between the check and the call: nothing to show it in
            }
        });
    }

    Task<string?> PickFolderAsync()
    {
        var tcs = new TaskCompletionSource<string?>();

        BeginInvoke(() =>
        {
            // Always complete the task, or the backend would wait forever with its lock held.
            try
            {
                using var dlg = new FolderBrowserDialog { Description = "Choose a mod folder (it must contain .claude-plugin/plugin.json)", UseDescriptionForTitle = true };
                tcs.TrySetResult(dlg.ShowDialog(this) == DialogResult.OK ? dlg.SelectedPath : null);
            }
            catch (Exception ex)
            {
                Backend.Note(ex);
                tcs.TrySetResult(null);
            }
        });

        return tcs.Task;
    }
}
