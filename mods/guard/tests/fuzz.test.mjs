// The guard must never crash on a command: a crash makes it block for safety, which would stop ordinary work.
// This throws thousands of messy commands at it (real-world one-liners, plus random mixes of shell syntax,
// brackets, quotes, slices, paths and odd characters) in both shells, from several folders, and fails if
// anything throws. Deterministic: the same seed gives the same commands every run.
import { check, touchesGuard, guardFileChange } from '../hooks/rules.js'

let seed = 20261127
const rand = n => {
  seed = (seed * 1103515245 + 12345) % 2147483648

  return seed % n
}
const pick = list => list[rand(list.length)]

const realWorld = [
  `python -c "lines=open('a.txt').read().split('\\n'); print(lines[i-1:i+18])"`,
  `node -e "const a=[1,2,3]; console.log(a[0], a.slice(-2), /[a-z]+/.test('x'))"`,
  `awk '{print $1}' file | sort | uniq -c | sort -rn | head -20`,
  `jq '.items[] | select(.name | test("^[A-Z]"))' data.json`,
  `find . -name '*.[ch]' -o -name '[!.]*' | xargs grep -l 'TODO'`,
  `grep -E '[[:alpha:]]+[0-9]{2,}' log.txt`,
  `sed -E 's/([a-z])([A-Z])/\\1_\\2/g' names.txt`,
  `for f in *.{js,ts}; do echo "$f"; done`,
  `echo "$((1 + [2]))"; ls [abc]*.txt; rm -f build/[0-9]*.o`,
  `Get-ChildItem | Where-Object { $_.Name -match '^[a-z]+\\d' } | Select-Object -First 5`,
  `$a = @(1,2,3); $a[0..1] | ForEach-Object { $_ * 2 }`,
  `[System.IO.Path]::Combine($env:TEMP, 'x[1].txt')`,
  `cmd /c "dir /b *.txt & echo %PATH:~0,10%"`,
  `git log --format='%H %s' -n 5 -- 'src/[a-z]*'`,
  `curl -s 'https://api.example.com/x?a[]=1&b[c]=2' | jq '.[0]'`,
  `rm -rf ./node_modules/.cache/[0-9a-f]*`,
  `cat <<'EOF' > x.py\nprint([i for i in range(10)][2:5])\nEOF`,
  `bash -c 'arr=(a b c); echo "\${arr[@]:1:2}"'`,
  `printf '%s\\n' "\${HOME:?}" "\${x:-[default]}" "\${y//[aeiou]/_}"`,
  `ls ~/.claude/[sp]* 2>/dev/null; cat ~/.claude/settings.json | jq '.enabledPlugins | keys[]'`,
]

const tokens = [
  'rm', '-rf', 'cp', 'mv', 'sed', '-i', 'echo', 'cat', 'git', 'push', '-f', 'tar', 'xzf', '-C', 'rsync', '-a', 'find', '-delete', 'xargs',
  'Remove-Item', '-Recurse', 'Copy-Item', 'cmd', '/c', 'powershell', '-c', 'bash', 'sh', '-c', 'eval', 'cd', 'pushd', 'popd', 'unzip', '-d',
  '~', '~/', '$HOME', '${HOME:?}', '$env:USERPROFILE', '%USERPROFILE%', '/', '/c/Users/me', 'C:\\Users\\me', '.', '..', '*', '.*',
  '~/.claude', '~/.claude/settings.json', '~/.claude/my-mods', 'a[i-1:i+18]', '[z-a]', '[', ']', '[[', ']]', '[!x]', '[^a]', '{a,b}', '{',
  '}', '(', ')', '$(', '`', '"', "'", '\\', '|', '|&', '&&', '||', ';', '&', '>', '>>', '2>&1', '&>', '<', '<<', '<<<', '<<EOF', '=', ':',
  '--target-directory=', '-t', '-T', '/MIR', '//c', '%', '$', '@', '#', '!', '?', '+', '\n', '\t', 'É', '中', '😀', '\u0000',
]

const commands = [...realWorld]

for (let i = 0; i < 4000; i++) {
  const n = 1 + rand(9)
  const parts = []

  for (let k = 0; k < n; k++) parts.push(pick(tokens))
  commands.push(parts.join(rand(4) === 0 ? '' : ' '))
}

const folders = [undefined, '/home/me', 'C:/Users/me', 'C:\\Users\\me\\proj', '~/.claude', '/root']
let bad = 0
let runs = 0

for (const cmd of commands) {
  for (const powershell of [false, true]) {
    for (const cwd of folders) {
      runs++

      try {
        check(cmd, { powershell, cwd })
        touchesGuard(cmd, powershell, 0, cwd)
      } catch (e) {
        bad++
        if (bad <= 10) console.log('CRASH:', JSON.stringify(cmd), powershell ? '(ps)' : '(sh)', cwd ?? '', '->', String(e.message).slice(0, 160))
      }
    }
  }
}

for (const path of ['~/.claude/settings.json', 'C:\\x[1]\\settings.json', '/tmp/[a-z]', '', '[']) {
  for (const text of ['{', '{"enabledPlugins":{"guard@pinkmods":[1]}}', 'null', '[]', '\u0000']) {
    runs++

    try {
      guardFileChange(path, text, text)
    } catch (e) {
      bad++
      console.log('CRASH (file):', path, JSON.stringify(text), '->', String(e.message).slice(0, 160))
    }
  }
}

console.log(bad === 0 ? `guard fuzz OK (${runs} runs, no crashes)` : `${bad} crashes in ${runs} runs`)
process.exit(bad === 0 ? 0 : 1)
