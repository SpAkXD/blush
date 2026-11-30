using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Spectre.Console;

namespace ClaudeModManager;

// Blush in a terminal: the same backend as the window, with arrow-key menus,
// plus one-line commands for scripts (blush-term help).
static partial class Term
{
    static string acc = "#e0338a";

    static readonly Dictionary<string, string[]> Presets = new(StringComparer.OrdinalIgnoreCase)
    {
        ["Pink"] = new[] { "#e0338a", "#140910", "#5a3049" },
        ["Lavender"] = new[] { "#8b6cf0", "#0f0b18", "#3d3260" },
        ["Mint"] = new[] { "#2fbf8f", "#08140f", "#1f3d33" },
        ["Sky"] = new[] { "#3b9cf0", "#080f18", "#203a52" },
        ["Amber"] = new[] { "#e0932f", "#140e07", "#4a3720" },
        ["Mono"] = new[] { "#9aa0a6", "#0e0e10", "#35353b" },
    };

    // Same labels as the window's guard options (tools/check-rules.mjs keeps them in step).
    static readonly Dictionary<string, string> GuardLabels = new()
    {
        ["rmRoot"] = "Recursive delete of roots, home or wildcards",
        ["forcePush"] = "Force push",
        ["resetHard"] = "git reset --hard",
        ["gitClean"] = "git clean -fd",
        ["driveDelete"] = "Delete a whole drive or home",
        ["format"] = "Format or wipe a drive",
        ["diskWrite"] = "Write straight to a disk (dd, mkfs)",
        ["permRoot"] = "chmod/chown -R on a root",
    };

    static async Task<int> Main(string[] args)
    {
        // Claude Code runs this after every reply: answer before anything else loads.
        if (args.Length == 1 && args[0] == "statusline")
        {
            return StatusLine();
        }

        Console.OutputEncoding = Encoding.UTF8;
        Backend.PickFolder = () => Task.FromResult(AskFolder());
        KeyScript.Install();

        try
        {
            if (args.Length == 0)
            {
                if (!AnsiConsole.Profile.Capabilities.Interactive)
                {
                    Help();
                    return 0;
                }

                await Interactive();
                return 0;
            }

            return await Command(args);
        }
        catch (Exception ex)
        {
            Err(ex.Message);
            return 1;
        }
    }

    // ---------- backend calls ----------

    static async Task<JsonNode> Call(string cmd, JsonNode? a = null, string? busy = null)
    {
        if (busy == null || !AnsiConsole.Profile.Capabilities.Interactive)
        {
            return await Backend.Handle(cmd, a);
        }

        JsonNode r = new JsonObject();
        await AnsiConsole.Status()
            .Spinner(Spinner.Known.Dots)
            .SpinnerStyle(Style.Parse(acc))
            .StartAsync(busy, async _ => r = await Backend.Handle(cmd, a));

        return r;
    }

    static bool IsOk(JsonNode? r) => r?["ok"]?.GetValue<bool>() == true;

    static string S(JsonNode? n, string key, string d = "") =>
        n?[key] is JsonValue v && v.TryGetValue<string>(out var s) ? s : d;

    static bool B(JsonNode? n, string key) =>
        n?[key] is JsonValue v && v.TryGetValue<bool>(out var b) && b;

    static double D(JsonNode? n, string key, double d = 0) =>
        n?[key] is JsonValue v && v.TryGetValue<double>(out var x) ? x : d;

    static void Report(JsonNode r)
    {
        var msg = S(r, "message", IsOk(r) ? "Done." : "That didn't work.");

        if (IsOk(r))
        {
            Good(msg);
        }
        else
        {
            Err(msg);
            var log = S(r, "log");

            if (log.Length > 0)
            {
                AnsiConsole.MarkupLine("[grey]" + Markup.Escape(Tail(log, 12)) + "[/]");
            }
        }
    }

    static string Tail(string text, int lines)
    {
        var all = text.Replace("\r", "").Split('\n');

        return string.Join("\n", all.Skip(Math.Max(0, all.Length - lines)));
    }

    // ---------- small output helpers ----------

    static void Good(string msg) => AnsiConsole.MarkupLine($"[green]✓[/] {Markup.Escape(msg)}");

    static void Err(string msg) => AnsiConsole.MarkupLine($"[red]✗[/] {Markup.Escape(msg)}");

    static void Hint(string msg) => AnsiConsole.MarkupLine($"[grey]{Markup.Escape(msg)}[/]");

    static string Swatch(string hex) =>
        IsHex(hex) ? $"[on {hex}]    [/] [grey]{hex}[/]" : "[grey]?[/]";

    static bool IsHex(string s) => s.Length == 7 && s[0] == '#' && s.Skip(1).All(Uri.IsHexDigit);

    static string Pick(string title, params string[] choices) =>
        AnsiConsole.Prompt(new SelectionPrompt<string>()
            .Title(title)
            .PageSize(14)
            .HighlightStyle(Style.Parse(acc + " bold"))
            .AddChoices(choices));

    static void Pause()
    {
        AnsiConsole.MarkupLine("[grey]Press any key to go back.[/]");
        AnsiConsole.Console.Input.ReadKey(true);
    }

    static string? AskFolder()
    {
        var p = AnsiConsole.Prompt(new TextPrompt<string>("Folder that holds [bold].claude-plugin/plugin.json[/] (empty to cancel):").AllowEmpty());

        return string.IsNullOrWhiteSpace(p) ? null : p.Trim().Trim('"');
    }

    // ---------- the header every screen shows ----------

    static void Header(JsonNode? st, string screen, bool clear = true)
    {
        if (clear)
        {
            AnsiConsole.Clear();
        }

        var theme = st?["theme"];
        var a = S(theme, "accent");

        if (IsHex(a))
        {
            acc = a;
        }

        AnsiConsole.MarkupLine($"[bold {acc}]✿ Blush[/] [grey]·[/] {Markup.Escape(screen)}");

        if (st != null && st["cli"] != null)
        {
            var cli = S(st, "cli");
            var parts = new List<string>
            {
                cli.Length > 0 ? $"[green]●[/] Engine {Markup.Escape(cli.Split(' ')[0])}" : "[red]●[/] Claude Code not found",
                B(st, "node") ? "[green]●[/] Node.js" : "[yellow]●[/] No Node.js (needed for theme colours)",
            };

            AnsiConsole.MarkupLine("[grey]" + string.Join("   ", parts) + "[/]");
        }

        if (B(st, "restartAny"))
        {
            AnsiConsole.MarkupLine("[yellow]! Start a new Claude Code session to load the mod changes.[/]");
        }

        AnsiConsole.WriteLine();
    }

    // ---------- interactive ----------

    static async Task Interactive()
    {
        var st = await Call("status", null, "Reading your setup…");

        while (true)
        {
            Header(st, "Home");
            ModsTable(st);
            var menu = new List<string> { "Mods", "Features", "Theme", "Claude Code in the terminal", "Health", "Servers", "Browse plugins", "Quit" };

            if (B(st, "restartAny"))
            {
                menu.Insert(menu.Count - 1, "I started a new session (hide the notice)");
            }

            var c = Pick("What do you want to do?", menu.ToArray());

            switch (c)
            {
                case "I started a new session (hide the notice)":
                    await Call("ackRestart");
                    break;
                case "Mods":
                    await ModsScreen();
                    break;
                case "Features":
                    await FeaturesScreen();
                    break;
                case "Theme":
                    await ThemeScreen();
                    break;
                case "Claude Code in the terminal":
                    await TerminalScreen();
                    break;
                case "Health":
                    await HealthScreen(false);
                    break;
                case "Servers":
                    await ServersScreen();
                    break;
                case "Browse plugins":
                    await BrowseScreen();
                    break;
                default:
                    return;
            }

            st = await Call("status", null, "Refreshing…");
        }
    }

    static void ModsTable(JsonNode? st)
    {
        var t = new Table().Border(TableBorder.Rounded).BorderColor(Color.Grey35);
        t.AddColumn("Mod");
        t.AddColumn("Version");
        t.AddColumn("State");
        t.AddColumn("What it does");

        foreach (var m in (st?["catalog"]?.AsArray() ?? new JsonArray()).Where(m => !(B(m, "featureMod") && !B(m, "installed"))))
        {
            var state = !B(m, "installed") ? "[grey]not installed[/]" : B(m, "enabled") ? "[green]on[/]" : "[grey]off[/]";

            if (B(m, "restart"))
            {
                state += " [yellow]![/]";
            }

            var ver = S(m, "version", S(m, "bundled"));
            t.AddRow($"[bold]{Markup.Escape(S(m, "name"))}[/]", Markup.Escape(ver), state, "[grey]" + Markup.Escape(S(m, "description")) + "[/]");
        }

        AnsiConsole.Write(t);
    }

    static async Task ModsScreen()
    {
        while (true)
        {
            var st = await Call("status", null, "Reading your mods…");
            Header(st, "Mods");
            ModsTable(st);

            var mods = (st["catalog"]?.AsArray() ?? new JsonArray()).Where(m => !(B(m, "featureMod") && !B(m, "installed"))).ToList();
            var choices = mods.Select(m => S(m, "name")).ToList();
            choices.AddRange(new[] { "Mod this client (install every bundled mod)", "Add a mod from a folder", "Make a text line mod", "Back" });
            var c = Pick("Pick a mod to change, or an action:", choices.ToArray());

            if (c == "Back")
            {
                return;
            }

            if (c.StartsWith("Mod this client"))
            {
                Report(await Call("modAll", null, "Installing the mods…"));
                Pause();
                continue;
            }

            if (c == "Add a mod from a folder")
            {
                Report(await Call("addFolder", null, "Adding the mod…"));
                Pause();
                continue;
            }

            if (c == "Make a text line mod")
            {
                var name = AnsiConsole.Prompt(new TextPrompt<string>("Name (lowercase letters, digits and dashes):"));
                var text = AnsiConsole.Prompt(new TextPrompt<string>("Text to show under the typing bar:"));
                Report(await Call("newStatusMod", new JsonObject { ["name"] = name.Trim(), ["text"] = text.Trim() }, "Creating the mod…"));
                Pause();
                continue;
            }

            await ModScreen(mods.First(m => S(m, "name") == c)!, st);
        }
    }

    static async Task ModScreen(JsonNode m, JsonNode st)
    {
        var name = S(m, "name");
        var acts = new List<string>();

        if (!B(m, "installed"))
        {
            acts.Add("Install");
        }
        else
        {
            acts.Add(B(m, "enabled") ? "Turn off" : "Turn on");
        }

        if (st["options"]?[name] != null)
        {
            acts.Add("Options");
        }

        if (B(m, "custom"))
        {
            acts.Add("Delete this mod");
        }

        acts.Add("Back");
        AnsiConsole.MarkupLine($"[bold {acc}]{Markup.Escape(name)}[/] [grey]{Markup.Escape(S(m, "description"))}[/]");
        var c = Pick("What should happen?", acts.ToArray());

        switch (c)
        {
            case "Install":
                Report(await Call("install", new JsonObject { ["name"] = name }, "Installing " + name + "…"));
                Pause();
                break;
            case "Turn off":
            case "Turn on":
                Report(await Call("toggle", new JsonObject { ["name"] = name, ["enabled"] = c == "Turn on" }, (c == "Turn on" ? "Turning on " : "Turning off ") + name + "…"));
                Pause();
                break;
            case "Options":
                await OptionsScreen(name, st["options"]![name]!.DeepClone());
                break;
            case "Delete this mod":
                if (AnsiConsole.Confirm($"Delete {Markup.Escape(name)}? Its files are removed.", false))
                {
                    Report(await Call("removeCustom", new JsonObject { ["name"] = name }, "Deleting…"));
                    Pause();
                }

                break;
        }
    }

    static async Task OptionsScreen(string name, JsonNode o)
    {
        if (name == "u")
        {
            o["enabled"] = AnsiConsole.Confirm("Show the usage line?", B(o, "enabled"));
            var show = Pick("Show which limits?", "5-hour and weekly", "5-hour only", "Weekly only");
            o["show"] = show.StartsWith("5-hour and") ? "both" : show.StartsWith("5-hour") ? "five" : "week";
            var sep = AnsiConsole.Prompt(new TextPrompt<string>("Separator between them:").DefaultValue(S(o, "separator", " - ")).AllowEmpty());
            o["separator"] = sep.Length > 8 ? sep[..8] : sep;
            o["resets"] = AnsiConsole.Confirm("Show the time until each resets?", B(o, "resets"));
        }
        else if (name == "turn-timer")
        {
            o["enabled"] = AnsiConsole.Confirm("Warn when one turn runs long?", B(o, "enabled"));
            o["seconds"] = AnsiConsole.Prompt(new TextPrompt<int>("After how many seconds (5 to 7200)?")
                .DefaultValue((int)D(o, "seconds", 120))
                .Validate(s => s is >= 5 and <= 7200 ? ValidationResult.Success() : ValidationResult.Error("Use 5 to 7200.")));
        }
        else if (name == "guard")
        {
            o["enabled"] = AnsiConsole.Confirm("Keep the guard on?", B(o, "enabled"));
            var rules = o["rules"]?.AsObject() ?? new JsonObject();
            var prompt = new MultiSelectionPrompt<string>()
                .Title("What should it block? [grey](space to tick, enter to save)[/]")
                .PageSize(12)
                .HighlightStyle(Style.Parse(acc))
                .NotRequired()
                .AddChoices(GuardLabels.Values);

            foreach (var (k, label) in GuardLabels)
            {
                if (rules[k] is not JsonValue v || !v.TryGetValue<bool>(out var on) || on)
                {
                    prompt.Select(label);
                }
            }

            var picked = AnsiConsole.Prompt(prompt);
            var next = new JsonObject();

            foreach (var (k, label) in GuardLabels)
            {
                next[k] = picked.Contains(label);
            }

            o["rules"] = next;
            o["extra"] = EditPatterns(o["extra"]?.AsArray() ?? new JsonArray());
        }

        Report(await Call("setOptions", new JsonObject { ["name"] = name, ["options"] = o }, "Saving…"));
        Pause();
    }

    // Your own blocked commands: regular expressions with a reason each.
    static JsonArray EditPatterns(JsonArray extra)
    {
        var list = extra.Select(e => (Pattern: S(e, "pattern"), Reason: S(e, "reason"))).ToList();

        while (true)
        {
            if (list.Count > 0)
            {
                var t = new Table().Border(TableBorder.Simple).AddColumn("Your blocked pattern").AddColumn("Reason");
                list.ForEach(x => t.AddRow(Markup.Escape(x.Pattern), Markup.Escape(x.Reason)));
                AnsiConsole.Write(t);
            }

            var choices = new List<string> { "Keep these and save", "Add a pattern" };

            if (list.Count > 0)
            {
                choices.Add("Remove a pattern");
            }

            var c = Pick("Your own blocked commands:", choices.ToArray());

            if (c == "Add a pattern")
            {
                var p = AnsiConsole.Prompt(new TextPrompt<string>("Pattern (a regular expression, e.g. [grey]^npm publish[/]):"));
                var r = AnsiConsole.Prompt(new TextPrompt<string>("Reason Claude is told:"));
                list.Add((p, r));
            }
            else if (c == "Remove a pattern")
            {
                var gone = Pick("Remove which?", list.Select(x => x.Pattern).ToArray());
                list.RemoveAll(x => x.Pattern == gone);
            }
            else
            {
                return new JsonArray(list.Select(x => (JsonNode)new JsonObject { ["pattern"] = x.Pattern, ["reason"] = x.Reason }).ToArray());
            }
        }
    }

    // ---------- theme ----------

    static async Task ThemeScreen()
    {
        var q = await Call("quick");
        var theme = q["theme"]?.DeepClone() ?? new JsonObject();
        string? note = null;

        while (true)
        {
            Header(q, "Theme");
            ThemeSummary(theme);

            if (note != null)
            {
                AnsiConsole.MarkupLine(note);
                AnsiConsole.WriteLine();
            }

            var shapes = B(theme, "animation");
            var wave = B(theme["wave"], "enabled");
            var c = Pick("Change something (it reaches open sessions in about 2 seconds):",
                "Pick a preset",
                "Choose my own colours",
                shapes ? "Floating shapes: on (turn off)" : "Floating shapes: off (turn on)",
                "Shapes, speed and visibility",
                wave ? "Edge wave: on (turn off)" : "Edge wave: off (turn on)",
                "Wave strength and width",
                "Colour per project",
                B(q, "calm") ? "Calm: on (turn off)" : "Calm: off (turn on)",
                "Back");

            if (c == "Back")
            {
                return;
            }

            if (c == "Colour per project")
            {
                await ProjectsScreen();
                q = await Call("quick");
                continue;
            }

            if (c.StartsWith("Calm"))
            {
                var calm = await Call("calm", new JsonObject { ["on"] = !B(q, "calm") }, "Applying…");
                note = (IsOk(calm) ? "[green]✓[/] " : "[red]✗[/] ") + Markup.Escape(S(calm, "message"));
                q = await Call("quick");
                theme = q["theme"]?.DeepClone() ?? theme;
                continue;
            }

            switch (c)
            {
                case "Pick a preset":
                    var p = Pick("Preset:", Presets.Keys.ToArray());
                    theme["label"] = p;
                    theme["accent"] = Presets[p][0];
                    theme["bg"] = Presets[p][1];
                    theme["panel"] = Presets[p][2];
                    break;
                case "Choose my own colours":
                    theme["accent"] = AskHex("Accent", S(theme, "accent"));
                    theme["bg"] = AskHex("Background", S(theme, "bg"));
                    theme["panel"] = AskHex("Typing bar and panels", S(theme, "panel"));
                    theme["label"] = "Custom";
                    break;
                case "Shapes, speed and visibility":
                    theme["bubbles"] = AskNum("How many shapes (0 to 14)?", D(theme, "bubbles", 8), 0, 14, true);
                    theme["speed"] = AskNum("Speed (0.5 to 2)?", D(theme, "speed", 1), 0.5, 2);
                    theme["opacity"] = AskNum("Visibility (0.5 to 2.5)?", D(theme, "opacity", 1), 0.5, 2.5);
                    break;
                case "Wave strength and width":
                    var w = theme["wave"] ?? new JsonObject();
                    w["strength"] = AskNum("Wave strength (0.2 to 1)?", D(w, "strength", 1), 0.2, 1);
                    w["panel"] = AskNum("Where the wave sits, in pixels from the left (180 to 520)?", D(w, "panel", 300), 180, 520, true);
                    theme["wave"] = w;
                    break;
                default:
                    if (c.StartsWith("Floating"))
                    {
                        theme["animation"] = !shapes;
                    }
                    else
                    {
                        var ww = theme["wave"] ?? new JsonObject();
                        ww["enabled"] = !wave;
                        theme["wave"] = ww;
                    }

                    break;
            }

            var r = await Call("applyTheme", theme.DeepClone(), "Applying…");

            if (IsOk(r))
            {
                var adj = r["adjusted"];
                note = adj is JsonObject
                    ? $"[green]✓[/] Applied. Your colours were adjusted so text stays readable: background {Swatch(S(adj, "bg"))} bar {Swatch(S(adj, "panel"))}"
                    : "[green]✓[/] " + Markup.Escape(S(r, "message", "Applied."));
                acc = IsHex(S(theme, "accent")) ? S(theme, "accent") : acc;
            }
            else
            {
                note = "[red]✗[/] " + Markup.Escape(S(r, "message", "Not applied."));
            }

            q = await Call("quick");
        }
    }

    static void ThemeSummary(JsonNode theme)
    {
        var w = theme["wave"];
        var grid = new Grid().AddColumn().AddColumn();
        grid.AddRow("[grey]Look[/]", Markup.Escape(S(theme, "label", "Custom")));
        grid.AddRow("[grey]Accent[/]", Swatch(S(theme, "accent")));
        grid.AddRow("[grey]Background[/]", Swatch(S(theme, "bg")));
        grid.AddRow("[grey]Typing bar[/]", Swatch(S(theme, "panel")));
        grid.AddRow("[grey]Floating shapes[/]", B(theme, "animation")
            ? $"on · {D(theme, "bubbles", 8):0} shapes · speed {D(theme, "speed", 1):0.0}x · visibility {D(theme, "opacity", 1):0.0}x"
            : "off");
        grid.AddRow("[grey]Edge wave[/]", B(w, "enabled") ? $"on · strength {D(w, "strength", 1) * 100:0}% · at {D(w, "panel", 300):0} px" : "off");
        AnsiConsole.Write(new Panel(grid).Header("Desktop app look").Border(BoxBorder.Rounded).BorderColor(Color.Grey35));
        AnsiConsole.WriteLine();
    }

    static string AskHex(string label, string current) =>
        AnsiConsole.Prompt(new TextPrompt<string>($"{label} colour as [grey]#rrggbb[/]:")
            .DefaultValue(IsHex(current) ? current : "#e0338a")
            .Validate(s => IsHex(s.Trim()) ? ValidationResult.Success() : ValidationResult.Error("Use # and six hex digits, like #e0338a."))).Trim().ToLowerInvariant();

    static double AskNum(string label, double current, double lo, double hi, bool whole = false)
    {
        var v = AnsiConsole.Prompt(new TextPrompt<string>(label)
            .DefaultValue(current.ToString(whole ? "0" : "0.0#", CultureInfo.InvariantCulture))
            .Validate(s => double.TryParse(s.Replace(',', '.'), NumberStyles.Float, CultureInfo.InvariantCulture, out var x) && x >= lo && x <= hi
                ? ValidationResult.Success()
                : ValidationResult.Error($"Use a number from {lo.ToString(CultureInfo.InvariantCulture)} to {hi.ToString(CultureInfo.InvariantCulture)}.")));
        var n = double.Parse(v.Replace(',', '.'), CultureInfo.InvariantCulture);

        return whole ? Math.Round(n) : Math.Round(n, 2);
    }

    // ---------- health ----------

    static async Task HealthScreen(bool deep)
    {
        while (true)
        {
            var r = await Call("doctor", new JsonObject { ["deep"] = deep }, deep ? "Starting a hidden test session to see which mods load…" : "Checking…");
            Header(null, "Health");
            var bad = HealthTable(r);
            var choices = new List<string>();

            if (bad)
            {
                choices.Add("Repair everything");
            }

            choices.AddRange(new[] { "Full check (starts a hidden test session)", "Back" });
            var c = Pick(bad ? "Something needs fixing." : "Everything looks fine.", choices.ToArray());

            if (c == "Back")
            {
                return;
            }

            if (c == "Repair everything")
            {
                if (AnsiConsole.Confirm("Rewrite the mod files, update the installed mods and rebuild damaged settings?"))
                {
                    Report(await Call("repair", null, "Repairing… this can take a minute"));
                    Pause();
                }

                deep = false;
                continue;
            }

            deep = true;
        }
    }

    // Prints the checks; true when one is bad.
    static bool HealthTable(JsonNode r)
    {
        if (!IsOk(r) && r["checks"] == null)
        {
            Report(r);
            return true;
        }

        var t = new Table().Border(TableBorder.Rounded).BorderColor(Color.Grey35).AddColumn("").AddColumn("Check").AddColumn("Result");
        var bad = false;

        foreach (var c in r["checks"]?.AsArray() ?? new JsonArray())
        {
            var level = S(c, "level");
            bad |= level == "bad";
            var icon = level switch { "ok" => "[green]✓[/]", "warn" => "[yellow]![/]", "bad" => "[red]✗[/]", _ => "[grey]i[/]" };
            t.AddRow(icon, Markup.Escape(S(c, "label")), "[grey]" + Markup.Escape(S(c, "detail")) + "[/]");
        }

        AnsiConsole.Write(t);

        return bad;
    }

    // ---------- servers ----------

    static async Task ServersScreen()
    {
        while (true)
        {
            var r = await Call("servers");
            Header(null, "Servers");

            if (!B(r, "ssh"))
            {
                Err("OpenSSH (ssh and scp) wasn't found, so servers can't be reached.");
            }

            var list = (r["servers"]?.AsArray() ?? new JsonArray()).ToList();

            if (list.Count == 0)
            {
                Hint("No servers found. Blush lists the hosts in ~/.ssh/config.");
                Pause();
                return;
            }

            var t = new Table().Border(TableBorder.Rounded).BorderColor(Color.Grey35).AddColumn("Host").AddColumn("Auto-sync").AddColumn("Last");

            foreach (var s in list)
            {
                var last = s?["last"];
                t.AddRow(Markup.Escape(S(s, "host")), B(s, "auto") ? "[green]on[/]" : "[grey]off[/]", last == null ? "[grey]never[/]" : Markup.Escape(S(last, "at") + " " + S(last, "message")));
            }

            AnsiConsole.Write(t);
            Hint("Remote Claude Code sessions use the server's own ~/.claude. Install the mods there once; auto-sync keeps the settings in step.");
            var hosts = list.Select(s => S(s, "host")).Append("Back").ToArray();
            var host = Pick("Pick a server:", hosts);

            if (host == "Back")
            {
                return;
            }

            var auto = B(list.First(s => S(s, "host") == host), "auto");
            var c = Pick(host + ":", "Check it", "Install the mods there", "Send the settings now", auto ? "Turn auto-sync off" : "Turn auto-sync on", "Back");

            switch (c)
            {
                case "Check it":
                    Report(await Call("serverStatus", new JsonObject { ["host"] = host }, "Checking " + host + "…"));
                    break;
                case "Install the mods there":
                    Report(await Call("serverInstall", new JsonObject { ["host"] = host }, "Installing on " + host + "… this can take a minute"));
                    break;
                case "Send the settings now":
                    Report(await Call("serverSync", new JsonObject { ["host"] = host }, "Syncing…"));
                    break;
                case "Back":
                    continue;
                default:
                    Report(await Call("serverAuto", new JsonObject { ["host"] = host, ["on"] = !auto }));
                    break;
            }

            Pause();
        }
    }

    // ---------- browse ----------

    static async Task BrowseScreen()
    {
        var r = await Call("browse", null, "Loading the plugin list…");
        Header(null, "Browse plugins");

        if (!IsOk(r))
        {
            Report(r);
            Pause();
            return;
        }

        var items = (r["items"]?.AsArray() ?? new JsonArray()).ToList();

        while (true)
        {
            var q = AnsiConsole.Prompt(new TextPrompt<string>("Search (empty for all, [grey]q[/] to go back):").AllowEmpty()).Trim();

            if (q == "q")
            {
                return;
            }

            var hits = items.Where(x => q.Length == 0 || (S(x, "name") + " " + S(x, "description")).Contains(q, StringComparison.OrdinalIgnoreCase)).Take(40).ToList();

            if (hits.Count == 0)
            {
                Hint("No matches.");
                continue;
            }

            var labels = hits.Select(x => $"{S(x, "name")}{(B(x, "installed") ? " (installed)" : "")} · {Short(S(x, "description"), 70)}").ToList();
            labels.Add("Search again");
            var pick = Pick($"{hits.Count} found. Install one?", labels.Select(Markup.Escape).ToArray());
            var i = labels.Select(Markup.Escape).ToList().IndexOf(pick);

            if (i < 0 || i >= hits.Count)
            {
                continue;
            }

            var item = hits[i];

            if (B(item, "installed"))
            {
                Hint("That one is already installed.");
                continue;
            }

            if (AnsiConsole.Confirm($"Install {Markup.Escape(S(item, "name"))} from {Markup.Escape(S(item, "market"))}?"))
            {
                Report(await Call("installPlugin", new JsonObject { ["pluginId"] = S(item, "id") }, "Installing…"));
            }
        }
    }

    static string Short(string s, int n) => s.Length <= n ? s : s[..(n - 1)] + "…";

    // ---------- one-line commands ----------

    static async Task<int> Command(string[] args)
    {
        var cmd = args[0].ToLowerInvariant().TrimStart('-');
        var rest = args.Skip(1).ToArray();

        switch (cmd)
        {
            case "help" or "h" or "?":
                Help();
                return 0;
            case "version":
                AnsiConsole.WriteLine("blush-term " + typeof(Term).Assembly.GetName().Version?.ToString(3));
                return 0;
            case "status" or "mods":
            {
                var st = await Call("status", null, "Reading your setup…");
                Header(st, "Status", clear: false);

                if (!IsOk(st))
                {
                    Report(st);
                }

                ModsTable(st);
                ThemeSummary(st["theme"] ?? new JsonObject());
                return IsOk(st) ? 0 : 1;
            }
            case "install":
                return Done(await Call("modAll", null, "Installing the mods…"));
            case "on" or "off":
                if (rest.Length != 1)
                {
                    Err($"Say which mod: blush-term {cmd} guard");
                    return 1;
                }

                return Done(await Call("toggle", new JsonObject { ["name"] = rest[0], ["enabled"] = cmd == "on" }, $"Turning {cmd} {rest[0]}…"));
            case "theme":
                return await ThemeCommand(rest);
            case "terminal":
                return await TerminalCommand(rest);
            case "feature" or "features":
                return await FeatureCommand(rest);
            case "calm":
                return Done(await Call("calm", new JsonObject { ["on"] = rest.Length == 0 || OnOff(rest[0]) }, "Applying…"));
            case "doctor" or "health" or "check":
                {
                    var r = await Call("doctor", new JsonObject { ["deep"] = rest.Contains("--deep") || rest.Contains("deep") }, "Checking…");
                    return HealthTable(r) ? 1 : 0;
                }

            case "repair":
                return Done(await Call("repair", null, "Repairing… this can take a minute"));
            case "servers":
                {
                    var r = await Call("servers");
                    foreach (var s in r["servers"]?.AsArray() ?? new JsonArray())
                    {
                        AnsiConsole.MarkupLine($"{Markup.Escape(S(s, "host"))}  {(B(s, "auto") ? "[green]auto-sync on[/]" : "[grey]auto-sync off[/]")}");
                    }

                    return 0;
                }

            case "sync" or "server-install":
                if (rest.Length != 1)
                {
                    Err($"Say which server: blush-term {cmd} myserver");
                    return 1;
                }

                return Done(await Call(cmd == "sync" ? "serverSync" : "serverInstall", new JsonObject { ["host"] = rest[0] }, "Working on " + rest[0] + "…"));
            case "json":
                {
                    // For scripts: blush-term json <command> [json]
                    if (rest.Length < 1)
                    {
                        Err("Usage: blush-term json <command> [json]");
                        return 1;
                    }

                    var r = await Backend.Handle(rest[0], rest.Length > 1 ? JsonNode.Parse(rest[1]) : null);
                    Console.WriteLine(r.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));
                    return IsOk(r) ? 0 : 1;
                }

            default:
                Err("Unknown command: " + args[0]);
                Help();
                return 1;
        }
    }

    static int Done(JsonNode r)
    {
        Report(r);
        return IsOk(r) ? 0 : 1;
    }

    static async Task<int> ThemeCommand(string[] rest)
    {
        var q = await Call("quick");
        var theme = q["theme"]?.DeepClone() ?? new JsonObject();

        if (rest.Length == 0)
        {
            ThemeSummary(theme);
            Hint("Presets: " + string.Join(", ", Presets.Keys) + ". Or: blush-term theme accent=#e0338a bg=#140910 panel=#5a3049 shapes=on wave=off");
            return 0;
        }

        foreach (var arg in rest)
        {
            if (Presets.TryGetValue(arg, out var p))
            {
                theme["label"] = Presets.Keys.First(k => k.Equals(arg, StringComparison.OrdinalIgnoreCase));
                theme["accent"] = p[0];
                theme["bg"] = p[1];
                theme["panel"] = p[2];
                continue;
            }

            var kv = arg.Split('=', 2);

            if (kv.Length != 2)
            {
                Err($"Didn't understand \"{arg}\". Use a preset name or key=value.");
                return 1;
            }

            var (k, v) = (kv[0].ToLowerInvariant(), kv[1].Trim());
            var w = theme["wave"] ?? new JsonObject();
            theme["wave"] = w;

            switch (k)
            {
                case "accent" or "bg" or "background" or "panel" or "bar":
                    if (!IsHex(v))
                    {
                        Err($"{k} needs a colour like #e0338a.");
                        return 1;
                    }

                    theme[k is "background" ? "bg" : k is "bar" ? "panel" : k] = v.ToLowerInvariant();
                    theme["label"] = "Custom";
                    break;
                case "shapes" or "animation":
                    theme["animation"] = OnOff(v);
                    break;
                case "count" or "bubbles":
                    theme["bubbles"] = Clamp(v, 0, 14, true);
                    break;
                case "speed":
                    theme["speed"] = Clamp(v, 0.5, 2);
                    break;
                case "visibility" or "opacity":
                    theme["opacity"] = Clamp(v, 0.5, 2.5);
                    break;
                case "wave":
                    w["enabled"] = OnOff(v);
                    break;
                case "strength":
                    w["strength"] = Clamp(v, 0.2, 1);
                    break;
                case "width" or "wavepanel":
                    w["panel"] = Clamp(v, 180, 520, true);
                    break;
                default:
                    Err("Unknown setting: " + k);
                    return 1;
            }
        }

        var r = await Call("applyTheme", theme, "Applying…");
        Report(r);

        if (r["adjusted"] is JsonObject adj)
        {
            AnsiConsole.MarkupLine($"Adjusted so text stays readable: background {Swatch(S(adj, "bg"))} bar {Swatch(S(adj, "panel"))}");
        }

        return IsOk(r) ? 0 : 1;
    }

    static bool OnOff(string v) => v.ToLowerInvariant() is "on" or "true" or "yes" or "1";

    static double Clamp(string v, double lo, double hi, bool whole = false)
    {
        if (!double.TryParse(v.Replace(',', '.'), NumberStyles.Float, CultureInfo.InvariantCulture, out var x))
        {
            throw new Exception($"\"{v}\" isn't a number.");
        }

        x = Math.Min(hi, Math.Max(lo, x));

        return whole ? Math.Round(x) : Math.Round(x, 2);
    }

    static void Help()
    {
        AnsiConsole.MarkupLine($"[bold {acc}]✿ Blush[/] for the terminal");
        AnsiConsole.WriteLine();
        var t = new Table().Border(TableBorder.None).HideHeaders().AddColumn("").AddColumn("");
        void Row(string c, string d) => t.AddRow($"[bold]{Markup.Escape(c)}[/]", "[grey]" + Markup.Escape(d) + "[/]");
        Row("blush-term", "open the menus (arrow keys and Enter)");
        Row("blush-term status", "your mods, versions and theme");
        Row("blush-term install", "install every bundled mod");
        Row("blush-term on|off <mod>", "turn a mod on or off");
        Row("blush-term theme [preset]", "show the desktop theme, or pick Pink, Lavender, Mint, Sky, Amber, Mono");
        Row("blush-term theme key=value…", "accent= bg= panel= shapes=on|off count= speed= visibility= wave=on|off strength= width=");
        Row("blush-term terminal [preset]", "colour Claude Code in the terminal (same presets), or 'off'");
        Row("blush-term terminal statusline on|off", "usage and model line at the bottom of terminal Claude Code");
        Row("blush-term feature [list]", "the optional features: alerts, context, ledger, workbench, guard extras");
        Row("blush-term feature <group>/<id> on|off", "switch one, e.g. blush-term feature alerts/needsYou on");
        Row("blush-term feature <group>/<id> key=value", "change a setting, e.g. alerts/needsYou after=30");
        Row("blush-term calm on|off", "calm preset: no animation, reduced motion, no tips");
        Row("blush-term doctor [--deep]", "check everything (--deep starts a hidden test session)");
        Row("blush-term repair", "fix the mod files and settings");
        Row("blush-term servers | sync <host>", "list SSH servers, or send the settings to one");
        Row("blush-term json <command> [json]", "raw backend call, for scripts");
        AnsiConsole.Write(t);
    }
}
