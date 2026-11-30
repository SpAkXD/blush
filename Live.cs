using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace ClaudeModManager;

// Live configuration (changes reach running sessions in about two seconds), restart tracking,
// per-mod options and SSH servers.
static partial class Backend
{
    static string LiveDir => Path.Combine(ClaudeDir, "my-mods", "live");
    static readonly object StateLock = new();
    static readonly SemaphoreSlim ThemeGate = new(1, 1);
    static readonly string[] OptionMods = { "u", "guard", "turn-timer" };
    static readonly string[] GuardRules = { "rmRoot", "forcePush", "resetHard", "gitClean", "driveDelete", "format", "diskWrite", "permRoot" };
    static readonly ConcurrentDictionary<string, JsonObject> LastSync = new();

    // ---------- diagnostics ----------

    static readonly object LogLock = new();

    // Swallowed failures go to %LOCALAPPDATA%\ClaudeModManager\manager.log (kept under 256 KB) instead of vanishing.
    internal static void Note(Exception ex, [System.Runtime.CompilerServices.CallerMemberName] string where = "")
    {
        try
        {
            var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ClaudeModManager");
            var file = Path.Combine(dir, "manager.log");

            lock (LogLock)
            {
                Directory.CreateDirectory(dir);

                if (File.Exists(file) && new FileInfo(file).Length > 256 * 1024)
                {
                    File.Move(file, file + ".1", true);
                }

                File.AppendAllText(file, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + where + ": " + ex.GetType().Name + ": " + ex.Message + Environment.NewLine);
            }
        }
        catch (Exception)
        {
            // logging itself must never break the manager
        }
    }

    // ---------- state ----------

    static string OldStatePath => Path.Combine(Root, "manager-state.json");

    static JsonObject ReadState()
    {
        if (!File.Exists(StatePath) && File.Exists(OldStatePath))
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(StatePath)!);
                File.Copy(OldStatePath, StatePath);
            }
            catch (Exception noteEx) { Note(noteEx); }
        }

        for (var attempt = 0; attempt < 4; attempt++)
        {
            try
            {
                return File.Exists(StatePath) ? JsonNode.Parse(File.ReadAllText(StatePath))!.AsObject() : new JsonObject();
            }
            catch
            {
                Thread.Sleep(25);
            }
        }

        // Unreadable: fall back to the last good copy rather than starting from nothing.
        try
        {
            return JsonNode.Parse(File.ReadAllText(StatePath + ".bak"))!.AsObject();
        }
        catch
        {
            return new JsonObject();
        }
    }

    static void WriteState(JsonObject st)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(StatePath)!);
        var tmp = StatePath + ".tmp";
        File.WriteAllText(tmp, st.ToJsonString(Pretty));

        if (File.Exists(StatePath))
        {
            try { File.Copy(StatePath, StatePath + ".bak", true); } catch (Exception noteEx) { Note(noteEx); }
        }

        try
        {
            for (var attempt = 0; ; attempt++)
            {
                try
                {
                    File.Move(tmp, StatePath, true);

                    return;
                }
                catch (IOException) when (attempt < 5)
                {
                    Thread.Sleep(30); // a reader has it open for a moment
                }
            }
        }
        finally
        {
            if (File.Exists(tmp))
            {
                try { File.Delete(tmp); } catch (Exception ex) { Note(ex); }
            }
        }
    }

    // Held while a settings file is written, and by Repair while it checks and rebuilds one,
    // so a save from the window and a repair can't overwrite each other.
    static readonly object LiveLock = new();

    static void WriteLive(string name, JsonNode data)
    {
        lock (LiveLock)
        {
            Directory.CreateDirectory(LiveDir);
            var path = Path.Combine(LiveDir, name + ".json");
            var tmp = path + "." + Guid.NewGuid().ToString("N")[..8] + ".tmp";
            File.WriteAllText(tmp, data.ToJsonString());

            try
            {
                for (var attempt = 0; ; attempt++)
                {
                    try
                    {
                        File.Move(tmp, path, true);

                        return;
                    }
                    catch (IOException) when (attempt < 5)
                    {
                        Thread.Sleep(30); // a mod is reading it right now
                    }
                }
            }
            finally
            {
                if (File.Exists(tmp))
                {
                    try { File.Delete(tmp); } catch (Exception ex) { Note(ex); }
                }
            }
        }
    }

    // ---------- restart tracking ----------

    static DateTime? cachedStart;
    static DateTime cachedAt = DateTime.MinValue;

    static DateTime? AppStart()
    {
        if ((DateTime.UtcNow - cachedAt).TotalSeconds < 3)
        {
            return cachedStart;
        }

        DateTime? best = null;

        foreach (var p in Process.GetProcessesByName("claude"))
        {
            try
            {
                var path = p.MainModule?.FileName ?? "";

                if (!path.Contains("AnthropicClaude", StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }

                var t = p.StartTime.ToUniversalTime();

                if (best == null || t < best)
                {
                    best = t;
                }
            }
            catch (Exception noteEx) { Note(noteEx); }
        }

        cachedStart = best;
        cachedAt = DateTime.UtcNow;

        return best;
    }

    static void RecordChange(string name)
    {
        lock (StateLock)
        {
            var st = ReadState();
            var ch = st["changes"] as JsonObject ?? new JsonObject();
            ch[name] = DateTime.UtcNow.ToString("o");
            st["changes"] = ch;
            WriteState(st);
        }
    }

    static DateTime Since(JsonObject st)
    {
        var floor = AppStart() ?? DateTime.MaxValue;

        if (DateTime.TryParse(st["ack"]?.GetValue<string>(), null, System.Globalization.DateTimeStyles.RoundtripKind, out var ack) && ack.ToUniversalTime() > floor)
        {
            floor = ack.ToUniversalTime();
        }

        return floor;
    }

    static bool RestartPending(string name)
    {
        var st = ReadState();
        var since = Since(st);

        return since != DateTime.MaxValue
            && DateTime.TryParse(st["changes"]?[name]?.GetValue<string>(), null, System.Globalization.DateTimeStyles.RoundtripKind, out var at)
            && at.ToUniversalTime() > since;
    }

    static bool AnyRestartPending()
    {
        var st = ReadState();

        return (st["changes"] as JsonObject)?.Any(kv => RestartPending(kv.Key)) ?? false;
    }

    static JsonNode AckRestart()
    {
        lock (StateLock)
        {
            var st = ReadState();
            st["ack"] = DateTime.UtcNow.ToString("o");
            WriteState(st);
        }

        return Ok("Marked as done.");
    }

    static string BundledVersion(string source)
    {
        try
        {
            var pj = Path.Combine(Root, source.Replace("./", "").Replace('/', Path.DirectorySeparatorChar), ".claude-plugin", "plugin.json");

            return JsonNode.Parse(File.ReadAllText(pj))?["version"]?.GetValue<string>() ?? "";
        }
        catch
        {
            return "";
        }
    }

    // ---------- options for the mods ----------

    static JsonObject DefaultOptions(string name) => name switch
    {
        "u" => new JsonObject { ["enabled"] = true, ["show"] = "both", ["separator"] = " - ", ["resets"] = false },
        "guard" => new JsonObject
        {
            ["enabled"] = true,
            ["rules"] = new JsonObject(GuardRules.Select(r => new KeyValuePair<string, JsonNode?>(r, true))),
            ["extra"] = new JsonArray(),
        },
        _ => new JsonObject { ["enabled"] = true, ["seconds"] = 120 },
    };

    static JsonNode GetOptions()
    {
        var all = new JsonObject();

        foreach (var name in OptionMods)
        {
            var o = DefaultOptions(name);

            try
            {
                var file = Path.Combine(LiveDir, name + ".json");

                if (File.Exists(file) && JsonNode.Parse(File.ReadAllText(file)) is JsonObject saved)
                {
                    foreach (var kv in saved)
                    {
                        if (kv.Key == "rules" && kv.Value is JsonObject r && o["rules"] is JsonObject dr)
                        {
                            foreach (var rk in r)
                            {
                                dr[rk.Key] = rk.Value?.DeepClone();
                            }
                        }
                        else
                        {
                            o[kv.Key] = kv.Value?.DeepClone();
                        }
                    }
                }
            }
            catch (Exception noteEx) { Note(noteEx); }

            all[name] = o;
        }

        return new JsonObject { ["ok"] = true, ["options"] = all };
    }

    static async Task<JsonNode> SetOptions(string name, JsonNode? options)
    {
        if (!OptionMods.Contains(name) || options is not JsonObject src)
        {
            return Fail("Unknown mod or options.");
        }

        var clean = new JsonObject { ["enabled"] = src["enabled"]?.GetValue<bool>() ?? true };

        switch (name)
        {
            case "u":
                var show = src["show"]?.GetValue<string>();
                clean["show"] = show is "five" or "week" ? show : "both";
                var sep = src["separator"]?.GetValue<string>() ?? " - ";
                clean["separator"] = sep.Length > 8 ? sep[..8] : sep;
                clean["resets"] = src["resets"]?.GetValue<bool>() ?? false;
                break;

            case "guard":
                var rules = new JsonObject();

                foreach (var r in GuardRules)
                {
                    rules[r] = src["rules"]?[r]?.GetValue<bool>() ?? true;
                }

                clean["rules"] = rules;
                var extra = new JsonArray();

                if ((src["extra"] as JsonArray)?.Count > 20)
                {
                    return Fail("The guard takes up to 20 of your own patterns. Remove some and save again.");
                }

                foreach (var e in (src["extra"] as JsonArray) ?? new JsonArray())
                {
                    var pat = e?["pattern"]?.GetValue<string>() ?? "";
                    var why = e?["reason"]?.GetValue<string>() ?? "your rule";

                    if (pat.Length == 0)
                    {
                        continue;
                    }

                    if (pat.Length > 200 || why.Length > 100)
                    {
                        return Fail("Keep each pattern to 200 characters and its reason to 100, so nothing is cut off: " + (pat.Length > 200 ? pat[..60] + "…" : why[..60] + "…"));
                    }

                    // .NET-only syntax the guard (JavaScript) can't use: inline flags, \A \Z, atomic and comment
                    // groups, 'quoted' group names, possessive quantifiers. Escaped characters (\\, \+, \() are
                    // ordinary text, so they are set aside first: C:\\Users\\Zoo or \++ are fine.
                    var escapes = Regex.Matches(pat, @"\\.").Select(m => m.Value).ToList();
                    var bare = Regex.Replace(pat, @"\\.", "_");

                    if (escapes.Any(x => x is @"\A" or @"\Z" or @"\z") || Regex.IsMatch(bare, @"\(\?[-imsxn]|\(\?[>#']|[*+?}]\+"))
                    {
                        return Fail("That pattern uses syntax the guard doesn't support (like (?i), \\A, (?>…), (?#…) or a++). Use a plain pattern: matching is already case-insensitive.");
                    }

                    try
                    {
                        _ = new Regex(pat);
                    }
                    catch
                    {
                        return Fail("One of your patterns isn't a valid regular expression: " + pat);
                    }

                    extra.Add(new JsonObject { ["pattern"] = pat, ["reason"] = why });
                }

                // the guard runs in JavaScript: a pattern only counts as saved if JavaScript accepts it too
                var rejected = await FirstInvalidForJs(extra.Select(x => x!["pattern"]!.GetValue<string>()).ToList());

                if (rejected != null)
                {
                    return Fail("This pattern works in .NET but not in the guard (JavaScript), so it would never block anything: " + rejected);
                }

                clean["extra"] = extra;

                // the extras are saved by SetFeature; a save of the main settings keeps them
                if (ReadLiveFile("guard")?["features"] is JsonObject keep)
                {
                    clean["features"] = keep.DeepClone();
                }

                break;

            default:
                clean["seconds"] = Math.Clamp(src["seconds"]?.GetValue<int>() ?? 120, 5, 7200);
                break;
        }

        WriteLive(name, clean);
        TriggerSync();

        return Ok("Saved. Running sessions pick it up within about 2 seconds.");
    }

    // The first pattern JavaScript's RegExp refuses, or null when all are fine (or Node.js isn't there to ask).
    static async Task<string?> FirstInvalidForJs(List<string> patterns)
    {
        var node = FindExe("node");

        if (node == null || patterns.Count == 0)
        {
            return null;
        }

        const string script = "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{for(const p of JSON.parse(d)){try{new RegExp(p,'i')}catch(e){console.log(JSON.stringify(p));return}}console.log('null')})";

        try
        {
            var (code, o) = await Run(node, new[] { "-e", script }, 15000, null, System.Text.Json.JsonSerializer.Serialize(patterns));
            var line = o.Split('\n')[0].Trim();

            return code != 0 || line == "null" || line.Length == 0 ? null : JsonNode.Parse(line)?.GetValue<string>();
        }
        catch (Exception ex)
        {
            Note(ex);

            return null;
        }
    }

    // ---------- theme: applied live ----------

    // Runs the colour check (tools/derive.mjs) on {accent, bg, panel, ...}: the finished theme and
    // settings, adjusted when the picks would be hard to read, or the reason it failed.
    static async Task<(JsonNode? Res, JsonNode? Error)> DeriveTheme(JsonNode input)
    {
        var node = FindExe("node");

        if (node == null)
        {
            return (null, Fail("Node.js is needed to check theme colors. Install it from nodejs.org."));
        }

        if (!Directory.Exists(Path.Combine(Root, "pink-composer", "hooks")))
        {
            ExtractBuiltins();
        }

        var asm = System.Reflection.Assembly.GetExecutingAssembly();
        var appData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ClaudeModManager");
        Directory.CreateDirectory(appData);
        // Named by a hash of its contents, so a rebuilt manager never runs an old copy.
        byte[] script;

        using (var s = asm.GetManifestResourceStream("tools/derive.mjs")!)
        using (var ms = new MemoryStream())
        {
            s.CopyTo(ms);
            script = ms.ToArray();
        }

        var hash = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(script))[..12].ToLowerInvariant();
        var tool = Path.Combine(appData, "derive-" + hash + ".mjs");

        if (!File.Exists(tool))
        {
            var tmpTool = tool + "." + Guid.NewGuid().ToString("N")[..8] + ".tmp";
            File.WriteAllBytes(tmpTool, script);
            File.Move(tmpTool, tool, true);
        }

        var tmp = Path.Combine(Path.GetTempPath(), "cmm-theme-" + Guid.NewGuid().ToString("N") + ".json");
        string outp;

        await ThemeGate.WaitAsync();

        try
        {
            File.WriteAllText(tmp, input.ToJsonString());
            (_, outp) = await Run(node, new[] { tool, Path.Combine(Root, "pink-composer"), tmp }, 60000);
        }
        finally
        {
            try { File.Delete(tmp); } catch (Exception noteEx) { Note(noteEx); }
            ThemeGate.Release();
        }

        JsonNode? res;

        try
        {
            res = JsonNode.Parse(outp);
        }
        catch
        {
            return (null, Fail("Color check failed to run.", outp));
        }

        if (res?["ok"]?.GetValue<bool>() != true)
        {
            return (null, Fail(res?["error"]?.GetValue<string>() ?? "Theme rejected.", outp));
        }

        return (res, null);
    }

    // The theme mod's live file, written whole: the global look plus any per-project looks.
    static void WriteThemeLive(JsonNode cfg, JsonNode theme, JsonArray? projects)
    {
        if (projects == null)
        {
            try
            {
                var file = Path.Combine(LiveDir, "pink-composer.json");

                if (File.Exists(file) && JsonNode.Parse(File.ReadAllText(file))?["projects"] is JsonArray kept)
                {
                    projects = (JsonArray)kept.DeepClone();
                }
            }
            catch (Exception ex) { Note(ex); }
        }

        var live = new JsonObject
        {
            ["rev"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            ["cfg"] = cfg.DeepClone(),
            ["theme"] = theme.DeepClone(),
        };

        if (projects is { Count: > 0 })
        {
            live["projects"] = projects;
        }

        WriteLive("pink-composer", live);
    }

    static async Task<JsonNode> ApplyTheme(JsonNode input)
    {
        var (res, error) = await DeriveTheme(input);

        if (res == null)
        {
            return error!;
        }

        WriteThemeLive(res["cfg"]!, res["theme"]!, null);

        // colours that couldn't work as picked come back adjusted: save and show what was really applied
        var applied = input.DeepClone().AsObject();
        var adjusted = res["adjusted"] as JsonObject;

        if (adjusted != null)
        {
            foreach (var k in new[] { "accent", "bg", "panel" })
            {
                if (adjusted[k] != null)
                {
                    applied[k] = adjusted[k]!.DeepClone();
                }
            }

            applied["label"] = "Custom";
        }

        lock (StateLock)
        {
            var st = ReadState();
            st["theme"] = applied.DeepClone();
            WriteState(st);
        }

        FollowTerminal(applied);
        TriggerSync();

        return new JsonObject
        {
            ["ok"] = true,
            ["message"] = adjusted != null
                ? "Applied, with colours adjusted so text stays readable (the background and bar have to be dark). Running sessions update within about 2 seconds."
                : "Applied. Running sessions update within about 2 seconds.",
            ["adjusted"] = adjusted?.DeepClone(),
            ["restart"] = RestartPending("pink-composer"),
        };
    }

    // ---------- fast first paint ----------

    static JsonNode Quick()
    {
        var mp = Path.Combine(Root, ".claude-plugin", "marketplace.json");

        if (!File.Exists(mp))
        {
            ExtractBuiltins();
        }

        var catalog = new JsonArray();

        foreach (var p in JsonNode.Parse(File.ReadAllText(mp))?["plugins"]?.AsArray() ?? new JsonArray())
        {
            var src = p!["source"]?.GetValue<string>() ?? "";

            catalog.Add(new JsonObject
            {
                ["name"] = p["name"]!.GetValue<string>(),
                ["description"] = p["description"]?.GetValue<string>() ?? "",
                ["custom"] = src.StartsWith("./custom/"),
                ["featureMod"] = FeatureMods.Contains(p["name"]!.GetValue<string>()),
                ["bundled"] = BundledVersion(src),
                ["restart"] = RestartPending(p["name"]!.GetValue<string>()),
            });
        }

        var st = ReadState();
        var ssh = SshTool("ssh");

        if (ssh != null)
        {
            foreach (var h in SshHosts().Where(h => AutoSync(st, h)))
            {
                _ = Task.Run(() => SyncChannel.For(h).Warm(ssh));
            }
        }

        return new JsonObject
        {
            ["ok"] = true,
            ["catalog"] = catalog,
            ["theme"] = st["theme"]?.DeepClone(),
            ["options"] = GetOptions()["options"]?.DeepClone(),
            ["restartAny"] = AnyRestartPending(),
            ["calm"] = st["calm"] is JsonObject,
            ["projects"] = st["projects"]?.DeepClone() ?? new JsonArray(),
            ["servers"] = ServerList(),
            ["root"] = Root,
        };
    }

    // ---------- SSH servers ----------

    static readonly Regex HostRx = new("^[A-Za-z0-9][A-Za-z0-9._-]*$");

    static string? SshTool(string name)
    {
        var sys = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "System32", "OpenSSH", name + ".exe");

        return File.Exists(sys) ? sys : FindExe(name);
    }

    static List<string> SshHosts()
    {
        var hosts = new List<string>();
        var cfg = Path.Combine(Home, ".ssh", "config");

        if (!File.Exists(cfg))
        {
            return hosts;
        }

        foreach (var raw in File.ReadAllLines(cfg))
        {
            var m = Regex.Match(raw.Trim(), @"^Host[\s=]+(.+)$", RegexOptions.IgnoreCase);

            if (!m.Success)
            {
                continue;
            }

            foreach (var h in m.Groups[1].Value.Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries))
            {
                if (HostRx.IsMatch(h) && !hosts.Contains(h))
                {
                    hosts.Add(h);
                }
            }
        }

        return hosts;
    }

    static JsonArray ServerList()
    {
        var st = ReadState();
        var arr = new JsonArray();

        foreach (var h in SshHosts())
        {
            LastSync.TryGetValue(h, out var last);

            arr.Add(new JsonObject
            {
                ["host"] = h,
                ["auto"] = AutoSync(st, h),
                ["last"] = last?.DeepClone(),
            });
        }

        return arr;
    }

    static async Task<JsonNode> Servers() => await Task.FromResult(new JsonObject { ["ok"] = true, ["servers"] = ServerList(), ["ssh"] = SshTool("ssh") != null });

    static async Task<(int Code, string Out)> Ssh(string host, string script, int timeoutMs = 60000)
    {
        var ssh = SshTool("ssh") ?? throw new Exception("OpenSSH (ssh.exe) was not found.");

        return await Run(ssh, new[] { "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", host, "bash", "-s" }, timeoutMs, null, script.Replace("\r\n", "\n"));
    }

    static void CheckHost(string host)
    {
        if (!HostRx.IsMatch(host) || !SshHosts().Contains(host))
        {
            throw new Exception("That host isn't in your SSH config.");
        }
    }

    const string FindBinary = """
B=$(find "$HOME"/.claude/remote/ccd-cli -maxdepth 1 -type f -name '[0-9]*' 2>/dev/null | sort -V | tail -1)
[ -n "$B" ] && [ -x "$B" ] || B=$(command -v claude)
""";

    static async Task<JsonNode> ServerStatus(string host)
    {
        CheckHost(host);
        var script = FindBinary + """

echo "BIN=$B"
[ -n "$B" ] && echo "VER=$("$B" --version 2>/dev/null | head -1)"
[ -n "$B" ] && echo "LIST=$("$B" plugin list --json 2>/dev/null | tr -d '\n')"
echo "LIVE=$(ls "$HOME"/.claude/my-mods/live 2>/dev/null | tr '\n' ' ')"
""";
        var (code, o) = await Ssh(host, script, 40000);

        if (code != 0 && !o.Contains("BIN="))
        {
            return Fail("Couldn't connect: " + o.Split('\n').FirstOrDefault(l => l.Length > 0), o);
        }

        string Line(string key) => o.Split('\n').Select(l => l.Trim()).FirstOrDefault(l => l.StartsWith(key + "="))?[(key.Length + 1)..] ?? "";
        var mods = new JsonArray();

        try
        {
            foreach (var p in JsonNode.Parse(Line("LIST"))!.AsArray())
            {
                var id = p!["id"]!.GetValue<string>();

                if (id.EndsWith("@" + Market))
                {
                    mods.Add(new JsonObject { ["id"] = id, ["version"] = p["version"]?.GetValue<string>(), ["enabled"] = p["enabled"]?.GetValue<bool>() ?? true });
                }
            }
        }
        catch (Exception noteEx) { Note(noteEx); }

        return new JsonObject { ["ok"] = true, ["host"] = host, ["bin"] = Line("BIN"), ["version"] = Line("VER"), ["mods"] = mods, ["live"] = Line("LIVE") };
    }

    static string LiveScript()
    {
        var sb = new StringBuilder("set -e\nmkdir -p \"$HOME/.claude/my-mods/live\"\n");
        var (files, complete) = LiveSnapshot();
        var names = new List<string>();

        foreach (var (name, json) in files)
        {
            names.Add(name);
            var marker = "CMM_EOF_" + Guid.NewGuid().ToString("N");
            sb.Append("cat > \"$HOME/.claude/my-mods/live/").Append(name).Append(".tmp\" <<'").Append(marker).Append("'\n")
              .Append(json).Append('\n').Append(marker).Append('\n')
              .Append("mv \"$HOME/.claude/my-mods/live/").Append(name).Append(".tmp\" \"$HOME/.claude/my-mods/live/").Append(name).Append("\"\n");
        }

        // the server keeps only the files that exist here (names are checked above, so they need no quoting)
        if (!complete)
        {
            return sb.ToString();
        }

        sb.Append("for f in \"$HOME\"/.claude/my-mods/live/*.json; do [ -e \"$f\" ] || continue; case \" ")
          .Append(string.Join(' ', names)).Append(" \" in *\" ${f##*/} \"*) ;; *) rm -f -- \"$f\";; esac; done\n");

        return sb.ToString();
    }

    static readonly Regex LiveName = new(@"^[A-Za-z0-9][A-Za-z0-9._-]*\.json$");

    // Every settings file to send, and whether that is all of them (nothing unreadable was skipped).
    static (IReadOnlyList<(string Name, string Json)> Files, bool Complete) LiveSnapshot()
    {
        var files = new List<(string Name, string Json)>();
        var complete = true;

        if (!Directory.Exists(LiveDir))
        {
            return (files, true);
        }

        foreach (var f in Directory.GetFiles(LiveDir, "*.json"))
        {
            var name = Path.GetFileName(f);

            if (!LiveName.IsMatch(name))
            {
                continue; // never sent, so never part of the server's set either
            }

            try
            {
                if (new FileInfo(f).Length > 300_000)
                {
                    complete = false;
                    continue;
                }

                files.Add((name, File.ReadAllText(f)));
            }
            catch (Exception ex)
            {
                Note(ex);
                complete = false;
            }
        }

        return (files, complete);
    }

    static readonly ConcurrentDictionary<string, SemaphoreSlim> SyncLocks = new();

    // One sync per server at a time, whoever asks (auto-sync, Sync now, Repair), so an older
    // fallback copy can never land after a newer one.
    static async Task<bool> SyncLive(string host)
    {
        var gate = SyncLocks.GetOrAdd(host, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync();

        try
        {
            return await SyncLiveNow(host);
        }
        finally
        {
            gate.Release();
        }
    }

    static async Task<bool> SyncLiveNow(string host)
    {
        var ssh = SshTool("ssh");

        if (ssh != null && await SyncChannel.For(host).SendConfirmed(ssh, LiveSnapshot, 6000))
        {
            LastSync[host] = new JsonObject { ["ok"] = true, ["at"] = DateTime.Now.ToString("HH:mm:ss"), ["message"] = "Synced" };

            return true;
        }

        try
        {
            var (code, o) = await Ssh(host, LiveScript(), 30000);
            var ok = code == 0;
            LastSync[host] = new JsonObject { ["ok"] = ok, ["at"] = DateTime.Now.ToString("HH:mm:ss"), ["message"] = ok ? "Synced" : o.Split('\n').FirstOrDefault(l => l.Length > 0) ?? "Failed" };

            return ok;
        }
        catch (Exception ex)
        {
            LastSync[host] = new JsonObject { ["ok"] = false, ["at"] = DateTime.Now.ToString("HH:mm:ss"), ["message"] = ex.Message };

            return false;
        }
    }

    static FileSystemWatcher? liveWatcher;
    static System.Threading.Timer? liveDebounce;

    // Settings files edited or deleted by hand (or the whole folder removed) reach the servers as well.
    static int watchFailures;

    public static void WatchLive()
    {
        try
        {
            var dir = Path.Combine(ClaudeDir, "my-mods");
            Directory.CreateDirectory(dir);
            liveDebounce ??= new System.Threading.Timer(_ => TriggerSync());
            liveWatcher = new FileSystemWatcher(dir) { IncludeSubdirectories = true, NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName | NotifyFilters.LastWrite };
            FileSystemEventHandler onChange = (_, e) =>
            {
                Interlocked.Exchange(ref watchFailures, 0); // events arrive: the watcher is healthy

                if (e.FullPath.StartsWith(LiveDir, StringComparison.OrdinalIgnoreCase) && !e.FullPath.EndsWith(".tmp", StringComparison.OrdinalIgnoreCase))
                {
                    liveDebounce?.Change(600, Timeout.Infinite);
                }
            };
            liveWatcher.Changed += onChange;
            liveWatcher.Created += onChange;
            liveWatcher.Deleted += onChange;
            liveWatcher.Renamed += (s, e) => onChange(s, e);
            liveWatcher.Error += (_, e) =>
            {
                // overflow or the folder went away: start a fresh watcher and resync once
                Note(e.GetException());
                RestartWatch();
            };
            liveWatcher.EnableRaisingEvents = true;
        }
        catch (Exception ex)
        {
            Note(ex);
            RestartWatch();
        }
    }

    static int restarting;

    // Tries again after 1, 2, 4… up to 60 seconds, for as long as the manager runs. Only one restart
    // is ever in flight, however many errors arrive; the wait grows until the watcher sees events again.
    static void RestartWatch()
    {
        if (Interlocked.Exchange(ref restarting, 1) == 1)
        {
            return;
        }

        var old = liveWatcher;
        liveWatcher = null;

        try { old?.Dispose(); } catch (Exception ex) { Note(ex); }

        var wait = Math.Min(60_000, 1000 << Math.Min(Interlocked.Increment(ref watchFailures) - 1, 6));
        Task.Delay(wait).ContinueWith(_ =>
        {
            Volatile.Write(ref restarting, 0);
            WatchLive();
            TriggerSync();
        });
    }

    // Pushes the current live settings to every server that has auto-sync on, without blocking the caller.
    // Never throws: it runs from timers and file-watcher events, where an exception would end the
    // manager (a locked ~/.ssh/config, or a hand-edited state.json with an odd value).
    static void TriggerSync()
    {
        try
        {
            var st = ReadState();

            foreach (var h in SshHosts().Where(h => AutoSync(st, h)))
            {
                QueueSync(h);
            }
        }
        catch (Exception ex)
        {
            Note(ex);
        }
    }

    // Whether a server has auto-sync on; anything but a JSON true (a hand-edited value) counts as off.
    static bool AutoSync(JsonObject st, string host)
    {
        try
        {
            return st["servers"] is JsonObject servers && servers[host] is JsonObject entry && entry["auto"] is JsonValue v && v.TryGetValue<bool>(out var on) && on;
        }
        catch (Exception)
        {
            return false;
        }
    }

    // One sync at a time per server. Changes that arrive meanwhile merge into a single follow-up sync,
    // which sends the newest files, so dragging a slider never piles up ssh processes or lets an older
    // sync land after a newer one. 0 = idle, 1 = syncing, 2 = syncing and more changes waiting.
    static readonly ConcurrentDictionary<string, int> SyncState = new();

    static void QueueSync(string host)
    {
        while (true)
        {
            var cur = SyncState.GetOrAdd(host, 0);

            if (cur == 0 && SyncState.TryUpdate(host, 1, 0))
            {
                _ = Task.Run(() => SyncLoop(host));

                return;
            }

            if (cur == 1 && SyncState.TryUpdate(host, 2, 1) || cur == 2)
            {
                return;
            }
        }
    }

    static async Task SyncLoop(string host)
    {
        while (true)
        {
            try
            {
                await SyncLive(host);
            }
            catch (Exception ex)
            {
                Note(ex);
            }

            if (SyncState.TryUpdate(host, 1, 2))
            {
                continue;
            }

            if (SyncState.TryUpdate(host, 0, 1))
            {
                return;
            }
        }
    }

    static async Task<JsonNode> ServerSync(string host)
    {
        CheckHost(host);
        var ok = await SyncLive(host);

        return ok ? Ok("Settings synced to " + host + ". Sessions there pick them up within about 2 seconds.") : Fail("Couldn't sync to " + host + ".", LastSync[host]["message"]?.GetValue<string>());
    }

    static JsonNode ServerAuto(string host, bool on, bool syncNow = true)
    {
        CheckHost(host);

        lock (StateLock)
        {
            var st = ReadState();
            var servers = st["servers"] as JsonObject ?? new JsonObject();
            var entry = servers[host] as JsonObject;

            if (entry == null)
            {
                entry = new JsonObject();
                servers[host] = entry;
            }

            entry["auto"] = on;
            st["servers"] = servers;
            WriteState(st);
        }

        if (on && syncNow)
        {
            QueueSync(host);
        }

        return Ok(on ? "Auto-sync is on for " + host + "." : "Auto-sync is off for " + host + ".");
    }

    static async Task<JsonNode> ServerInstall(string host)
    {
        CheckHost(host);
        var scp = SshTool("scp") ?? throw new Exception("OpenSSH (scp.exe) was not found.");
        var log = new StringBuilder();
        ExtractBuiltins();

        // Which bundled mods to install there: the ones installed here, or all of them.
        var names = new List<string>();
        var (_, list) = await Claude("plugin", "list", "--json");

        try
        {
            foreach (var p in JsonNode.Parse(list)!.AsArray())
            {
                var id = p!["id"]!.GetValue<string>();

                if (id.EndsWith("@" + Market) && Builtins.Contains(id[..^(Market.Length + 1)]))
                {
                    names.Add(id[..^(Market.Length + 1)]);
                }
            }
        }
        catch (Exception noteEx) { Note(noteEx); }

        if (names.Count == 0)
        {
            names.AddRange(new[] { "pink-composer", "u" });
        }

        var stage = Path.Combine(Path.GetTempPath(), "cmm-stage-" + Guid.NewGuid().ToString("N"));
        var dst = Path.Combine(stage, Market);

        try
        {
            // Copy an allowlist only: the marketplace manifest (bundled mods only) and the bundled mod folders.
            Directory.CreateDirectory(Path.Combine(dst, ".claude-plugin"));
            var manifest = JsonNode.Parse(File.ReadAllText(Path.Combine(Root, ".claude-plugin", "marketplace.json")))!.AsObject();
            var kept = new JsonArray();

            foreach (var p in manifest["plugins"]?.AsArray() ?? new JsonArray())
            {
                var n = p?["name"]?.GetValue<string>() ?? "";

                if (Builtins.Contains(n))
                {
                    kept.Add(p!.DeepClone());
                }
            }

            manifest["plugins"] = kept;
            File.WriteAllText(Path.Combine(dst, ".claude-plugin", "marketplace.json"), manifest.ToJsonString(Pretty));

            foreach (var b in Builtins)
            {
                if (Directory.Exists(Path.Combine(Root, b)))
                {
                    CopyDir(Path.Combine(Root, b), Path.Combine(dst, b));
                }
            }

            var (c1, o1) = await Ssh(host, "mkdir -p \"$HOME/.claude/my-mods\" && rm -rf \"$HOME/.claude/my-mods/" + Market + ".new\"", 30000);
            log.AppendLine(o1);

            if (c1 != 0)
            {
                return Fail("Couldn't reach " + host + ".", log.ToString());
            }

            var (c2, o2) = await Run(scp, new[] { "-q", "-r", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", Market, host + ":.claude/my-mods/" + Market + ".new" }, 180000, stage);
            log.AppendLine(o2);

            if (c2 != 0)
            {
                return Fail("Copying the mods to " + host + " failed.", log.ToString());
            }
        }
        finally
        {
            try { Directory.Delete(stage, true); } catch (Exception noteEx) { Note(noteEx); }
        }

        var script = FindBinary + """

[ -n "$B" ] || { echo "NO_CLAUDE"; exit 3; }
echo "using $B ($("$B" --version 2>&1 | head -1))"
M="$HOME/.claude/my-mods"
# an earlier run that died mid-swap: put the last good copy back before anything else
[ ! -d "$M/pinkmods" ] && [ -d "$M/pinkmods.old" ] && mv "$M/pinkmods.old" "$M/pinkmods"
rm -rf "$M/pinkmods.old"
[ -d "$M/pinkmods" ] && mv "$M/pinkmods" "$M/pinkmods.old"
mv "$M/pinkmods.new" "$M/pinkmods" || { echo "FAIL swap"; [ -d "$M/pinkmods.old" ] && mv "$M/pinkmods.old" "$M/pinkmods"; exit 4; }
fail=0
if "$B" plugin marketplace list --json 2>/dev/null | grep -q '"pinkmods"'; then out=$("$B" plugin marketplace update pinkmods 2>&1); rc=$?; else out=$("$B" plugin marketplace add "$M/pinkmods" 2>&1); rc=$?; fi
echo "marketplace: $(echo "$out" | tail -1)"
[ $rc -ne 0 ] && { echo "FAIL marketplace"; fail=1; }
for n in __NAMES__; do
  if "$B" plugin list --json 2>/dev/null | grep -q "\"$n@pinkmods\""; then out=$("$B" plugin update "$n@pinkmods" 2>&1); rc=$?; else out=$("$B" plugin install "$n@pinkmods" --scope user 2>&1); rc=$?; fi
  echo "$n: $(echo "$out" | tail -1)"
  [ $rc -ne 0 ] && { echo "FAIL $n"; fail=1; }
done
if [ $fail -ne 0 ]; then
  rm -rf "$M/pinkmods.bad"; mv "$M/pinkmods" "$M/pinkmods.bad" 2>/dev/null
  if [ -d "$M/pinkmods.old" ]; then
    mv "$M/pinkmods.old" "$M/pinkmods"
    "$B" plugin marketplace update pinkmods >/dev/null 2>&1
    echo "rolled back the marketplace folder; mods updated before the failure keep their new version"
  else
    "$B" plugin marketplace remove pinkmods >/dev/null 2>&1
    echo "first install failed: removed the half-registered marketplace"
  fi
  exit 5
fi
rm -rf "$M/pinkmods.old"
""".Replace("__NAMES__", string.Join(' ', names.Where(n => NameRx.IsMatch(n))));
        var (c3, o3) = await Ssh(host, script, 240000);
        log.AppendLine(o3);

        if (c3 != 0 || o3.Contains("FAIL "))
        {
            return Fail(o3.Contains("NO_CLAUDE") ? "Claude Code isn't installed on " + host + "." : "Installing on " + host + " failed.", log.ToString());
        }

        await SyncLive(host);
        ServerAuto(host, true, syncNow: false);

        return Ok("Installed on " + host + ". Start a new session there to load the mods (auto-sync is on for live changes).", log.ToString());
    }
}
