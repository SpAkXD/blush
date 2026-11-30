using System.Text.Json.Nodes;

namespace ClaudeModManager;

// Claude Code in a terminal can't draw backdrops, but it reads three official settings:
// a custom colour theme (~/.claude/themes/<slug>.json, watched live), a status line
// command, and spinner words and tips. These commands set them, remember what was
// there before, and put it back when switched off. Shared by the window and blush-term.
static partial class Backend
{
    const string TermSlug = "blush";

    static string SettingsFile => Path.Combine(ClaudeDir, "settings.json");
    static string TermThemeFile => Path.Combine(ClaudeDir, "themes", TermSlug + ".json");

    static readonly string[] CuteVerbs =
    {
        "Blushing", "Sparkling", "Doodling", "Daydreaming", "Twirling", "Glittering",
        "Petal-pushing", "Humming", "Swirling", "Glowing", "Fluttering", "Sketching",
    };

    // ---------- settings.json, read and written whole ----------

    static readonly object SettingsLock = new();

    static JsonObject ReadSettings()
    {
        if (!File.Exists(SettingsFile))
        {
            return new JsonObject();
        }

        try
        {
            return JsonNode.Parse(File.ReadAllText(SettingsFile))?.AsObject() ?? new JsonObject();
        }
        catch (Exception ex)
        {
            throw new Exception("Your Claude Code settings file (" + SettingsFile + ") isn't valid JSON, so Blush won't touch it. Fix it first. " + ex.Message);
        }
    }

    static void WriteSettings(JsonObject s)
    {
        Directory.CreateDirectory(ClaudeDir);
        var tmp = SettingsFile + "." + Guid.NewGuid().ToString("N")[..8] + ".tmp";
        File.WriteAllText(tmp, s.ToJsonString(Pretty));

        if (File.Exists(SettingsFile))
        {
            try { File.Copy(SettingsFile, SettingsFile + ".blush-backup", true); } catch (Exception ex) { Note(ex); }
        }

        File.Move(tmp, SettingsFile, true);
    }

    static JsonObject TermState(JsonObject st) =>
        st["terminal"] as JsonObject ?? (JsonObject)(st["terminal"] = new JsonObject());

    // ---------- what is set now ----------

    static JsonNode TerminalGet()
    {
        var s = ReadSettings();
        JsonObject t;

        lock (StateLock)
        {
            t = (JsonObject)TermState(ReadState()).DeepClone();
        }

        var theme = s["theme"]?.ToString() ?? "dark";
        var status = s["statusLine"]?["command"]?.ToString() ?? "";
        var verbs = s["spinnerVerbs"]?["verbs"]?.AsArray().Select(v => v?.ToString()).ToList() ?? new List<string?>();

        return new JsonObject
        {
            ["ok"] = true,
            ["theme"] = theme,
            ["blushTheme"] = theme == "custom:" + TermSlug,
            ["follow"] = t["follow"]?.GetValue<bool>() ?? false,
            ["colors"] = t["colors"]?.DeepClone(),
            ["statusLine"] = status.Contains("blush-term", StringComparison.OrdinalIgnoreCase),
            ["otherStatusLine"] = status.Length > 0 && !status.Contains("blush-term", StringComparison.OrdinalIgnoreCase) ? status : null,
            ["cuteVerbs"] = verbs.Contains(CuteVerbs[0]),
            ["tips"] = s["spinnerTipsEnabled"]?.GetValue<bool>() ?? true,
            ["reducedMotion"] = s["prefersReducedMotion"]?.GetValue<bool>() ?? false,
            ["themeFile"] = TermThemeFile,
        };
    }

    // ---------- the colour theme ----------

    // a: {mode: "follow" | "colors" | "off", accent, bg, panel, label}
    static JsonNode TerminalTheme(JsonNode? a)
    {
        var mode = Str(a, "mode");

        lock (SettingsLock)
        {
            var s = ReadSettings();
            JsonObject st;

            lock (StateLock)
            {
                st = ReadState();
            }

            var t = TermState(st);
            var current = s["theme"]?.ToString();

            if (mode == "off")
            {
                var back = t["prevTheme"]?.ToString();

                if (current == "custom:" + TermSlug)
                {
                    if (string.IsNullOrEmpty(back)) s.Remove("theme"); else s["theme"] = back;
                    WriteSettings(s);
                }

                t["follow"] = false;
                SaveTermState(t);

                return Ok("Claude Code in the terminal is back to " + (string.IsNullOrEmpty(back) ? "its default theme" : back) + ".");
            }

            string accent, bg, panel, label;

            if (mode == "follow")
            {
                var th = st["theme"];
                accent = th?["accent"]?.ToString() ?? "#e0338a";
                bg = th?["bg"]?.ToString() ?? "#140910";
                panel = th?["panel"]?.ToString() ?? "#5a3049";
                label = th?["label"]?.ToString() ?? "Pink";
            }
            else
            {
                accent = Str(a, "accent");
                bg = Str(a, "bg");
                panel = Str(a, "panel");
                label = Str(a, "label") is { Length: > 0 } l ? l : "Custom";
            }

            if (!new[] { accent, bg, panel }.All(IsHexColor))
            {
                return Fail("Colours must look like #e0338a.");
            }

            WriteTermTheme(accent, bg, panel, label);

            if (current != "custom:" + TermSlug)
            {
                t["prevTheme"] = current;
                s["theme"] = "custom:" + TermSlug;
                WriteSettings(s);
            }

            t["follow"] = mode == "follow";
            t["colors"] = new JsonObject { ["accent"] = accent, ["bg"] = bg, ["panel"] = panel, ["label"] = label };
            SaveTermState(t);

            return Ok(mode == "follow"
                ? "Claude Code in the terminal now uses your Blush colours and follows every change you make to them."
                : "Claude Code in the terminal now uses these colours. Open sessions update by themselves.");
        }
    }

    static void SaveTermState(JsonObject t)
    {
        lock (StateLock)
        {
            var st = ReadState();
            st["terminal"] = t.DeepClone();
            WriteState(st);
        }
    }

    static bool IsHexColor(string s) => s.Length == 7 && s[0] == '#' && s.Skip(1).All(Uri.IsHexDigit);

    // Called after the desktop theme changes: a terminal theme set to follow it is rewritten.
    static void FollowTerminal(JsonObject applied)
    {
        try
        {
            JsonObject t;

            lock (StateLock)
            {
                t = TermState(ReadState());
            }

            if (t["follow"]?.GetValue<bool>() != true)
            {
                return;
            }

            var accent = applied["accent"]?.ToString() ?? "";
            var bg = applied["bg"]?.ToString() ?? "";
            var panel = applied["panel"]?.ToString() ?? "";

            if (new[] { accent, bg, panel }.All(IsHexColor))
            {
                WriteTermTheme(accent, bg, panel, applied["label"]?.ToString() ?? "Custom");
                t["colors"] = new JsonObject { ["accent"] = accent, ["bg"] = bg, ["panel"] = panel };
                SaveTermState(t);
            }
        }
        catch (Exception ex)
        {
            Note(ex);
        }
    }

    // The terminal draws on the terminal's own background, which Claude Code can't change, so the
    // theme tints what it can: Claude's colour, the prompt border, highlights and message backgrounds.
    static void WriteTermTheme(string accent, string bg, string panel, string label)
    {
        // keep the accent bright enough to read on a dark terminal
        var a = accent;

        for (var i = 0; i < 6 && Luminance(a) < 0.16; i++)
        {
            a = Mix(a, "#ffffff", 0.2);
        }

        var overrides = new JsonObject
        {
            ["claude"] = a,
            ["permission"] = a,
            ["rate_limit_fill"] = a,
            ["promptBorder"] = Mix(a, Mix(panel, "#ffffff", 0.2), 0.45),
            ["suggestion"] = Mix(a, "#ffffff", 0.35),
            ["remember"] = Mix(a, "#ffffff", 0.2),
            ["inactive"] = Mix("#9a9a9a", a, 0.22),
            ["subtle"] = Mix("#6e6e6e", a, 0.2),
            ["userMessageBackground"] = Mix(panel, bg, 0.55),
            ["selectionBg"] = Mix(panel, a, 0.25),
        };

        var theme = new JsonObject
        {
            ["name"] = "Blush (" + (label.Length > 40 ? label[..40] : label) + ")",
            ["base"] = "dark",
            ["overrides"] = overrides,
        };

        var dir = Path.GetDirectoryName(TermThemeFile)!;
        Directory.CreateDirectory(dir);
        var tmp = TermThemeFile + ".tmp";
        File.WriteAllText(tmp, theme.ToJsonString(Pretty));
        File.Move(tmp, TermThemeFile, true);
    }

    static double Luminance(string hex)
    {
        double Ch(int i)
        {
            var v = Convert.ToInt32(hex.Substring(1 + i * 2, 2), 16) / 255.0;

            return v <= 0.04045 ? v / 12.92 : Math.Pow((v + 0.055) / 1.055, 2.4);
        }

        return 0.2126 * Ch(0) + 0.7152 * Ch(1) + 0.0722 * Ch(2);
    }

    static string Mix(string x, string y, double t)
    {
        var p = new int[3];

        for (var i = 0; i < 3; i++)
        {
            var a = Convert.ToInt32(x.Substring(1 + i * 2, 2), 16);
            var b = Convert.ToInt32(y.Substring(1 + i * 2, 2), 16);
            p[i] = (int)Math.Round(a + (b - a) * t);
        }

        return "#" + string.Concat(p.Select(v => Math.Clamp(v, 0, 255).ToString("x2")));
    }

    // ---------- the status line ----------

    // a: {on: bool, exe: path of blush-term to run}
    static JsonNode TerminalStatus(JsonNode? a)
    {
        var on = Bool(a, "on");

        lock (SettingsLock)
        {
            var s = ReadSettings();
            JsonObject t;

            lock (StateLock)
            {
                t = TermState(ReadState());
            }

            var current = s["statusLine"];
            var ours = current?["command"]?.ToString()?.Contains("blush-term", StringComparison.OrdinalIgnoreCase) == true;

            if (!on)
            {
                var restored = false;

                if (ours)
                {
                    if (t["prevStatusLine"] is JsonNode prev)
                    {
                        s["statusLine"] = prev.DeepClone();
                        restored = true;
                    }
                    else
                    {
                        s.Remove("statusLine");
                    }

                    WriteSettings(s);
                }

                t.Remove("prevStatusLine");
                SaveTermState(t);

                return Ok("The Blush status line is off" + (restored ? "; your old one is back." : "."));
            }

            var exe = Str(a, "exe");

            if (exe.Length == 0 || !File.Exists(exe))
            {
                return Fail("blush-term wasn't found to run as the status line.");
            }

            // A copy in the mods folder keeps working if the download is moved or deleted.
            var bin = Path.Combine(ClaudeDir, "my-mods", "bin");
            Directory.CreateDirectory(bin);
            // Always the same name, whatever the download was called (blush-term-windows-x64.exe…).
            var target = Path.Combine(bin, OperatingSystem.IsWindows() ? "blush-term.exe" : "blush-term");

            if (!string.Equals(Path.GetFullPath(exe), Path.GetFullPath(target), StringComparison.OrdinalIgnoreCase))
            {
                try
                {
                    File.Copy(exe, target, true);
                }
                catch (IOException ex)
                {
                    // the copy is running right now (an open session's status line): keep it
                    Note(ex);
                }
            }

            if (!OperatingSystem.IsWindows())
            {
                try { File.SetUnixFileMode(target, File.GetUnixFileMode(target) | UnixFileMode.UserExecute); } catch (Exception ex) { Note(ex); }
            }

            // copies an earlier version left under the download's name
            foreach (var old in Directory.GetFiles(bin, "blush-term*").Where(f => !string.Equals(Path.GetFullPath(f), Path.GetFullPath(target), StringComparison.OrdinalIgnoreCase)))
            {
                try { File.Delete(old); } catch (Exception ex) { Note(ex); }
            }

            if (!ours && current != null)
            {
                t["prevStatusLine"] = current.DeepClone();
            }

            s["statusLine"] = new JsonObject
            {
                ["type"] = "command",
                ["command"] = StatusCommand(target),
                ["padding"] = 0,
            };
            WriteSettings(s);
            SaveTermState(t);

            return Ok("Status line on. It shows up in new and open terminal sessions after Claude's next reply.");
        }
    }

    // On Windows the command runs in Git Bash, or PowerShell without it. Both run "~/path/tool arg"
    // and "C:/path/tool arg"; a quoted path would be a plain string to PowerShell, and Git Bash eats
    // backslashes, so: forward slashes, ~ for the home folder, quotes only when there is a space.
    static string StatusCommand(string exe)
    {
        var full = Path.GetFullPath(exe);
        var rel = Path.GetRelativePath(Home, full);
        var path = !rel.StartsWith("..") && !Path.IsPathRooted(rel) && !rel.Contains(' ')
            ? "~/" + rel.Replace('\\', '/')
            : full.Replace('\\', '/');

        if (path.Contains(' '))
        {
            path = "\"" + path + "\"";
        }

        return path + " statusline";
    }

    // ---------- spinner and motion ----------

    // a: any of {cuteVerbs, tips, reducedMotion}: bool
    static JsonNode TerminalSpinner(JsonNode? a)
    {
        lock (SettingsLock)
        {
            var s = ReadSettings();

            if (a?["cuteVerbs"] is JsonValue cv && cv.TryGetValue<bool>(out var cute))
            {
                if (cute)
                {
                    s["spinnerVerbs"] = new JsonObject { ["mode"] = "append", ["verbs"] = new JsonArray(CuteVerbs.Select(v => (JsonNode)v).ToArray()) };
                }
                else if (s["spinnerVerbs"]?["verbs"]?.AsArray().Any(v => v?.ToString() == CuteVerbs[0]) == true)
                {
                    s.Remove("spinnerVerbs");
                }
            }

            if (a?["tips"] is JsonValue tv && tv.TryGetValue<bool>(out var tips))
            {
                if (tips) s.Remove("spinnerTipsEnabled"); else s["spinnerTipsEnabled"] = false;
            }

            if (a?["reducedMotion"] is JsonValue rv && rv.TryGetValue<bool>(out var rm))
            {
                if (rm) s["prefersReducedMotion"] = true; else s.Remove("prefersReducedMotion");
            }

            WriteSettings(s);

            return Ok("Saved. Claude Code picks it up in new sessions.");
        }
    }

    // The usage the u mod saw last (its store keeps it for the next session), for the status line
    // before Claude Code has numbers of its own (they arrive with the first reply).
    public static JsonArray? SavedUsage()
    {
        try
        {
            var dir = Path.Combine(ClaudeDir, "plugins", "store");

            if (!Directory.Exists(dir))
            {
                return null;
            }

            var file = new DirectoryInfo(dir).GetFiles("u_" + Market + "-*.json").OrderByDescending(f => f.LastWriteTimeUtc).FirstOrDefault();
            var saved = file == null ? null : JsonNode.Parse(File.ReadAllText(file.FullName))?["limits"]?.ToString();

            return saved == null ? null : JsonNode.Parse(saved) as JsonArray;
        }
        catch
        {
            return null;
        }
    }

    // The accent the status line is drawn in: the terminal theme's, else the desktop theme's.
    public static string StatusAccent()
    {
        try
        {
            var st = ReadState();

            return st["terminal"]?["colors"]?["accent"]?.ToString() is { } t && IsHexColor(t) ? t
                : st["theme"]?["accent"]?.ToString() is { } d && IsHexColor(d) ? d
                : "#e0338a";
        }
        catch
        {
            return "#e0338a";
        }
    }
}
