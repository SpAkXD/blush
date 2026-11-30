using System.Globalization;
using System.Text;
using System.Text.Json.Nodes;
using Spectre.Console;

namespace ClaudeModManager;

// Claude Code in the terminal: its colour theme, a status line and the spinner.
static partial class Term
{
    static async Task TerminalScreen()
    {
        string? note = null;

        while (true)
        {
            var t = await Call("terminalGet");
            Header(null, "Claude Code in the terminal");

            if (!IsOk(t))
            {
                Report(t);
                Pause();
                return;
            }

            TerminalSummary(t);

            if (note != null)
            {
                AnsiConsole.MarkupLine(note);
                AnsiConsole.WriteLine();
            }

            var status = B(t, "statusLine");
            var cute = B(t, "cuteVerbs");
            var tips = B(t, "tips");
            var calm = B(t, "reducedMotion");
            var c = Pick("Change something:",
                "Use my Blush colours (and follow changes)",
                "Pick a preset for the terminal",
                "Choose terminal colours",
                "Use Claude Code's own colours",
                status ? "Status line: on (turn off)" : "Status line: off (turn on)",
                cute ? "Fun spinner words: on (turn off)" : "Fun spinner words: off (turn on)",
                tips ? "Spinner tips: on (turn off)" : "Spinner tips: off (turn on)",
                calm ? "Reduce motion: on (turn off)" : "Reduce motion: off (turn on)",
                "Back");

            JsonNode? r = null;

            switch (c)
            {
                case "Back":
                    return;
                case "Use my Blush colours (and follow changes)":
                    r = await Call("terminalTheme", new JsonObject { ["mode"] = "follow" });
                    break;
                case "Pick a preset for the terminal":
                    var p = Pick("Preset:", Presets.Keys.ToArray());
                    r = await Call("terminalTheme", new JsonObject { ["mode"] = "colors", ["label"] = p, ["accent"] = Presets[p][0], ["bg"] = Presets[p][1], ["panel"] = Presets[p][2] });
                    break;
                case "Choose terminal colours":
                    var cur = t["colors"];
                    r = await Call("terminalTheme", new JsonObject
                    {
                        ["mode"] = "colors",
                        ["label"] = "Custom",
                        ["accent"] = AskHex("Accent (Claude's colour, borders)", S(cur, "accent", acc)),
                        ["bg"] = AskHex("Dark tint (message backgrounds)", S(cur, "bg", "#140910")),
                        ["panel"] = AskHex("Panel (selection, highlights)", S(cur, "panel", "#5a3049")),
                    });
                    break;
                case "Use Claude Code's own colours":
                    r = await Call("terminalTheme", new JsonObject { ["mode"] = "off" });
                    break;
                default:
                    if (c.StartsWith("Status line"))
                    {
                        if (!status && S(t, "otherStatusLine").Length > 0 &&
                            !AnsiConsole.Confirm("You already have a status line (" + Markup.Escape(S(t, "otherStatusLine")) + "). Replace it? Blush puts it back when you turn its own off."))
                        {
                            continue;
                        }

                        r = await Call("terminalStatus", new JsonObject { ["on"] = !status, ["exe"] = Environment.ProcessPath });
                    }
                    else if (c.StartsWith("Fun spinner"))
                    {
                        r = await Call("terminalSpinner", new JsonObject { ["cuteVerbs"] = !cute });
                    }
                    else if (c.StartsWith("Spinner tips"))
                    {
                        r = await Call("terminalSpinner", new JsonObject { ["tips"] = !tips });
                    }
                    else
                    {
                        r = await Call("terminalSpinner", new JsonObject { ["reducedMotion"] = !calm });
                    }

                    break;
            }

            note = r == null ? null : (IsOk(r) ? "[green]✓[/] " : "[red]✗[/] ") + Markup.Escape(S(r, "message"));
        }
    }

    static void TerminalSummary(JsonNode t)
    {
        var cols = t["colors"];
        var a = S(cols, "accent", acc);
        var colours = !B(t, "blushTheme")
            ? "Claude Code's own (" + Markup.Escape(S(t, "theme", "dark")) + ")"
            : B(t, "follow")
                ? "Blush, following your desktop colours"
                : "Blush (" + Markup.Escape(S(cols, "label", "Custom")) + ")";

        var grid = new Grid().AddColumn().AddColumn();
        grid.AddRow("[grey]Colours[/]", colours);

        if (B(t, "blushTheme") && IsHex(a))
        {
            grid.AddRow("[grey]Preview[/]", $"[{a}]✻ Blushing…[/]  [{a}]╭──────────╮[/]  [{a}]●[/] [grey]Claude's colour, prompt border, highlights[/]");
        }

        grid.AddRow("[grey]Status line[/]", B(t, "statusLine")
            ? "on · model, folder, branch, context and usage"
            : S(t, "otherStatusLine").Length > 0 ? "[grey]your own: " + Markup.Escape(S(t, "otherStatusLine")) + "[/]" : "off");
        grid.AddRow("[grey]Spinner words[/]", B(t, "cuteVerbs") ? "fun (Blushing, Sparkling, Doodling…)" : "Claude Code's own");
        grid.AddRow("[grey]Spinner tips[/]", B(t, "tips") ? "on" : "off");
        grid.AddRow("[grey]Reduce motion[/]", B(t, "reducedMotion") ? "on" : "off");
        AnsiConsole.Write(new Panel(grid).Header("Claude Code in the terminal").Border(BoxBorder.Rounded).BorderColor(Color.Grey35));
        Hint("Terminal Claude Code can't draw backgrounds or animations: the background is your terminal app's own.");
        Hint("Colour changes reach open sessions by themselves (the first time, restart Claude Code once). The rest apply to new sessions.");
        AnsiConsole.WriteLine();
    }

    static async Task<int> TerminalCommand(string[] rest)
    {
        if (rest.Length == 0)
        {
            var t = await Call("terminalGet");
            TerminalSummary(t);
            Hint("blush-term terminal follow | <preset> | accent=#.. bg=#.. panel=#.. | off");
            Hint("blush-term terminal statusline on|off · spinner on|off · tips on|off · motion reduce|normal");
            return IsOk(t) ? 0 : 1;
        }

        var w = rest[0].ToLowerInvariant();
        var v = rest.Length > 1 ? rest[1] : "on";

        switch (w)
        {
            case "follow":
                return Done(await Call("terminalTheme", new JsonObject { ["mode"] = "follow" }));
            case "off" or "default":
                return Done(await Call("terminalTheme", new JsonObject { ["mode"] = "off" }));
            case "statusline" or "status":
                return Done(await Call("terminalStatus", new JsonObject { ["on"] = OnOff(v), ["exe"] = Environment.ProcessPath }));
            case "spinner" or "verbs":
                return Done(await Call("terminalSpinner", new JsonObject { ["cuteVerbs"] = OnOff(v) }));
            case "tips":
                return Done(await Call("terminalSpinner", new JsonObject { ["tips"] = OnOff(v) }));
            case "motion":
                return Done(await Call("terminalSpinner", new JsonObject { ["reducedMotion"] = v.ToLowerInvariant() is "reduce" or "reduced" or "on" or "calm" }));
        }

        if (Presets.TryGetValue(w, out var p))
        {
            var name = Presets.Keys.First(k => k.Equals(w, StringComparison.OrdinalIgnoreCase));
            return Done(await Call("terminalTheme", new JsonObject { ["mode"] = "colors", ["label"] = name, ["accent"] = p[0], ["bg"] = p[1], ["panel"] = p[2] }));
        }

        var colors = new JsonObject { ["mode"] = "colors", ["label"] = "Custom", ["accent"] = acc, ["bg"] = "#140910", ["panel"] = "#5a3049" };

        foreach (var arg in rest)
        {
            var kv = arg.Split('=', 2);

            if (kv.Length != 2 || !IsHex(kv[1]) || kv[0] is not ("accent" or "bg" or "panel"))
            {
                Err($"Didn't understand \"{arg}\". Try: blush-term terminal Mint, or accent=#e0338a bg=#140910 panel=#5a3049");
                return 1;
            }

            colors[kv[0]] = kv[1].ToLowerInvariant();
        }

        return Done(await Call("terminalTheme", colors));
    }

    // ---------- the status line Claude Code runs ----------

    // Reads the session JSON Claude Code pipes in and prints one coloured line. Must be quick and
    // must always exit 0, or Claude Code shows nothing.
    static int StatusLine()
    {
        try
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            // Read the bytes as UTF-8 (the console's own code page would garble folder names like
            // "Práce"), dropping a byte order mark if a shell added one.
            string input = "{}";

            if (Console.IsInputRedirected)
            {
                using var reader = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false), detectEncodingFromByteOrderMarks: true);
                input = reader.ReadToEnd().TrimStart('﻿').Trim();
            }
            var j = JsonNode.Parse(input.Length > 0 ? input : "{}");
            var accent = Backend.StatusAccent();
            var color = Environment.GetEnvironmentVariable("NO_COLOR") == null;
            string Fg(string hex, string text) => color ? $"\u001b[38;2;{Convert.ToInt32(hex[1..3], 16)};{Convert.ToInt32(hex[3..5], 16)};{Convert.ToInt32(hex[5..7], 16)}m{text}\u001b[0m" : text;
            string Dim(string text) => color ? $"\u001b[2m{text}\u001b[0m" : text;
            string Level(double pct, string text) => Fg(pct >= 85 ? "#ff6b6b" : pct >= 60 ? "#f0c35a" : "#9be3b5", text);

            var parts = new List<string>();
            var model = j?["model"]?["display_name"]?.ToString();
            parts.Add(Fg(accent, "✿") + " " + (model ?? "Claude"));

            var dir = j?["workspace"]?["current_dir"]?.ToString() ?? j?["cwd"]?.ToString();

            if (!string.IsNullOrEmpty(dir))
            {
                var name = Path.GetFileName(dir.TrimEnd('/', '\\'));
                var branch = GitBranch(dir);
                parts.Add(name + (branch == null ? "" : Dim(" (" + branch + ")")));
            }

            if (j?["context_window"]?["used_percentage"] is JsonValue cv && cv.TryGetValue<double>(out var ctx))
            {
                parts.Add(Level(ctx, $"ctx {ctx:0}%"));
            }

            // Usage: Claude Code's own numbers, or before the first reply the ones the u mod saved.
            var saved = j?["rate_limits"] is JsonObject ? null : Backend.SavedUsage();

            foreach (var (key, label) in new[] { ("five_hour", "5h"), ("seven_day", "week") })
            {
                double? used = null;
                long? at = null;
                var lim = j?["rate_limits"]?[key];

                if (lim?["used_percentage"] is JsonValue uv && uv.TryGetValue<double>(out var u))
                {
                    used = u;
                    at = lim["resets_at"] is JsonValue rv && rv.TryGetValue<long>(out var a) ? a : null;
                }
                else if (saved?.FirstOrDefault(x => x?["kind"]?.ToString() == key) is JsonNode s && s["percentUsed"] is JsonValue sv && sv.TryGetValue<double>(out var su))
                {
                    used = su;
                    at = DateTimeOffset.TryParse(s["resetsAt"]?.ToString(), CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var when) ? when.ToUnixTimeSeconds() : null;
                }

                if (used == null)
                {
                    continue;
                }

                // a window whose reset time has passed has really reset
                var over = at != null && DateTimeOffset.FromUnixTimeSeconds(at.Value) <= DateTimeOffset.UtcNow;
                var pct = over ? 0 : used.Value;
                var reset = at == null || over ? "" : Until(at.Value);
                parts.Add(Level(pct, $"{label} {pct:0}%") + (reset.Length > 0 ? Dim(" " + reset) : ""));
            }

            Console.Out.Write(string.Join(Dim(" · "), parts));
        }
        catch (Exception ex)
        {
            Console.Out.Write("✿ Blush");
            Backend.Note(ex);
        }

        return 0;
    }

    static string Until(long epochSeconds)
    {
        var left = DateTimeOffset.FromUnixTimeSeconds(epochSeconds) - DateTimeOffset.UtcNow;

        if (left <= TimeSpan.Zero)
        {
            return "";
        }

        // Two units (1h 55m, 3d 19h): the reset moment is UTC, so this is right in every time zone.
        var minutes = Math.Max(1, (int)Math.Floor(left.TotalMinutes));

        if (minutes < 60)
        {
            return $"{minutes}m";
        }

        var hours = minutes / 60;

        if (hours < 24)
        {
            return minutes % 60 == 0 ? $"{hours}h" : $"{hours}h {minutes % 60}m";
        }

        return hours % 24 == 0 ? $"{hours / 24}d" : $"{hours / 24}d {hours % 24}h";
    }

    // The branch from .git/HEAD, without starting git (the status line runs after every reply).
    static string? GitBranch(string dir)
    {
        try
        {
            for (var d = new DirectoryInfo(dir); d != null; d = d.Parent)
            {
                var git = Path.Combine(d.FullName, ".git");
                string? head = null;

                if (Directory.Exists(git))
                {
                    head = Path.Combine(git, "HEAD");
                }
                else if (File.Exists(git))
                {
                    var line = File.ReadAllText(git).Trim();

                    if (line.StartsWith("gitdir:"))
                    {
                        var gd = line[7..].Trim();
                        head = Path.Combine(Path.IsPathRooted(gd) ? gd : Path.Combine(d.FullName, gd), "HEAD");
                    }
                }

                if (head != null)
                {
                    var h = File.Exists(head) ? File.ReadAllText(head).Trim() : "";

                    return h.StartsWith("ref: refs/heads/") ? h[16..] : h.Length >= 7 ? h[..7] : null;
                }
            }
        }
        catch (Exception ex)
        {
            Backend.Note(ex);
        }

        return null;
    }
}
