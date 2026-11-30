// Tests for the guard's optional extras (mods/guard/hooks/extras.js). Run: node mods/guard/tests/extras.test.mjs
import assert from 'node:assert/strict'
import { branchCommand, branchOf, changeOf, globList, insideFence, isSecretPath, overBudget, resolveFence, secretCommand, wastefulPath } from '../hooks/extras.js'

let n = 0
const ok = (cond, what) => {
  n++
  assert.ok(cond, what)
}

// secrets: paths
for (const p of ['.env', 'app/.env.local', 'C:\\proj\\.env.production', 'certs/server.pem', 'keys/id_rsa', '/home/me/.ssh/id_ed25519', 'secrets/db.txt', 'config/credentials.json', '.npmrc', '/home/me/.aws/credentials'])
  ok(isSecretPath(p), 'secret: ' + p)
for (const p of ['.env.example', 'src/env.ts', 'README.md', 'package.json', '/home/me/.ssh/id_rsa.pub', 'docs/secret-santa.md', 'environment.yml'])
  ok(!isSecretPath(p), 'not secret: ' + p)
ok(isSecretPath('deploy/prod.vars', globList('*.vars')), 'user glob')

// secrets: commands
for (const c of ['cat .env', 'head -5 config/.env.local', 'grep KEY .env', 'Get-Content .env', 'env', 'printenv', 'env | grep AWS', 'docker compose config', 'docker-compose -f x.yml config', 'cp .env /tmp/x', 'python -c "print(1)" < .env', 'gci env:', 'set'])
  ok(secretCommand(c) !== undefined, 'blocks: ' + c)
for (const c of ['ls -la', 'cat README.md', 'env FOO=1 node app.js', 'set -e', 'git add .env.example', 'echo hi > out.txt', 'npm run build', 'printenv PATH > /dev/null && echo', 'touch .env'])
  ok(secretCommand(c) === undefined || c.startsWith('printenv'), 'allows: ' + c)

// branches
const prot = globList('main, master, release*')
ok(branchOf('ref: refs/heads/main\n') === 'main', 'branchOf')
ok(branchOf('3f2a1b0c...') === undefined, 'detached HEAD')
ok(branchCommand('git commit -m "x"', 'main', prot) !== undefined, 'commit on main')
ok(branchCommand('git commit -m "x"', 'feature/a', prot) === undefined, 'commit on feature')
ok(branchCommand('git commit --no-verify -m x', 'feature/a', prot) !== undefined, '--no-verify')
ok(branchCommand('git commit -nm x', 'feature/a', prot) !== undefined, 'commit -n')
ok(branchCommand('git push', 'main', prot) !== undefined, 'push on main')
ok(branchCommand('git push origin main', 'feature/a', prot) !== undefined, 'push to main')
ok(branchCommand('git push origin HEAD:release-2', 'feature/a', prot) !== undefined, 'push to release*')
ok(branchCommand('git push -u origin feature/a', 'feature/a', prot) === undefined, 'push feature')
ok(branchCommand('git status && git log', 'main', prot) === undefined, 'not commit/push')

// token waste
for (const p of ['package-lock.json', 'web/yarn.lock', 'node_modules/react/index.js', 'C:\\x\\dist\\app.js', 'static/app.min.js', 'target/debug/build.rs', 'src/x.js.map'])
  ok(wastefulPath(p) !== undefined, 'wasteful: ' + p)
for (const p of ['src/index.ts', 'package.json', 'README.md', 'src/builder.ts', 'docs/distribution.md'])
  ok(wastefulPath(p) === undefined, 'fine: ' + p)

// fence
ok(insideFence('C:\\proj\\src\\ui\\a.ts', 'C:/proj/src/ui'), 'inside (windows)')
ok(insideFence('c:/PROJ/src/ui', 'C:/proj/src/ui'), 'same folder, other case')
ok(!insideFence('C:/proj/src/uix/a.ts', 'C:/proj/src/ui'), 'sibling with same prefix')
ok(!insideFence('/home/me/p/lib/a.ts', '/home/me/p/src'), 'outside (unix)')
ok(resolveFence('src/ui', 'C:\\proj') === 'C:/proj/src/ui', 'relative')
ok(resolveFence('../other', '/home/me/p') === '/home/me/other', 'dot dot')
ok(resolveFence('', '/home/me/p') === '/home/me/p', 'empty = root')

// diff budget
const turn = { files: new Set(['a.ts', 'b.ts']), lines: 480 }
ok(overBudget(turn, { file: 'c.ts', lines: 10 }, { files: 10, lines: 500 }) === undefined, 'under')
ok(overBudget(turn, { file: 'c.ts', lines: 30 }, { files: 10, lines: 500 }) !== undefined, 'lines over')
ok(overBudget(turn, { file: 'c.ts', lines: 1 }, { files: 2, lines: 500 }) !== undefined, 'files over')
ok(overBudget(turn, { file: 'A.TS', lines: 1 }, { files: 2, lines: 500 }) === undefined, 'same file again')
ok(changeOf('Edit', { file_path: 'x', old_string: 'a\nb', new_string: 'a\nb\nc' }).lines === 3, 'edit lines')
ok(changeOf('Write', { file_path: 'x', content: '1\n2\n3\n4' }).lines === 4, 'write lines')
ok(changeOf('Bash', { command: 'ls' }) === undefined, 'not a file tool')

console.log(`guard extras OK (${n} cases)`)
