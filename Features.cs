using System.Text;
using System.Text.Json.Nodes;

namespace ClaudeModManager;

// The optional features (tools/features.json): every one starts off. The window and blush-term draw
// their settings from the same description, and SetFeature checks every value against it.
static partial class Backend
{
    // The four mods "Mod this client" installs. The feature mods are installed the first time one of
    // their features is switched on, so nothing new runs until the person asks for it.
    static readonly string[] CoreMods = { "pink-composer", "u", "guard", "turn-timer" };
    static readonly string[] FeatureMods = { "alerts", "context", "ledger", "workbench" };

    static JsonObject? featureSchema;

    static JsonObject FeatureSchema()
    {
        if (featureSchema != null)
        {
            return featureSchema;
        }

        using var s = System.Reflection.Assembly.GetExecutingAssembly().GetManifestResourceStream("tools/features.json")!;
        using var r = new StreamReader(s, Encoding.UTF8);

        return featureSchema = (JsonNode.Parse(r.ReadToEnd())!["mods"] as JsonObject)!;
    }

    static IEnumerable<JsonNode> FieldsOf(JsonNode feature) => feature["fields"]?.AsArray().Where(f => f != null).Select(f => f!) ?? Enumerable.Empty<JsonNode>();

    // One feature's values: the saved ones checked, the rest from the defaults.
    static JsonObject CleanFeature(JsonNode feature, JsonNode? given)
    {
        var clean = new JsonObject();

        foreach (var f in FieldsOf(feature))
        {
            var key = f["key"]!.GetValue<string>();
            var v = given?[key];
            var d = f["default"];

            switch (f["type"]?.GetValue<string>())
            {
                case "bool":
                    clean[key] = v is JsonValue bv && bv.TryGetValue<bool>(out var b) ? b : d?.GetValue<bool>() ?? false;
                    break;

                case "number":
                    var min = f["min"]?.GetValue<double>() ?? double.MinValue;
                    var max = f["max"]?.GetValue<double>() ?? double.MaxValue;
                    var n = v is JsonValue nv && nv.TryGetValue<double>(out var x) && double.IsFinite(x) ? x : d?.GetValue<double>() ?? 0;
                    clean[key] = Math.Round(Math.Clamp(n, min, max), 2);
                    break;

                case "select":
                    var options = f["options"]?.AsArray().Select(o => o?["value"]?.GetValue<string>()).ToList() ?? new List<string?>();
                    var sv = v is JsonValue s1 && s1.TryGetValue<string>(out var str) ? str : null;
                    clean[key] = sv != null && options.Contains(sv) ? sv : d?.GetValue<string>() ?? options.FirstOrDefault() ?? "";
                    break;

                default:
                    var max2 = f["maxLength"]?.GetValue<int>() ?? 1000;
                    var t = v is JsonValue s2 && s2.TryGetValue<string>(out var text) ? text : d?.GetValue<string>() ?? "";
                    clean[key] = t.Length > max2 ? t[..max2] : t;
                    break;
            }
        }

        return clean;
    }

    static JsonObject? ReadLiveFile(string mod)
    {
        try
        {
            var file = Path.Combine(LiveDir, mod + ".json");

            return File.Exists(file) ? JsonNode.Parse(File.ReadAllText(file)) as JsonObject : null;
        }
        catch (Exception ex)
        {
            Note(ex);

            return null;
        }
    }

    // Every feature's description and current values.
    static JsonNode Features()
    {
        var schema = FeatureSchema();
        var values = new JsonObject();

        foreach (var (mod, def) in schema)
        {
            var saved = ReadLiveFile(mod)?["features"];
            var mv = new JsonObject();

            foreach (var feature in def!["features"]!.AsArray())
            {
                var id = feature!["id"]!.GetValue<string>();
                mv[id] = CleanFeature(feature, saved?[id]);
            }

            values[mod] = mv;
        }

        return new JsonObject { ["ok"] = true, ["schema"] = schema.DeepClone(), ["values"] = values };
    }

    // a: { mod, feature, values }. Saves one feature; switching on a feature of a mod that isn't
    // installed yet installs it (that needs a new session, like any install).
    static async Task<JsonNode> SetFeature(JsonNode? a)
    {
        var mod = Str(a, "mod");
        var id = Str(a, "feature");
        var def = FeatureSchema()[mod]?["features"]?.AsArray().FirstOrDefault(f => f?["id"]?.GetValue<string>() == id);

        if (def == null)
        {
            return Fail("Unknown feature.");
        }

        var clean = CleanFeature(def, a?["values"]);
        var isOn = clean["on"]?.GetValue<bool>() == true;
        var title = def["title"]?.GetValue<string>() ?? id;

        lock (LiveLock)
        {
            // the guard's own settings (on, rules, patterns) stay as they are; only its extras change
            var live = ReadLiveFile(mod) ?? (mod == "guard" ? DefaultOptions("guard") : new JsonObject());
            var features = live["features"] as JsonObject ?? new JsonObject();
            features[id] = clean;
            live["features"] = features.DeepClone();
            live["rev"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            WriteLive(mod, live);
        }

        TriggerSync();

        if (!isOn || !FeatureMods.Contains(mod))
        {
            return Ok(title + (isOn ? " is on." : " is off.") + " Running sessions pick it up within about 2 seconds.");
        }

        // Switched on: its mod must be installed and enabled for anything to happen.
        var log = new StringBuilder();
        await EnsureMarketplace(log);
        var (_, json) = await Claude("plugin", "list", "--json");
        var ready = false;

        try
        {
            ready = JsonNode.Parse(json)!.AsArray().Any(p => p!["id"]?.GetValue<string>() == mod + "@" + Market && p["enabled"]?.GetValue<bool>() == true);
        }
        catch (Exception ex) { Note(ex); }

        if (ready)
        {
            return Ok(title + " is on. Running sessions pick it up within about 2 seconds.");
        }

        return await EnsureInstalled(mod, log)
            ? new JsonObject { ["ok"] = true, ["message"] = title + " is on. Start a new Claude Code session to load the " + mod + " mod.", ["restart"] = true, ["log"] = log.ToString() }
            : Fail("Saved, but the " + mod + " mod couldn't be installed.", log.ToString());
    }

    // ---------- colour per project ----------

    // a: { projects: [{ path, label, accent, bg, panel }] }. Each look is checked like the main one.
    static async Task<JsonNode> ProjectThemes(JsonNode? a)
    {
        var list = a?["projects"] as JsonArray ?? new JsonArray();

        if (list.Count > 20)
        {
            return Fail("Up to 20 projects can have their own colours.");
        }

        var saved = new JsonArray();
        var live = new JsonArray();

        foreach (var p in list)
        {
            var path = p?["path"]?.GetValue<string>()?.Trim() ?? "";

            if (path.Length == 0)
            {
                continue;
            }

            var input = new JsonObject
            {
                ["label"] = p!["label"]?.GetValue<string>() ?? Path.GetFileName(path.TrimEnd('/', '\\')),
                ["accent"] = p["accent"]?.GetValue<string>() ?? "#e0338a",
                ["bg"] = p["bg"]?.GetValue<string>() ?? "#140910",
                ["panel"] = p["panel"]?.GetValue<string>() ?? "#5a3049",
            };
            var (res, error) = await DeriveTheme(input);

            if (res == null)
            {
                return Fail("Colours for " + path + ": " + (error?["message"]?.GetValue<string>() ?? "not usable"));
            }

            var colors = (JsonObject)input.DeepClone();

            if (res["adjusted"] is JsonObject adj)
            {
                foreach (var (k, v) in adj)
                {
                    colors[k] = v?.DeepClone();
                }
            }

            saved.Add(new JsonObject { ["path"] = path, ["label"] = input["label"]!.DeepClone(), ["accent"] = colors["accent"]!.DeepClone(), ["bg"] = colors["bg"]!.DeepClone(), ["panel"] = colors["panel"]!.DeepClone() });
            live.Add(new JsonObject { ["path"] = path.Replace('\\', '/'), ["theme"] = res["theme"]!.DeepClone() });
        }

        JsonObject st;

        lock (StateLock)
        {
            st = ReadState();
            st["projects"] = saved.DeepClone();
            WriteState(st);
        }

        // the global look stays as it is; only the project list changes
        var current = ReadLiveFile("pink-composer");

        if (current?["cfg"] != null && current["theme"] != null)
        {
            WriteThemeLive(current["cfg"]!, current["theme"]!, live);
        }
        else
        {
            var (res, error) = await DeriveTheme(st["theme"]?.DeepClone() ?? new JsonObject { ["accent"] = "#e0338a", ["bg"] = "#140910", ["panel"] = "#5a3049" });

            if (res == null)
            {
                return error!;
            }

            WriteThemeLive(res["cfg"]!, res["theme"]!, live);
        }

        TriggerSync();

        return new JsonObject
        {
            ["ok"] = true,
            ["message"] = saved.Count == 0 ? "No project has its own colours now." : "Saved. Sessions in those folders use their colours; a new session picks them up.",
            ["projects"] = saved,
        };
    }

    static JsonNode GetProjectThemes()
    {
        lock (StateLock)
        {
            return new JsonObject { ["ok"] = true, ["projects"] = ReadState()["projects"]?.DeepClone() ?? new JsonArray() };
        }
    }

    // ---------- calm preset ----------

    // a: { on }. Calm: no animated background or wave, reduced motion and no tips in the terminal.
    // What it changes is remembered and put back when calm is switched off.
    static async Task<JsonNode> Calm(JsonNode? a)
    {
        var on = Bool(a, "on");
        JsonObject st;

        lock (StateLock)
        {
            st = ReadState();
        }

        var theme = st["theme"]?.DeepClone() as JsonObject ?? new JsonObject { ["label"] = "Pink", ["accent"] = "#e0338a", ["bg"] = "#140910", ["panel"] = "#5a3049" };
        var settings = ReadSettings();

        if (on)
        {
            if (st["calm"] is JsonObject)
            {
                return Ok("Calm is already on.");
            }

            var prev = new JsonObject
            {
                ["animation"] = theme["animation"]?.DeepClone() ?? true,
                ["wave"] = theme["wave"]?["enabled"]?.DeepClone() ?? false,
                ["reducedMotion"] = settings["prefersReducedMotion"]?.DeepClone(),
                ["tips"] = settings["spinnerTipsEnabled"]?.DeepClone(),
            };

            theme["animation"] = false;
            var wave = theme["wave"] as JsonObject ?? new JsonObject();
            wave["enabled"] = false;
            theme["wave"] = wave.DeepClone();
            var r = await ApplyTheme(theme);

            if (r["ok"]?.GetValue<bool>() != true)
            {
                return r;
            }

            TerminalSpinner(new JsonObject { ["reducedMotion"] = true, ["tips"] = false });

            lock (StateLock)
            {
                st = ReadState();
                st["calm"] = prev;
                WriteState(st);
            }

            return Ok("Calm is on: no animated background or wave, reduced motion and no tips in the terminal. Turn it off to get your settings back.");
        }

        if (st["calm"] is not JsonObject saved)
        {
            return Ok("Calm is already off.");
        }

        theme["animation"] = saved["animation"]?.GetValue<bool>() ?? true;
        var w = theme["wave"] as JsonObject ?? new JsonObject();
        w["enabled"] = saved["wave"]?.GetValue<bool>() ?? false;
        theme["wave"] = w.DeepClone();
        var back = await ApplyTheme(theme);

        if (back["ok"]?.GetValue<bool>() != true)
        {
            return back;
        }

        TerminalSpinner(new JsonObject
        {
            ["reducedMotion"] = saved["reducedMotion"]?.GetValue<bool>() == true,
            ["tips"] = saved["tips"] is not JsonValue tv || !tv.TryGetValue<bool>(out var tb) || tb,
        });

        lock (StateLock)
        {
            st = ReadState();
            st.Remove("calm");
            WriteState(st);
        }

        return Ok("Calm is off: your animation, wave and terminal settings are back.");
    }

    static bool IsCalm()
    {
        lock (StateLock)
        {
            return ReadState()["calm"] is JsonObject;
        }
    }
}
