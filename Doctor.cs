using System.Diagnostics;
using System.Text;
using System.Text.Json.Nodes;

namespace ClaudeModManager;

// Doctor: checks every link between the manager and a running session, and repairs what it can.
static partial class Backend
{
    // The engine the desktop app itself runs (newest version folder), else the `claude` CLI on PATH.
    // Using the app's engine keeps the manager on the same version as the sessions.
    static string? cachedEngine;

    static string? Engine()
    {
        if (cachedEngine != null && File.Exists(cachedEngine))
        {
            return cachedEngine;
        }

        try
        {
            // The desktop app's own Claude Code: %APPDATA%\Claude\claude-code on Windows,
            // ~/Library/Application Support/Claude/claude-code on macOS.
            var baseDir = OperatingSystem.IsMacOS()
                ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Library", "Application Support", "Claude", "claude-code")
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Claude", "claude-code");
            var exeName = OperatingSystem.IsWindows() ? "claude.exe" : "claude";

            if (TestHome == null && Directory.Exists(baseDir))
            {
                var best = Directory.GetDirectories(baseDir)
                    .Select(d => (Dir: d, V: Version.TryParse(Path.GetFileName(d), out var v) ? v : null))
                    .Where(x => x.V != null)
                    .OrderByDescending(x => x.V)
                    .SelectMany(x => Directory.GetDirectories(x.Dir).Select(h => Path.Combine(h, exeName)))
                    .FirstOrDefault(File.Exists);

                if (best != null)
                {
                    return cachedEngine = best;
                }
            }
        }
        catch (Exception noteEx) { Note(noteEx); }

        // Not cached: the app's engine may appear later (first run of the Code tab).
        return FindExe("claude");
    }

    // Every Claude Code that can run the mods here: the desktop app's newest engine and the one on PATH.
    static List<(string Exe, string Where)> AllEngines()
    {
        var list = new List<(string, string)>();
        var app = Engine();

        if (app != null)
        {
            list.Add((app, app.Contains(Path.Combine("Claude", "claude-code"), StringComparison.OrdinalIgnoreCase) ? "the desktop app" : "the terminal"));
        }

        var onPath = FindExe("claude");

        if (onPath != null && !list.Any(e => string.Equals(Path.GetFullPath(e.Item1), Path.GetFullPath(onPath), StringComparison.OrdinalIgnoreCase)))
        {
            list.Add((onPath, "the terminal"));
        }

        return list;
    }

    static async Task<JsonObject> LoadCheck(string engine, string where, List<string> mods)
    {
        var (_, v) = await Run(engine, new[] { "--version" }, 20000);
        var version = v.Split('\n')[0].Replace("(Claude Code)", "").Trim();
        var label = "Loads in Claude Code " + version + " (" + where + ")";
        var runs = mods.Select(async m => (Mod: m, Result: await Run(engine, new[] { "plugin", "validate", Path.Combine(Root, m) }, 60000))).ToList();
        var refused = new List<(string Mod, string Why)>();

        foreach (var r in await Task.WhenAll(runs))
        {
            if (r.Result.Code != 0 || r.Result.Out.Contains("Validation failed"))
            {
                var why = r.Result.Out.Split('\n').Select(l => l.Trim()).FirstOrDefault(l => l.StartsWith("❯ modules") || l.Contains("did not load") || l.Contains("is passed to")) ?? "";
                refused.Add((r.Mod, why.Length > 220 ? why[..220] + "…" : why));
            }
        }

        if (refused.Count == 0)
        {
            return Check("load-" + version, label, "ok", "All " + mods.Count + " mods load");
        }

        // mods older than this Blush: Repair puts in the current ones, which every version is tested with
        var old = refused.Any(x => VersionOf(Path.Combine(Root, x.Mod, ".claude-plugin", "plugin.json")) < EmbeddedVersion(x.Mod));
        var detail = "Refuses " + string.Join(", ", refused.Select(x => x.Mod)) + (refused[0].Why.Length > 0 ? ": " + refused[0].Why : "") +
            (old ? "" : ". These are the newest mods this Blush has: update Blush, or update this Claude Code (claude update).");

        return Check("load-" + version, label, "bad", detail, old ? "repair" : null);
    }

    static JsonObject Check(string id, string label, string level, string detail, string? fix = null) =>
        new() { ["id"] = id, ["label"] = label, ["level"] = level, ["detail"] = detail, ["fix"] = fix };

    static Version EmbeddedVersion(string mod)
    {
        try
        {
            // Resource names keep the build machine's separators inside folders (mods/u\.claude-plugin\...).
            var asm = System.Reflection.Assembly.GetExecutingAssembly();
            var want = "mods/" + mod + "/.claude-plugin/plugin.json";
            var name = asm.GetManifestResourceNames().FirstOrDefault(n => n.Replace('\\', '/') == want);
            using var s = name == null ? null : asm.GetManifestResourceStream(name);

            if (s == null)
            {
                return new Version(0, 0);
            }

            using var ms = new MemoryStream();
            s.CopyTo(ms);

            return VersionOfBytes(ms.ToArray());
        }
        catch { return new Version(0, 0); }
    }

    // Starts a throwaway session the way the app does and reads which mods it loaded,
    // stopping before anything is sent to Claude.
    static async Task<(bool Ok, JsonArray Loaded, string Error)> FreshSessionPlugins()
    {
        var exe = Engine();

        if (exe == null)
        {
            return (false, new JsonArray(), "Claude Code was not found.");
        }

        var psi = new ProcessStartInfo(exe)
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            RedirectStandardInput = true,
            UseShellExecute = false,
            CreateNoWindow = true,
            WorkingDirectory = Path.GetTempPath(),
            StandardOutputEncoding = Encoding.UTF8,
        };

        foreach (var a in new[] { "-p", "--output-format", "stream-json", "--verbose", "--setting-sources=user,project,local", "--no-session-persistence", "--max-turns", "1" })
        {
            psi.ArgumentList.Add(a);
        }

        psi.Environment["NO_COLOR"] = "1";
        // Point the test session at an address nothing listens on, so even if it got past the
        // init line nothing could reach Claude, and skip optional network traffic.
        psi.Environment["ANTHROPIC_BASE_URL"] = "http://127.0.0.1:9";
        psi.Environment["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"] = "1";

        using var p = Process.Start(psi)!;
        p.StandardInput.Write("Reply with: ok");
        p.StandardInput.Close();
        _ = p.StandardError.ReadToEndAsync();
        var deadline = DateTime.UtcNow.AddSeconds(45);

        try
        {
            while (DateTime.UtcNow < deadline)
            {
                var lineTask = p.StandardOutput.ReadLineAsync();

                if (await Task.WhenAny(lineTask, Task.Delay(deadline - DateTime.UtcNow)) != lineTask)
                {
                    return (false, new JsonArray(), "The test session didn't start within 45 seconds.");
                }

                var line = await lineTask;

                if (line == null)
                {
                    return (false, new JsonArray(), "The test session ended before it started.");
                }

                if (!line.Contains("\"init\""))
                {
                    continue;
                }

                var d = JsonNode.Parse(line);

                if (d?["subtype"]?.GetValue<string>() != "init")
                {
                    continue;
                }

                var loaded = new JsonArray();

                foreach (var pl in d["plugins"]?.AsArray() ?? new JsonArray())
                {
                    var src = pl?["source"]?.GetValue<string>() ?? "";

                    if (src.EndsWith("@" + Market))
                    {
                        loaded.Add(new JsonObject { ["name"] = pl!["name"]?.GetValue<string>(), ["version"] = pl["version"]?.GetValue<string>(), ["path"] = pl["path"]?.GetValue<string>() });
                    }
                }

                return (true, loaded, "");
            }

            return (false, new JsonArray(), "Timed out.");
        }
        catch (Exception ex)
        {
            Note(ex);

            return (false, new JsonArray(), ex.Message);
        }
        finally
        {
            try
            {
                if (!p.HasExited)
                {
                    p.Kill(true);
                }
            }
            catch (Exception noteEx) { Note(noteEx); }
        }
    }

    // When a session last read this mod's live settings (the mod keeps a copy in its store).
    static DateTime? LastRead(string mod)
    {
        try
        {
            var dir = Path.Combine(ClaudeDir, "plugins", "store");

            if (!Directory.Exists(dir))
            {
                return null;
            }

            return Directory.GetFiles(dir, mod + "_" + Market + "-*.json")
                .Where(f => File.ReadAllText(f).Contains("\"live\""))
                .Select(File.GetLastWriteTime)
                .OrderByDescending(t => t)
                .Select(t => (DateTime?)t)
                .FirstOrDefault();
        }
        catch (Exception noteEx)
        {
            Note(noteEx);

            return null;
        }
    }

    static async Task<JsonNode> Doctor(bool deep)
    {
        var checks = new JsonArray();
        var exe = Engine();

        // 1. engine
        if (exe == null)
        {
            checks.Add(Check("engine", "Claude Code engine", "bad", "Not found. Open the Claude desktop app once (Code tab) or install Claude Code."));

            return new JsonObject { ["ok"] = true, ["checks"] = checks };
        }

        var (_, ver) = await Run(exe, new[] { "--version" }, 20000);
        var fromApp = exe.Contains(Path.Combine("Claude", "claude-code"), StringComparison.OrdinalIgnoreCase);
        checks.Add(Check("engine", "Claude Code engine", "ok", (ver.Split('\n')[0].Trim() + (fromApp ? " (the app's own)" : " (from PATH)")).Trim()));

        // 2. mod files on disk are the bundled version
        var stale = Builtins.Where(b => !File.Exists(Path.Combine(Root, b, "hooks", "hooks.json")) || VersionOf(Path.Combine(Root, b, ".claude-plugin", "plugin.json")) < EmbeddedVersion(b)).ToList();
        checks.Add(stale.Count == 0
            ? Check("files", "Mod files", "ok", "Up to date in " + Root)
            : Check("files", "Mod files", "bad", "Old or missing: " + string.Join(", ", stale), "repair"));

        // 3. marketplace and installs
        var (mc, mlist) = await Run(exe, new[] { "plugin", "marketplace", "list", "--json" }, 40000);
        var hasMarket = mc == 0 && mlist.Contains("\"" + Market + "\"");
        checks.Add(hasMarket
            ? Check("market", "Mod source (marketplace)", "ok", "Registered")
            : Check("market", "Mod source (marketplace)", "bad", "Not registered", "repair"));

        var (lc, list) = await Run(exe, new[] { "plugin", "list", "--json" }, 40000);
        var installed = new Dictionary<string, JsonNode>();

        if (lc == 0)
        {
            try
            {
                foreach (var p in JsonNode.Parse(list)!.AsArray())
                {
                    installed[p!["id"]!.GetValue<string>()] = p;
                }
            }
            catch (Exception noteEx) { Note(noteEx); }
        }

        foreach (var b in Builtins)
        {
            installed.TryGetValue(b + "@" + Market, out var inst);
            var label = "Mod: " + b;

            if (inst == null)
            {
                if (!FeatureMods.Contains(b))
                {
                    checks.Add(Check("mod-" + b, label, b is "pink-composer" or "u" ? "warn" : "info", "Not installed", "install:" + b));
                }

                continue;
            }

            var on = inst["enabled"]?.GetValue<bool>() ?? false;
            var v = inst["version"]?.GetValue<string>() ?? "?";
            var old = Version.TryParse(v, out var iv) && iv < EmbeddedVersion(b);

            checks.Add(!on
                ? Check("mod-" + b, label, "info", "Installed, turned off (switch it on in the Mods tab)")
                : old
                    ? Check("mod-" + b, label, "bad", "Version " + v + " is older than " + EmbeddedVersion(b), "repair")
                    : Check("mod-" + b, label, "ok", "Version " + v + ", on" + (RestartPending(b) ? " (start a new session to load the change)" : "")));
        }

        // 3b. every Claude Code on this computer can load them. The desktop app's engine and the
        // `claude` in a terminal are often different versions, and their mod checkers differ, so a
        // mod that loads in one can be refused by the other ("hooks module did not load").
        var enabled = Builtins.Where(b => installed.TryGetValue(b + "@" + Market, out var p) && (p["enabled"]?.GetValue<bool>() ?? false)).ToList();

        if (enabled.Count > 0)
        {
            foreach (var (engine, where) in AllEngines())
            {
                checks.Add(await LoadCheck(engine, where, enabled));
            }
        }

        // 4. live settings files
        foreach (var name in new[] { "pink-composer" }.Concat(OptionMods))
        {
            if (!installed.ContainsKey(name + "@" + Market))
            {
                continue;
            }

            var file = Path.Combine(LiveDir, name + ".json");
            string level, detail;

            try
            {
                if (!File.Exists(file))
                {
                    (level, detail) = ("warn", "No settings file yet: the mod uses its defaults");
                }
                else
                {
                    _ = JsonNode.Parse(File.ReadAllText(file));
                    var seen = LastRead(name);
                    (level, detail) = ("ok", "Saved " + File.GetLastWriteTime(file).ToString("MMM d HH:mm") +
                        (seen == null ? ". No session has picked up a change yet." : ". Last change picked up by a session " + seen.Value.ToString("MMM d HH:mm") + "."));
                }
            }
            catch (Exception)
            {
                (level, detail) = ("bad", "The settings file is damaged");
            }

            checks.Add(Check("live-" + name, "Live settings: " + name, level, detail, level == "ok" ? null : "repair"));
        }

        // 5. the real test: does a new session load the mods?
        if (deep)
        {
            var (ok, loaded, err) = await FreshSessionPlugins();

            if (!ok)
            {
                checks.Add(Check("session", "New session loads the mods", "warn", "Couldn't run the test: " + err));
            }
            else
            {
                var want = installed.Keys.Where(k => k.EndsWith("@" + Market) && (installed[k]["enabled"]?.GetValue<bool>() ?? false)).Select(k => k[..^(Market.Length + 1)]).ToList();
                var got = loaded.Select(x => x!["name"]!.GetValue<string>()).ToList();
                var missing = want.Except(got).ToList();
                var desc = string.Join(", ", loaded.Select(x => x!["name"] + " " + x["version"]));

                checks.Add(missing.Count == 0
                    ? Check("session", "New session loads the mods", got.Count == 0 ? "warn" : "ok", got.Count == 0 ? "No mods are turned on" : "Loaded: " + desc)
                    : Check("session", "New session loads the mods", "bad", "Missing: " + string.Join(", ", missing) + (desc == "" ? "" : ". Loaded: " + desc), "repair"));
            }
        }

        // 6. servers
        var st = ReadState();

        foreach (var h in SshHosts().Where(h => AutoSync(st, h)))
        {
            LastSync.TryGetValue(h, out var last);
            var ok = last?["ok"]?.GetValue<bool>();

            checks.Add(Check("server-" + h, "Server: " + h, ok == false ? "bad" : "ok",
                ok == null ? "Auto-sync on" : (ok == true ? "Synced " : "Last sync failed at ") + last!["at"] + (ok == true ? "" : ": " + last["message"]),
                ok == false ? "server:" + h : null));
        }

        return new JsonObject { ["ok"] = true, ["checks"] = checks };
    }

    // Puts everything back in order: files, marketplace, installs, live settings, servers.
    static async Task<JsonNode> Repair()
    {
        var log = new StringBuilder();
        ExtractBuiltins(force: true);
        await EnsureMarketplace(log);

        var (_, list) = await Claude("plugin", "list", "--json");
        var names = new List<string>();

        try
        {
            names.AddRange(JsonNode.Parse(list)!.AsArray()
                .Select(p => p!["id"]!.GetValue<string>())
                .Where(id => id.EndsWith("@" + Market))
                .Select(id => id[..^(Market.Length + 1)])
                .Where(n => NameRx.IsMatch(n)));
        }
        catch (Exception noteEx) { Note(noteEx); }

        // Nothing of ours installed at all: start with the two core mods. Otherwise repair only what is there.
        if (names.Count == 0)
        {
            names.AddRange(new[] { "pink-composer", "u" });
        }

        var failed = new List<string>();

        foreach (var n in names)
        {
            if (!await EnsureInstalled(n, log, enable: false))
            {
                failed.Add(n);
            }
        }

        // Live settings: rebuild a missing or damaged theme file, fill in option defaults.
        var themeFile = Path.Combine(LiveDir, "pink-composer.json");
        var themeOk = false;

        try { themeOk = File.Exists(themeFile) && JsonNode.Parse(File.ReadAllText(themeFile)) is JsonObject; } catch (Exception) { themeOk = false; }

        if (!themeOk && ReadState()["theme"] is JsonObject saved)
        {
            var r = await ApplyTheme(saved.DeepClone());
            log.AppendLine("theme: " + r["message"]);
        }

        foreach (var m in OptionMods)
        {
            lock (LiveLock)
            {
                var f = Path.Combine(LiveDir, m + ".json");
                var good = false;

                try { good = File.Exists(f) && JsonNode.Parse(File.ReadAllText(f)) is JsonObject; } catch (Exception) { good = false; }

                if (!good)
                {
                    WriteLive(m, GetOptions()["options"]![m]!.DeepClone());
                }
            }
        }

        // Servers with auto-sync: bring their mods up to date too.
        var st = ReadState();

        foreach (var h in SshHosts().Where(h => AutoSync(st, h)))
        {
            try
            {
                // Reinstall only when the server's mods are missing or older; otherwise just resend the settings.
                var status = await ServerStatus(h);
                var mods = status["mods"]?.AsArray() ?? new JsonArray();
                var stale = status["ok"]?.GetValue<bool>() != true || mods.Count == 0 || mods.Any(m =>
                    Version.TryParse(m?["version"]?.GetValue<string>(), out var v) && v < EmbeddedVersion(m!["id"]!.GetValue<string>().Split('@')[0]));

                if (status["ok"]?.GetValue<bool>() != true)
                {
                    log.AppendLine(h + ": " + status["message"]);
                    failed.Add(h);
                    continue;
                }

                var ok = stale ? (await ServerInstall(h))["ok"]?.GetValue<bool>() == true : await SyncLive(h);
                log.AppendLine(h + ": " + (stale ? (ok ? "mods reinstalled" : "reinstall failed") : (ok ? "settings synced" : "sync failed")));

                if (!ok)
                {
                    failed.Add(h);
                }
            }
            catch (Exception ex)
            {
                log.AppendLine(h + ": " + ex.Message);
                failed.Add(h);
            }
        }

        return failed.Count == 0
            ? Ok("Repaired. Start a new Claude Code session to load the mods.", log.ToString())
            : Fail("Repaired what it could. Still failing: " + string.Join(", ", failed), log.ToString());
    }
}
