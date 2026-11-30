using System.Diagnostics;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace ClaudeModManager;

static partial class Backend
{
    const string Market = "pinkmods";
    static readonly string? TestHome = Environment.GetEnvironmentVariable("CMM_HOME");
    static readonly string Home = TestHome ?? Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
    // Claude Code's own folder: CLAUDE_CONFIG_DIR when set (the mods look there first too), else ~/.claude.
    static readonly string ClaudeDir = TestHome != null
        ? Path.Combine(TestHome, ".claude")
        : Environment.GetEnvironmentVariable("CLAUDE_CONFIG_DIR") is { Length: > 0 } cfgDir ? cfgDir : Path.Combine(Home, ".claude");
    public static readonly string Root = Path.Combine(ClaudeDir, "my-mods", Market);
    static string StatePath => Path.Combine(ClaudeDir, "my-mods", "manager", "state.json");
    static readonly string[] Builtins = { "pink-composer", "u", "guard", "turn-timer", "alerts", "context", "ledger", "workbench" };
    static readonly Regex NameRx = new("^(?!(?:custom|live|manager)$)[a-z][a-z0-9-]{0,40}$");
    static readonly SemaphoreSlim Gate = new(1, 1);
    static readonly JsonSerializerOptions Pretty = new() { WriteIndented = true };

    public static Func<Task<string?>>? PickFolder;

    public static async Task<JsonNode> Handle(string cmd, JsonNode? a)
    {
        // Local, instant commands never wait behind a slow install.
        if (cmd is "quick" or "getOptions" or "setOptions" or "applyTheme" or "ackRestart" or "serverAuto" or "servers" or "waveScript"
            or "terminalGet" or "terminalTheme" or "terminalStatus" or "terminalSpinner"
            or "features" or "projectThemes" or "getProjectThemes" or "calm" or "pickFolder")
        {
            try
            {
                return cmd switch
                {
                    "terminalGet" => TerminalGet(),
                    "terminalTheme" => TerminalTheme(a),
                    "terminalStatus" => TerminalStatus(a),
                    "terminalSpinner" => TerminalSpinner(a),
                    "features" => Features(),
                    "projectThemes" => await ProjectThemes(a),
                    "getProjectThemes" => GetProjectThemes(),
                    "calm" => await Calm(a),
                    "pickFolder" => new JsonObject { ["ok"] = true, ["path"] = PickFolder == null ? null : await PickFolder() },
                    "quick" => Quick(),
                    "getOptions" => GetOptions(),
                    "setOptions" => await SetOptions(Str(a, "name"), a?["options"]),
                    "applyTheme" => await ApplyTheme(a!),
                    "ackRestart" => AckRestart(),
                    "serverAuto" => ServerAuto(Str(a, "host"), Bool(a, "on")),
                    "waveScript" => WaveScript(),
                    _ => await Servers(),
                };
            }
            catch (Exception ex)
            {
                return Fail(ex.Message);
            }
        }

        // the lock shared with other copies first (only install-changing commands take it), then this
        // copy's own gate: a status check here never waits behind another copy's install
        using var crossLock = await AcquireCross(cmd);

        if (ReferenceEquals(crossLock, StillBusy))
        {
            return Fail("Another copy of Blush has been installing for 5 minutes and isn't done. Try again when it finishes.");
        }

        await Gate.WaitAsync();

        try
        {
            return cmd switch
            {
                "status" => await Status(),
                "modAll" => await ModAll(a),
                "toggle" => await Toggle(Str(a, "name"), Bool(a, "enabled")),
                "install" => await InstallBuiltin(Str(a, "name")),
                "uninstall" => await Uninstall(Str(a, "name")),
                "serverStatus" => await ServerStatus(Str(a, "host")),
                "serverInstall" => await ServerInstall(Str(a, "host")),
                "serverSync" => await ServerSync(Str(a, "host")),
                "browse" => await Browse(),
                "installPlugin" => await InstallPlugin(Str(a, "pluginId")),
                "addFolder" => await AddFolder(),
                "newStatusMod" => await NewStatusMod(Str(a, "name"), Str(a, "text")),
                "removeCustom" => await RemoveCustom(Str(a, "name")),
                "addMarketplace" => await AddMarketplace(Str(a, "source")),
                "openFolder" => OpenFolder(),
                "launchClaude" => LaunchClaude(),
                "doctor" => await Doctor(Bool(a, "deep")),
                "repair" => await Repair(),
                "setFeature" => await SetFeature(a),
                _ => Fail("Unknown command: " + cmd),
            };
        }
        catch (Exception ex)
        {
            return Fail(ex.Message);
        }
        finally
        {
            Gate.Release();
        }
    }

    // Commands that change installs: the window and a --cli run never do these at the same time.
    // Returned when another copy held the install lock for the whole wait: the command is refused, not run alongside.
    static readonly IDisposable StillBusy = new NoLock();

    sealed class NoLock : IDisposable
    {
        public void Dispose()
        {
        }
    }

    public static bool IsChanging(string cmd) => Changing.Contains(cmd);

    static readonly HashSet<string> Changing = new() { "modAll", "toggle", "install", "uninstall", "installPlugin", "addFolder", "newStatusMod", "removeCustom", "addMarketplace", "serverInstall", "repair", "setFeature" };

    // The install lock shared across copies of the manager, as an exclusive lock file. Windows releases
    // it when the holder's handle closes, including when that process crashes or is killed, so a dead
    // copy never blocks the others. Only install-changing commands take it (status and checks don't),
    // and it never throws: if the lock can't be made at all, the command goes ahead without it.
    static async Task<IDisposable?> AcquireCross(string cmd)
    {
        if (!Changing.Contains(cmd))
        {
            return null;
        }

        string path;

        try
        {
            var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ClaudeModManager");
            Directory.CreateDirectory(dir);
            path = Path.Combine(dir, "install.lock");
        }
        catch (Exception ex)
        {
            Note(ex);

            return null;
        }

        var until = DateTime.UtcNow.AddMinutes(5);

        while (true)
        {
            try
            {
                return new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None, 1, FileOptions.DeleteOnClose);
            }
            catch (IOException)
            {
                // another copy is installing: wait for it, but not forever
                if (DateTime.UtcNow >= until)
                {
                    return StillBusy;
                }

                await Task.Delay(250);
            }
            catch (Exception ex)
            {
                // something else (rights, a stuck file): go ahead rather than hang
                Note(ex);

                return null;
            }
        }
    }

    static string Str(JsonNode? n, string key) => n?[key]?.GetValue<string>() ?? "";
    static bool Bool(JsonNode? n, string key) => n?[key]?.GetValue<bool>() ?? false;

    static JsonNode Ok(string msg, string? log = null) =>
        new JsonObject { ["ok"] = true, ["message"] = msg, ["log"] = log ?? "" };

    static JsonNode Fail(string msg, string? log = null) =>
        new JsonObject { ["ok"] = false, ["message"] = msg, ["log"] = log ?? "" };

    // ---------- process helpers ----------

    static string? FindExe(string name)
    {
        var dirs = (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries);
        var extra = new[] { Path.Combine(Home, ".local", "bin"), @"C:\Program Files\nodejs" };

        // Linux and macOS programs have no extension (the terminal version runs there too).
        foreach (var ext in OperatingSystem.IsWindows() ? new[] { ".exe", ".cmd" } : new[] { "" })
        {
            foreach (var d in dirs.Concat(extra))
            {
                var p = Path.Combine(d.Trim('"'), name + ext);

                if (File.Exists(p))
                {
                    return p;
                }
            }
        }

        return null;
    }

    static async Task<(int Code, string Out)> Run(string exe, IEnumerable<string> args, int timeoutMs = 180000, string? cwd = null, string? stdin = null)
    {
        var psi = new ProcessStartInfo
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
            WorkingDirectory = cwd ?? Home,
            RedirectStandardInput = stdin != null,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };

        if (exe.EndsWith(".cmd", StringComparison.OrdinalIgnoreCase))
        {
            if (args.Any(x => x.IndexOfAny(new[] { '"', '&', '|', '<', '>', '^', '%' }) >= 0))
            {
                throw new Exception("That value has characters that aren't allowed here.");
            }

            psi.FileName = "cmd.exe";
            psi.ArgumentList.Add("/c");
            psi.ArgumentList.Add(exe);
        }
        else
        {
            psi.FileName = exe;
        }

        foreach (var x in args)
        {
            psi.ArgumentList.Add(x);
        }

        psi.Environment["NO_COLOR"] = "1";

        if (TestHome != null)
        {
            psi.Environment["USERPROFILE"] = TestHome;
            psi.Environment["HOME"] = TestHome;
        }

        using var p = Process.Start(psi)!;

        if (stdin != null)
        {
            await p.StandardInput.WriteAsync(stdin);
            p.StandardInput.Close();
        }

        var o = p.StandardOutput.ReadToEndAsync();
        var e = p.StandardError.ReadToEndAsync();
        var done = await Task.WhenAny(p.WaitForExitAsync(), Task.Delay(timeoutMs));

        if (!p.HasExited)
        {
            try { p.Kill(true); } catch (Exception noteEx) { Note(noteEx); }

            return (-1, "Timed out after " + timeoutMs / 1000 + "s");
        }

        _ = done;
        var text = (await o + "\n" + await e).Trim();

        return (p.ExitCode, Regex.Replace(text, @"\x1b\[[0-9;]*m", ""));
    }

    static async Task<(int Code, string Out)> Claude(params string[] args)
    {
        var exe = Engine() ?? throw new Exception("Claude Code was not found. Open the Claude desktop app's Code tab once, or install Claude Code.");

        return await Run(exe, args);
    }

    // ---------- status ----------

    static string? ClaudeAppDir()
    {
        var baseDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AnthropicClaude");

        if (!Directory.Exists(baseDir))
        {
            return null;
        }

        return Directory.GetDirectories(baseDir, "app-*")
            .OrderByDescending(d => Version.TryParse(Path.GetFileName(d)["app-".Length..], out var v) ? v : new Version(0, 0))
            .FirstOrDefault();
    }

    static async Task<JsonNode> Status()
    {
        var cli = Engine();
        var node = FindExe("node");
        string? cliVersion = null;
        var versionTask = cli == null ? null : Run(cli, new[] { "--version" }, 20000);
        var listTask = cli == null ? null : Run(cli, new[] { "plugin", "list", "--json" }, 40000);

        if (versionTask != null)
        {
            var (_, v) = await versionTask;
            cliVersion = v.Split('\n')[0].Trim();
        }

        var appDir = ClaudeAppDir();
        var running = Process.GetProcessesByName("claude").Length > 0;
        var installed = new Dictionary<string, JsonNode>();

        if (listTask != null)
        {
            var (code, json) = await listTask;

            if (code == 0)
            {
                try
                {
                    foreach (var p in JsonNode.Parse(json)!.AsArray())
                    {
                        installed[p!["id"]!.GetValue<string>()] = p!;
                    }
                }
                catch (Exception noteEx) { Note(noteEx); }
            }
        }

        var catalog = new JsonArray();
        var mp = Path.Combine(Root, ".claude-plugin", "marketplace.json");

        if (File.Exists(mp))
        {
            var plugins = JsonNode.Parse(File.ReadAllText(mp))?["plugins"]?.AsArray() ?? new JsonArray();

            foreach (var p in plugins)
            {
                var name = p!["name"]!.GetValue<string>();
                var src = p["source"]?.GetValue<string>() ?? "";
                var id = name + "@" + Market;
                installed.TryGetValue(id, out var inst);

                var bundledVersion = BundledVersion(src);

                catalog.Add(new JsonObject
                {
                    ["bundled"] = bundledVersion,
                    ["restart"] = RestartPending(name),
                    ["name"] = name,
                    ["id"] = id,
                    ["description"] = p["description"]?.GetValue<string>() ?? "",
                    ["custom"] = src.StartsWith("./custom/"),
                    ["featureMod"] = FeatureMods.Contains(name),
                    ["installed"] = inst != null,
                    ["enabled"] = inst?["enabled"]?.GetValue<bool>() ?? false,
                    ["version"] = inst?["version"]?.GetValue<string>(),
                });
            }
        }

        var others = new JsonArray();

        foreach (var (id, p) in installed)
        {
            if (!id.EndsWith("@" + Market))
            {
                others.Add(new JsonObject { ["id"] = id, ["enabled"] = p["enabled"]?.GetValue<bool>() ?? false });
            }
        }

        JsonNode? theme = ReadState()["theme"]?.DeepClone();

        return new JsonObject
        {
            ["ok"] = true,
            ["claudeApp"] = appDir == null ? null : Path.GetFileName(appDir),
            ["claudeRunning"] = running,
            ["cli"] = cliVersion,
            ["node"] = node != null,
            ["catalog"] = catalog,
            ["others"] = others,
            ["theme"] = theme,
            ["options"] = GetOptions()["options"]?.DeepClone(),
            ["restartAny"] = AnyRestartPending(),
            ["root"] = Root,
        };
    }

    // ---------- bundled mods ----------

    static readonly object ExtractLock = new();

    static void ExtractBuiltins(bool force = false)
    {
        lock (ExtractLock)
        {
            ExtractBuiltinsLocked(force);
        }
    }

    static void ExtractBuiltinsLocked(bool force)
    {
        var asm = Assembly.GetExecutingAssembly();
        Directory.CreateDirectory(Root);

        // A mod folder already holding a NEWER version (written by a newer manager) is left whole: an older
        // manager must not put its older hook files under the newer manifest.
        var newerOnDisk = new HashSet<string>();

        if (!force)
        {
            foreach (var b in Builtins)
            {
                var pj = Path.Combine(Root, b, ".claude-plugin", "plugin.json");

                if (File.Exists(pj) && VersionOf(pj) > EmbeddedVersion(b))
                {
                    newerOnDisk.Add(b);
                }
            }
        }

        foreach (var res in asm.GetManifestResourceNames().Where(n => n.StartsWith("mods/")))
        {
            var rel = res["mods/".Length..].Replace('\\', '/');

            if (newerOnDisk.Contains(rel.Split('/')[0]))
            {
                continue;
            }

            var dest = Path.Combine(Root, rel.Replace('/', Path.DirectorySeparatorChar));
            var isCfg = rel == "pink-composer/hooks/cfg.js" || rel == "pink-composer/hooks/theme.js";
            var isManifest = rel.EndsWith(".claude-plugin/plugin.json");

            if (isCfg && File.Exists(dest))
            {
                continue;
            }

            Directory.CreateDirectory(Path.GetDirectoryName(dest)!);
            using var s = asm.GetManifestResourceStream(res)!;
            using var ms = new MemoryStream();
            s.CopyTo(ms);

            if (!force && isManifest && File.Exists(dest) && VersionOf(dest) >= VersionOfBytes(ms.ToArray()))
            {
                continue;
            }

            var bytes = ms.ToArray();

            if (File.Exists(dest) && File.ReadAllBytes(dest).AsSpan().SequenceEqual(bytes))
            {
                continue;
            }

            var tmp = dest + "." + Guid.NewGuid().ToString("N")[..8] + ".tmp";
            File.WriteAllBytes(tmp, bytes);
            File.Move(tmp, dest, true);
        }

        // Mods used to import a shared hooks/live.ts; the reader now sits inside each mod's own
        // file (older Claude Code refused the import). The leftover copy goes.
        foreach (var b in Builtins.Where(b => !newerOnDisk.Contains(b)))
        {
            var leftover = Path.Combine(Root, b, "hooks", "live.ts");

            if (File.Exists(leftover) && asm.GetManifestResourceNames().All(n => n.Replace('\\', '/') != "mods/" + b + "/hooks/live.ts"))
            {
                try { File.Delete(leftover); } catch (Exception ex) { Note(ex); }
            }
        }

        WriteMarketplace();
    }

    static Version VersionOfBytes(byte[] b)
    {
        try
        {
            var v = JsonNode.Parse(Encoding.UTF8.GetString(b))?["version"]?.GetValue<string>();

            return Version.TryParse(v, out var r) ? r : new Version(0, 0);
        }
        catch { return new Version(0, 0); }
    }

    static Version VersionOf(string path) => VersionOfBytes(File.ReadAllBytes(path));

    static void WriteMarketplace()
    {
        var plugins = new JsonArray();

        foreach (var name in Builtins.Where(n => File.Exists(Path.Combine(Root, n, ".claude-plugin", "plugin.json"))))
        {
            var pj = JsonNode.Parse(File.ReadAllText(Path.Combine(Root, name, ".claude-plugin", "plugin.json")))!;
            plugins.Add(new JsonObject { ["name"] = name, ["source"] = "./" + name, ["description"] = pj["description"]?.GetValue<string>() ?? "" });
        }

        var custom = Path.Combine(Root, "custom");

        if (Directory.Exists(custom))
        {
            foreach (var dir in Directory.GetDirectories(custom).Where(d => !Path.GetFileName(d).StartsWith('.')))
            {
                var pjPath = Path.Combine(dir, ".claude-plugin", "plugin.json");

                if (!File.Exists(pjPath))
                {
                    continue;
                }

                var pj = JsonNode.Parse(File.ReadAllText(pjPath))!;
                var name = pj["name"]?.GetValue<string>() ?? Path.GetFileName(dir);
                plugins.Add(new JsonObject { ["name"] = name, ["source"] = "./custom/" + Path.GetFileName(dir), ["description"] = pj["description"]?.GetValue<string>() ?? "" });
            }
        }

        var doc = new JsonObject
        {
            ["name"] = Market,
            ["owner"] = new JsonObject { ["name"] = "local" },
            ["description"] = "Mods managed by Blush",
            ["plugins"] = plugins,
        };

        Directory.CreateDirectory(Path.Combine(Root, ".claude-plugin"));
        var target = Path.Combine(Root, ".claude-plugin", "marketplace.json");
        var tmp = target + "." + Guid.NewGuid().ToString("N")[..8] + ".tmp";
        File.WriteAllText(tmp, doc.ToJsonString(Pretty));
        File.Move(tmp, target, true);
    }

    static async Task EnsureMarketplace(StringBuilder log)
    {
        ExtractBuiltins();
        var (_, list) = await Claude("plugin", "marketplace", "list", "--json");
        var has = false;

        try
        {
            has = JsonNode.Parse(list)!.AsArray().Any(m => m!["name"]?.GetValue<string>() == Market);
        }
        catch (Exception noteEx) { Note(noteEx); }

        if (!has)
        {
            var (_, o) = await Claude("plugin", "marketplace", "add", Root);
            log.AppendLine(o);
        }
        else
        {
            var (_, o) = await Claude("plugin", "marketplace", "update", Market);
            log.AppendLine(o);
        }
    }

    static async Task<JsonNode> ModAll(JsonNode? a)
    {
        var log = new StringBuilder();
        await EnsureMarketplace(log);
        var names = a?["names"]?.AsArray().Select(n => n!.GetValue<string>()).ToList() ?? CoreMods.ToList();
        var done = new List<string>();

        foreach (var name in names)
        {
            if (!NameRx.IsMatch(name))
            {
                continue;
            }

            var r = await EnsureInstalled(name, log);

            if (r)
            {
                done.Add(name);
            }
        }

        return Ok($"Modded: {string.Join(", ", done)}. Start a new Claude Code session to see it.", log.ToString());
    }

    // Installs or updates a mod. enable: also switch it on if it is off (false keeps the user's choice).
    static async Task<bool> EnsureInstalled(string name, StringBuilder log, bool enable = true)
    {
        var id = name + "@" + Market;
        var (_, json) = await Claude("plugin", "list", "--json");
        JsonNode? inst = null;

        try
        {
            inst = JsonNode.Parse(json)!.AsArray().FirstOrDefault(p => p!["id"]!.GetValue<string>() == id);
        }
        catch (Exception noteEx) { Note(noteEx); }

        if (inst == null)
        {
            var (c, o) = await Claude("plugin", "install", id, "--scope", "user");
            log.AppendLine(o);

            if (c == 0)
            {
                RecordChange(name);
            }

            return c == 0;
        }

        var before = inst["version"]?.GetValue<string>() ?? "";
        var (c2, o2) = await Claude("plugin", "update", id);
        log.AppendLine(o2);

        // Only a real change needs a new session: compare the version sessions had with the one on disk now.
        var now = BundledVersion(name.Length > 0 && Directory.Exists(Path.Combine(Root, name)) ? "./" + name : "./custom/" + name);

        if (c2 == 0 && now != "" && now != before)
        {
            RecordChange(name);
        }

        if (enable && !(inst["enabled"]?.GetValue<bool>() ?? false))
        {
            RecordChange(name);
            var (_, o3) = await Claude("plugin", "enable", id, "--scope", "user");
            log.AppendLine(o3);
        }

        return c2 == 0;
    }

    static async Task<JsonNode> InstallBuiltin(string name)
    {
        if (!NameRx.IsMatch(name))
        {
            return Fail("Invalid mod name.");
        }

        var log = new StringBuilder();
        await EnsureMarketplace(log);
        var ok = await EnsureInstalled(name, log);

        return ok ? Ok($"{name} installed. Start a new session to load it.", log.ToString()) : Fail($"Could not install {name}.", log.ToString());
    }

    static async Task<JsonNode> Uninstall(string name)
    {
        if (!NameRx.IsMatch(name))
        {
            return Fail("Invalid mod name.");
        }

        var (c, o) = await Claude("plugin", "uninstall", name + "@" + Market, "--scope", "user");

        if (c == 0)
        {
            RecordChange(name);
        }

        return c == 0 ? Ok($"{name} removed.", o) : Fail($"Could not remove {name}.", o);
    }

    static async Task<JsonNode> Toggle(string name, bool enabled)
    {
        if (!NameRx.IsMatch(name))
        {
            return Fail("Invalid mod name.");
        }

        var (c, o) = await Claude("plugin", enabled ? "enable" : "disable", name + "@" + Market, "--scope", "user");

        if (c == 0)
        {
            RecordChange(name);
        }

        return c == 0 ? Ok($"{name} {(enabled ? "enabled" : "disabled")}. Applies to new sessions.", o) : Fail($"Could not change {name}.", o);
    }

    // ---------- browse and add ----------

    static async Task<JsonNode> Browse()
    {
        var (c, o) = await Claude("plugin", "list", "--available", "--json");

        if (c != 0)
        {
            return Fail("Could not list plugins.", o);
        }

        var arr = new JsonArray();
        var doc = JsonNode.Parse(o)!;
        var installed = doc["installed"]?.AsArray().Select(p => p!["id"]!.GetValue<string>()).ToHashSet() ?? new HashSet<string>();

        foreach (var p in doc["available"]?.AsArray() ?? new JsonArray())
        {
            var id = p!["pluginId"]!.GetValue<string>();

            if (id.EndsWith("@" + Market))
            {
                continue;
            }

            arr.Add(new JsonObject
            {
                ["id"] = id,
                ["name"] = p["name"]?.GetValue<string>(),
                ["description"] = p["description"]?.GetValue<string>() ?? "",
                ["market"] = p["marketplaceName"]?.GetValue<string>(),
                ["count"] = p["installCount"]?.GetValue<int>() ?? 0,
                ["installed"] = installed.Contains(id),
            });
        }

        return new JsonObject { ["ok"] = true, ["items"] = arr };
    }

    static readonly Regex PluginIdRx = new(@"^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+$");

    static async Task<JsonNode> InstallPlugin(string id)
    {
        if (!PluginIdRx.IsMatch(id))
        {
            return Fail("Invalid plugin id.");
        }

        var (c, o) = await Claude("plugin", "install", id, "--scope", "user");

        return c == 0 ? Ok($"{id} installed.", o) : Fail($"Could not install {id}.", o);
    }

    static async Task<JsonNode> AddMarketplace(string source)
    {
        source = source.Trim();

        if (source.Length == 0 || source.StartsWith('-') || source.Length > 300)
        {
            return Fail("Enter a GitHub repo like owner/repo, a git URL, or a folder path.");
        }

        var (c, o) = await Claude("plugin", "marketplace", "add", source);

        return c == 0 ? Ok("Marketplace added. Open Browse to see its mods.", o) : Fail("Could not add that marketplace.", o);
    }

    static async Task<JsonNode> AddFolder()
    {
        var picked = PickFolder == null ? null : await PickFolder();

        if (picked == null)
        {
            return Fail("No folder chosen.");
        }

        var pjPath = Path.Combine(picked, ".claude-plugin", "plugin.json");

        if (!File.Exists(pjPath))
        {
            return Fail("That folder has no .claude-plugin/plugin.json, so it isn't a mod.");
        }

        var pj = JsonNode.Parse(File.ReadAllText(pjPath))!;
        var name = pj["name"]?.GetValue<string>() ?? "";

        if (!NameRx.IsMatch(name) || Builtins.Contains(name))
        {
            return Fail("The mod's name must be lowercase letters, digits and dashes, and not clash with a bundled mod.");
        }

        var dest = Path.Combine(Root, "custom", name);
        var full = Path.GetFullPath(picked).TrimEnd(Path.DirectorySeparatorChar);

        if (string.Equals(full, Path.GetFullPath(dest).TrimEnd(Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase))
        {
            return Fail("That folder is already the installed copy. Pick the folder where you edit the mod.");
        }

        // Copy and validate in a staging folder first: the installed copy is only replaced by a good one.
        var stage = Path.Combine(Root, "custom", "." + name + ".new");
        var log = new StringBuilder();

        var aside = Path.Combine(Root, "custom", "." + name + ".old");

        try
        {
            if (Directory.Exists(stage))
            {
                Directory.Delete(stage, true);
            }

            CopyDir(picked, stage);
            var (vc, vo) = await Claude("plugin", "validate", stage);
            log.AppendLine(vo);

            if (vc != 0)
            {
                return Fail("That mod didn't pass validation, so nothing was changed.", log.ToString());
            }

            if (Directory.Exists(aside))
            {
                Directory.Delete(aside, true);
            }

            if (Directory.Exists(dest))
            {
                Directory.Move(dest, aside);
            }

            Directory.Move(stage, dest);
        }
        catch
        {
            // put the installed copy back as it was
            if (Directory.Exists(aside) && !Directory.Exists(dest))
            {
                Directory.Move(aside, dest);
            }

            throw;
        }
        finally
        {
            // the staging copy never outlives this call, whatever happened
            if (Directory.Exists(stage))
            {
                try { Directory.Delete(stage, true); } catch (Exception noteEx) { Note(noteEx); }
            }
        }

        if (Directory.Exists(aside))
        {
            try { Directory.Delete(aside, true); } catch (Exception noteEx) { Note(noteEx); }
        }

        await EnsureMarketplace(log);

        var ok = await EnsureInstalled(name, log);

        return ok ? Ok($"{name} added and installed.", log.ToString()) : Fail($"{name} was copied but installing failed.", log.ToString());
    }

    static void CopyDir(string src, string dest)
    {
        Directory.CreateDirectory(dest);

        foreach (var f in Directory.GetFiles(src))
        {
            // a linked file could point anywhere (an SSH key, say): mods are copied without links
            if (new FileInfo(f).Attributes.HasFlag(FileAttributes.ReparsePoint))
            {
                continue;
            }

            File.Copy(f, Path.Combine(dest, Path.GetFileName(f)), true);
        }

        foreach (var d in Directory.GetDirectories(src))
        {
            var n = Path.GetFileName(d);

            if (n is ".git" or "node_modules" || new DirectoryInfo(d).Attributes.HasFlag(FileAttributes.ReparsePoint))
            {
                continue;
            }

            CopyDir(d, Path.Combine(dest, n));
        }
    }

    static async Task<JsonNode> NewStatusMod(string name, string text)
    {
        if (!NameRx.IsMatch(name) || Builtins.Contains(name))
        {
            return Fail("Name: lowercase letters, digits and dashes, starting with a letter.");
        }

        if (text.Length is 0 or > 200)
        {
            return Fail("Text must be 1 to 200 characters.");
        }

        var dir = Path.Combine(Root, "custom", name);

        if (Directory.Exists(dir))
        {
            return Fail("You already have a mod called " + name + ". Pick another name, or delete that one first.");
        }

        Directory.CreateDirectory(Path.Combine(dir, ".claude-plugin"));
        Directory.CreateDirectory(Path.Combine(dir, "hooks"));
        var desc = "Pins a line of text under the typing bar";
        File.WriteAllText(Path.Combine(dir, ".claude-plugin", "plugin.json"), new JsonObject { ["name"] = name, ["version"] = "1.0.0", ["description"] = desc }.ToJsonString(Pretty));
        File.WriteAllText(Path.Combine(dir, "hooks", "hooks.json"), "{ \"modules\": [\"./register.ts\"] }\n");
        File.WriteAllText(Path.Combine(dir, "hooks", "register.ts"),
            "import type { Register } from 'claude-code'\n\nexport const register: Register = on => {\n  on('session.start', ($, e, next) => {\n    $.ui.status(" + JsonSerializer.Serialize(text) + ")\n\n    return next(e)\n  })\n}\n");
        var log = new StringBuilder();
        await EnsureMarketplace(log);
        var (vc, vo) = await Claude("plugin", "validate", dir);
        log.AppendLine(vo);

        if (vc != 0)
        {
            Directory.Delete(dir, true);
            WriteMarketplace();

            return Fail("The generated mod didn't validate.", log.ToString());
        }

        var ok = await EnsureInstalled(name, log);

        return ok ? Ok($"{name} created and installed.", log.ToString()) : Fail("Created, but installing failed.", log.ToString());
    }

    static async Task<JsonNode> RemoveCustom(string name)
    {
        if (!NameRx.IsMatch(name) || Builtins.Contains(name))
        {
            return Fail("Only your own mods can be deleted.");
        }

        var log = new StringBuilder();
        var (_, o) = await Claude("plugin", "uninstall", name + "@" + Market, "--scope", "user");
        log.AppendLine(o);
        var dir = Path.Combine(Root, "custom", name);

        if (Directory.Exists(dir))
        {
            Directory.Delete(dir, true);
        }

        WriteMarketplace();
        var (_, u) = await Claude("plugin", "marketplace", "update", Market);
        log.AppendLine(u);

        return Ok($"{name} deleted.", log.ToString());
    }

    static JsonNode OpenFolder()
    {
        Directory.CreateDirectory(Root);
        Process.Start(new ProcessStartInfo("explorer.exe", "\"" + Root + "\"") { UseShellExecute = true });

        return Ok("Opened the mods folder.");
    }

    static JsonNode WaveScript()
    {
        using var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("desktop-paste/wave-bump-paste.js");

        if (s == null)
        {
            return Fail("The sidebar wave script isn't bundled in this build.");
        }

        using var r = new StreamReader(s, Encoding.UTF8);

        return new JsonObject { ["ok"] = true, ["script"] = r.ReadToEnd() };
    }

    static JsonNode LaunchClaude()
    {
        var exe = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AnthropicClaude", "claude.exe");

        if (!File.Exists(exe))
        {
            return Fail("Couldn't find the Claude desktop app.");
        }

        Process.Start(new ProcessStartInfo(exe) { UseShellExecute = true });

        return Ok("Claude is starting.");
    }
}
