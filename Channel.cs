using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;

namespace ClaudeModManager;

// A long-lived `ssh host bash -s` whose remote shell loops over lines of "<file>\t<base64>" and answers
// "ok <file>" after each one is in place. A final ":keep" line lists every file that should exist;
// the server deletes the others, so a reset here (a deleted settings file) reaches the server too. A settings change costs one line over an open connection
// (about the network round trip) instead of a fresh SSH handshake (about 2 seconds), and a sync only
// counts as done once the server has acknowledged every file.
sealed class SyncChannel : IDisposable
{
    const string Loop = """
mkdir -p "$HOME/.claude/my-mods/live"
D="$HOME/.claude/my-mods/live"
while IFS=$'\t' read -r n b; do
  if [ "$n" = ":keep" ]; then
    keep=$(printf %s "$b" | base64 -d)
    for f in "$D"/*.json; do [ -e "$f" ] || continue; k=${f##*/}; printf '%s\n' "$keep" | grep -qxF -- "$k" || rm -f -- "$f"; done
    echo "ok :keep"
    continue
  fi
  case "$n" in ''|*/*|.*) continue;; esac
  printf %s "$b" | base64 -d > "$HOME/.claude/my-mods/live/$n.tmp" && mv "$HOME/.claude/my-mods/live/$n.tmp" "$HOME/.claude/my-mods/live/$n" && echo "ok $n"
done
""";

    static readonly ConcurrentDictionary<string, SyncChannel> Open = new();

    readonly string host;
    readonly object gate = new();
    readonly SemaphoreSlim turn = new(1, 1);
    readonly ConcurrentQueue<string> acks = new();
    Process? proc;

    SyncChannel(string host) => this.host = host;

    public static SyncChannel For(string host) => Open.GetOrAdd(host, h => new SyncChannel(h));

    public static void CloseAll()
    {
        foreach (var c in Open.Values)
        {
            c.Dispose();
        }
    }

    bool Alive => proc != null && !proc.HasExited;

    void Start(string sshExe)
    {
        var psi = new ProcessStartInfo(sshExe)
        {
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
        };

        foreach (var a in new[] { "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-o", "ServerAliveInterval=20", "-o", "ServerAliveCountMax=3", host, "bash", "-s" })
        {
            psi.ArgumentList.Add(a);
        }

        while (acks.TryDequeue(out _))
        {
        }

        proc = Process.Start(psi)!;
        proc.OutputDataReceived += (_, e) =>
        {
            if (e.Data != null && e.Data.StartsWith("ok "))
            {
                acks.Enqueue(e.Data[3..]);
            }
        };
        proc.ErrorDataReceived += (_, _) => { };
        proc.BeginOutputReadLine();
        proc.BeginErrorReadLine();
        proc.StandardInput.NewLine = "\n";
        proc.StandardInput.WriteLine(Loop);
        proc.StandardInput.Flush();
    }

    // Opens the connection ahead of time so the first change is as fast as the rest.
    public void Warm(string sshExe)
    {
        lock (gate)
        {
            try
            {
                if (!Alive)
                {
                    DisposeLocked();
                    Start(sshExe);
                }
            }
            catch
            {
                DisposeLocked();
            }
        }
    }

    bool Write(string sshExe, IReadOnlyList<(string Name, string Json)> files, bool complete)
    {
        lock (gate)
        {
            for (var attempt = 0; attempt < 2; attempt++)
            {
                try
                {
                    if (!Alive)
                    {
                        Dispose();
                        Start(sshExe);
                    }

                    while (acks.TryDequeue(out _))
                    {
                    }

                    foreach (var (name, json) in files)
                    {
                        proc!.StandardInput.WriteLine(name + "\t" + Convert.ToBase64String(Encoding.UTF8.GetBytes(json)));
                    }

                    // Only a complete snapshot may tell the server what to delete: a file that couldn't be
                    // read just now (locked mid-replace) must not vanish there.
                    if (complete)
                    {
                        var keep = string.Join("\n", files.Select(f => f.Name));
                        proc!.StandardInput.WriteLine(":keep\t" + Convert.ToBase64String(Encoding.UTF8.GetBytes(keep)));
                    }

                    proc!.StandardInput.Flush();

                    return true;
                }
                catch
                {
                    DisposeLocked();
                }
            }

            return false;
        }
    }

    // Sends the files and waits until the server has acknowledged every one. The snapshot is taken
    // inside the turn, so two overlapping syncs can never leave the older settings on the server.
    public async Task<bool> SendConfirmed(string sshExe, Func<(IReadOnlyList<(string Name, string Json)> Files, bool Complete)> snapshot, int waitMs)
    {
        await turn.WaitAsync();

        try
        {
            // Even with no files the keep list is sent: the server then clears its copies.
            var (files, complete) = snapshot();

            if (!Write(sshExe, files, complete))
            {
                return false;
            }

            var expected = new HashSet<string>(files.Select(f => f.Name));

            if (complete)
            {
                expected.Add(":keep");
            }
            var until = DateTime.UtcNow.AddMilliseconds(waitMs);

            while (DateTime.UtcNow < until)
            {
                while (acks.TryDequeue(out var name))
                {
                    expected.Remove(name);
                }

                if (expected.Count == 0)
                {
                    return true;
                }

                await Task.Delay(30);
            }

            // No answer: the connection may be dead. Drop it so the next send starts a fresh one.
            Dispose();

            return false;
        }
        finally
        {
            turn.Release();
        }
    }

    public void Dispose()
    {
        lock (gate)
        {
            DisposeLocked();
        }
    }

    void DisposeLocked()
    {
        try
        {
            if (proc != null && !proc.HasExited)
            {
                proc.StandardInput.Close();
                proc.WaitForExit(500);

                if (!proc.HasExited)
                {
                    proc.Kill(true);
                }
            }
        }
        catch
        {
        }

        proc?.Dispose();
        proc = null;
    }
}
