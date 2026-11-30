using System.Globalization;
using System.Text.Json.Nodes;
using Spectre.Console;

namespace ClaudeModManager;

// The optional features in the terminal: drawn from the same description as the window's Features tab.
static partial class Term
{
    static readonly string[] FeatureOrder = { "alerts", "context", "ledger", "workbench", "guard" };

    static async Task FeaturesScreen()
    {
        string? note = null;

        while (true)
        {
            var r = await Call("features");
            Header(null, "Features");

            if (!IsOk(r))
            {
                Report(r);
                Pause();
                return;
            }

            FeaturesTable(r);

            if (note != null)
            {
                AnsiConsole.MarkupLine(note);
                AnsiConsole.WriteLine();
            }

            var choices = new List<string>();
            var keys = new List<(string Mod, string Id)>();

            foreach (var mod in FeatureOrder.Where(m => r["schema"]?[m] != null))
            {
                foreach (var f in r["schema"]![mod]!["features"]!.AsArray())
                {
                    var id = S(f, "id");
                    var on = B(r["values"]?[mod]?[id], "on");
                    choices.Add($"{(on ? "●" : "○")} {S(r["schema"]![mod], "title")}: {S(f, "title")}");
                    keys.Add((mod, id));
                }
            }

            choices.Add("Back");
            var pick = Pick("Pick a feature to switch on or off, or to change its settings:", choices.Select(Markup.Escape).ToArray());
            var i = choices.Select(Markup.Escape).ToList().IndexOf(pick);

            if (i < 0 || i >= keys.Count)
            {
                return;
            }

            note = await FeatureScreen(r, keys[i].Mod, keys[i].Id);
        }
    }

    static void FeaturesTable(JsonNode r)
    {
        var t = new Table().Border(TableBorder.Rounded).BorderColor(Color.Grey35).AddColumn("Group").AddColumn("Feature").AddColumn("State");

        foreach (var mod in FeatureOrder.Where(m => r["schema"]?[m] != null))
        {
            var first = true;

            foreach (var f in r["schema"]![mod]!["features"]!.AsArray())
            {
                var on = B(r["values"]?[mod]?[S(f, "id")], "on");
                t.AddRow(first ? $"[bold]{Markup.Escape(S(r["schema"]![mod], "title"))}[/]" : "", Markup.Escape(S(f, "title")), on ? "[green]on[/]" : "[grey]off[/]");
                first = false;
            }
        }

        AnsiConsole.Write(t);
        Hint("Every feature starts off. A change reaches running sessions in about 2 seconds.");
        AnsiConsole.WriteLine();
    }

    // One feature: switch it, or change its settings. Returns a note for the list screen.
    static async Task<string?> FeatureScreen(JsonNode r, string mod, string id)
    {
        var def = r["schema"]![mod]!["features"]!.AsArray().First(f => S(f, "id") == id)!;
        var values = (r["values"]?[mod]?[id] as JsonObject)?.DeepClone() as JsonObject ?? new JsonObject();
        var fields = def["fields"]!.AsArray().Where(f => S(f, "key") != "on").ToList();
        var on = B(values, "on");

        AnsiConsole.MarkupLine($"[bold {acc}]{Markup.Escape(S(def, "title"))}[/] [grey]{Markup.Escape(S(def, "about"))}[/]");
        var acts = new List<string> { on ? "Turn off" : "Turn on" };

        if (fields.Count > 0)
        {
            acts.Add("Change settings");
        }

        acts.Add("Back");
        var c = Pick("What should happen?", acts.ToArray());

        if (c == "Back")
        {
            return null;
        }

        if (c == "Change settings")
        {
            foreach (var f in fields)
            {
                values[S(f, "key")] = AskField(f!, values[S(f, "key")]);
            }
        }
        else
        {
            values["on"] = !on;
        }

        var res = await Call("setFeature", new JsonObject { ["mod"] = mod, ["feature"] = id, ["values"] = values }, B(values, "on") && !on ? "Saving (the first time installs the " + mod + " mod)…" : "Saving…");

        return (IsOk(res) ? "[green]✓[/] " : "[red]✗[/] ") + Markup.Escape(S(res, "message"));
    }

    static JsonNode AskField(JsonNode f, JsonNode? current)
    {
        var label = S(f, "label");

        switch (S(f, "type"))
        {
            case "bool":
                return AnsiConsole.Confirm(Markup.Escape(label) + "?", current is JsonValue bv && bv.TryGetValue<bool>(out var b) && b);

            case "number":
                var min = D(f, "min", 0);
                var max = D(f, "max", 1e9);
                var cur = current is JsonValue nv && nv.TryGetValue<double>(out var x) ? x : D(f, "default", min);
                return AskNum($"{Markup.Escape(label)} ({min.ToString(CultureInfo.InvariantCulture)} to {max.ToString(CultureInfo.InvariantCulture)})?", cur, min, max, D(f, "step", 1) >= 1);

            case "select":
                var options = f["options"]!.AsArray().Select(o => (Value: S(o, "value"), Label: S(o, "label"))).ToList();
                var chosen = Pick(Markup.Escape(label) + ":", options.Select(o => Markup.Escape(o.Label)).ToArray());
                return options.First(o => Markup.Escape(o.Label) == chosen).Value;

            default:
                var text = current?.ToString() ?? "";

                if (f["lines"] != null)
                {
                    AnsiConsole.MarkupLine($"{Markup.Escape(label)} [grey](one item per line; write \\n for a new line, or leave empty to keep what's there)[/]");

                    if (text.Length > 0)
                    {
                        AnsiConsole.MarkupLine("[grey]Now:[/]\n" + Markup.Escape(text));
                    }

                    var typed = AnsiConsole.Prompt(new TextPrompt<string>("New value:").AllowEmpty());

                    return typed.Length == 0 ? text : typed.Replace("\\n", "\n");
                }

                return AnsiConsole.Prompt(new TextPrompt<string>(Markup.Escape(label) + ":").DefaultValue(text).AllowEmpty());
        }
    }

    // ---------- theme extras: colour per project, calm ----------

    static async Task ProjectsScreen()
    {
        var r = await Call("getProjectThemes");
        var list = (r["projects"] as JsonArray ?? new JsonArray()).Select(p => (JsonObject)p!.DeepClone()).ToList();

        while (true)
        {
            Header(null, "Colour per project");
            Hint("Sessions in these folders get their own colours. A new session picks them up.");

            if (list.Count == 0)
            {
                Hint("No project has its own colours yet.");
            }

            foreach (var p in list)
            {
                AnsiConsole.MarkupLine($"{Swatch(S(p, "accent"))}  {Markup.Escape(S(p, "path"))} [grey]({Markup.Escape(S(p, "label"))})[/]");
            }

            AnsiConsole.WriteLine();
            var acts = new List<string> { "Add a folder" };

            if (list.Count > 0)
            {
                acts.Add("Remove a folder");
            }

            acts.AddRange(new[] { "Save", "Back without saving" });
            var c = Pick("Colour per project:", acts.ToArray());

            if (c == "Back without saving")
            {
                return;
            }

            if (c == "Add a folder")
            {
                var path = AnsiConsole.Prompt(new TextPrompt<string>("Folder (full path):")).Trim().Trim('"');
                var preset = Pick("Colours:", Presets.Keys.ToArray());
                list.Add(new JsonObject { ["path"] = path, ["label"] = preset, ["accent"] = Presets[preset][0], ["bg"] = Presets[preset][1], ["panel"] = Presets[preset][2] });
            }
            else if (c == "Remove a folder")
            {
                var gone = Pick("Remove which?", list.Select(p => Markup.Escape(S(p, "path"))).ToArray());
                list.RemoveAll(p => Markup.Escape(S(p, "path")) == gone);
            }
            else
            {
                var res = await Call("projectThemes", new JsonObject { ["projects"] = new JsonArray(list.Select(p => (JsonNode)p.DeepClone()).ToArray()) }, "Checking the colours…");
                Report(res);
                Pause();
                return;
            }
        }
    }

    // ---------- one-line commands ----------

    // blush-term feature [list] | <group>/<feature> on|off | <group>/<feature> key=value ...
    static async Task<int> FeatureCommand(string[] rest)
    {
        var r = await Call("features");

        if (rest.Length == 0 || rest[0] == "list")
        {
            FeaturesTable(r);
            Hint("blush-term feature alerts/needsYou on · blush-term feature alerts/needsYou after=30");

            foreach (var group in FeatureOrder.Where(m => r["schema"]?[m] != null))
            {
                foreach (var f in r["schema"]![group]!["features"]!.AsArray())
                {
                    AnsiConsole.MarkupLine($"[grey]{group}/{Markup.Escape(S(f, "id"))}[/]  {Markup.Escape(S(f, "title"))}");
                }
            }

            return 0;
        }

        var parts = rest[0].Split('/', 2);
        var def = parts.Length == 2 ? r["schema"]?[parts[0]]?["features"]?.AsArray().FirstOrDefault(f => S(f, "id").Equals(parts[1], StringComparison.OrdinalIgnoreCase)) : null;

        if (def == null)
        {
            Err($"Unknown feature \"{rest[0]}\". See: blush-term feature list");
            return 1;
        }

        var mod = parts[0];
        var id = S(def, "id");
        var values = (r["values"]?[mod]?[id] as JsonObject)?.DeepClone() as JsonObject ?? new JsonObject();

        foreach (var arg in rest.Skip(1))
        {
            if (arg is "on" or "off")
            {
                values["on"] = arg == "on";
                continue;
            }

            var kv = arg.Split('=', 2);
            var field = kv.Length == 2 ? def["fields"]!.AsArray().FirstOrDefault(f => S(f, "key").Equals(kv[0], StringComparison.OrdinalIgnoreCase)) : null;

            if (field == null)
            {
                Err($"Didn't understand \"{arg}\". Settings: " + string.Join(", ", def["fields"]!.AsArray().Select(f => S(f, "key"))));
                return 1;
            }

            values[S(field, "key")] = S(field, "type") switch
            {
                "bool" => (JsonNode)OnOff(kv[1]),
                "number" => double.TryParse(kv[1].Replace(',', '.'), NumberStyles.Float, CultureInfo.InvariantCulture, out var n) ? n : throw new Exception($"\"{kv[1]}\" isn't a number."),
                _ => kv[1].Replace("\\n", "\n"),
            };
        }

        if (rest.Length == 1)
        {
            AnsiConsole.MarkupLine($"[bold]{Markup.Escape(S(def, "title"))}[/] [grey]{Markup.Escape(S(def, "about"))}[/]");

            foreach (var f in def["fields"]!.AsArray())
            {
                AnsiConsole.MarkupLine($"  {Markup.Escape(S(f, "key"))} = {Markup.Escape(values[S(f, "key")]?.ToString() ?? "")}  [grey]{Markup.Escape(S(f, "label"))}[/]");
            }

            return 0;
        }

        return Done(await Call("setFeature", new JsonObject { ["mod"] = mod, ["feature"] = id, ["values"] = values }, "Saving…"));
    }
}
