using Spectre.Console;
using Spectre.Console.Rendering;

namespace ClaudeModManager;

// For automated tests of the menus: BLUSH_TEST_KEYS="down,down,enter,..." feeds key presses
// instead of the keyboard, and the screen is written as plain text. Unset, nothing changes.
sealed class KeyScript : IAnsiConsole, IAnsiConsoleInput
{
    readonly IAnsiConsole inner;
    readonly Queue<ConsoleKeyInfo> keys = new();

    KeyScript(IAnsiConsole inner, string script)
    {
        this.inner = inner;

        foreach (var k in script.Split(',', StringSplitOptions.RemoveEmptyEntries))
        {
            var t = k.Trim();

            if (t.StartsWith("text:"))
            {
                foreach (var ch in t[5..])
                {
                    keys.Enqueue(new ConsoleKeyInfo(ch, ConsoleKey.NoName, false, false, false));
                }

                continue;
            }

            keys.Enqueue(t.ToLowerInvariant() switch
            {
                "down" => new ConsoleKeyInfo('\0', ConsoleKey.DownArrow, false, false, false),
                "up" => new ConsoleKeyInfo('\0', ConsoleKey.UpArrow, false, false, false),
                "enter" => new ConsoleKeyInfo('\r', ConsoleKey.Enter, false, false, false),
                "space" => new ConsoleKeyInfo(' ', ConsoleKey.Spacebar, false, false, false),
                "back" => new ConsoleKeyInfo('\b', ConsoleKey.Backspace, false, false, false),
                "y" => new ConsoleKeyInfo('y', ConsoleKey.Y, false, false, false),
                "n" => new ConsoleKeyInfo('n', ConsoleKey.N, false, false, false),
                _ => throw new Exception("Unknown test key: " + t),
            });
        }
    }

    public static void Install()
    {
        var script = Environment.GetEnvironmentVariable("BLUSH_TEST_KEYS");

        if (string.IsNullOrEmpty(script))
        {
            return;
        }

        var plain = AnsiConsole.Create(new AnsiConsoleSettings
        {
            Ansi = AnsiSupport.Yes,
            ColorSystem = ColorSystemSupport.NoColors,
            Interactive = InteractionSupport.Yes,
            Out = new AnsiConsoleOutput(Console.Out),
        });
        plain.Profile.Width = 100;
        AnsiConsole.Console = new KeyScript(plain, script);
    }

    // ---------- IAnsiConsoleInput ----------

    public bool IsKeyAvailable() => keys.Count > 0;

    public ConsoleKeyInfo? ReadKey(bool intercept)
    {
        if (keys.Count == 0)
        {
            // the script ran out: stop here instead of waiting forever
            Console.Out.WriteLine();
            Console.Out.WriteLine("[test keys used up]");
            Console.Out.Flush();
            Environment.Exit(0);
        }

        return keys.Dequeue();
    }

    public Task<ConsoleKeyInfo?> ReadKeyAsync(bool intercept, CancellationToken cancellationToken) => Task.FromResult(ReadKey(intercept));

    // ---------- IAnsiConsole, passed through ----------

    public Profile Profile => inner.Profile;

    public IAnsiConsoleCursor Cursor => inner.Cursor;

    public IAnsiConsoleInput Input => this;

    public IExclusivityMode ExclusivityMode => inner.ExclusivityMode;

    public RenderPipeline Pipeline => inner.Pipeline;

    public void Clear(bool home) => Console.Out.WriteLine("\n──────── screen ────────");

    public void Write(IRenderable renderable) => inner.Write(renderable);
}
