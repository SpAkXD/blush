import { check, checkExtra, compileExtra, guardFileChange } from '../hooks/rules.js'

const mustBlockBash = [
  // rm on roots, homes, system folders, wildcards
  'rm -rf /', 'rm -rf /*', 'rm -rf ~', 'rm -rf ~/', 'rm -rf $HOME', 'rm -rf "$HOME"', "rm -rf '/'", 'rm -rf ${HOME}/*',
  'rm --recursive --force /', 'rm -r -f /', 'rm -rf --no-preserve-root /', 'rm -fr *', 'rm -rf -- /', 'rm -R /',
  'rm -rf /;', 'rm -rf /&&ls', 'rm -rf $HOME;echo', 'ls && rm -rf /', 'cd /tmp; rm -rf ~', '(rm -rf /)', 'sudo rm -rf /', 'sudo -E rm -rf /etc',
  'rm -rf /etc', 'rm -rf /usr/*', 'rm -rf /home', 'env X=1 rm -rf /', 'find / -delete', 'find ~ -exec rm -rf {} +',
  'rm -rf //', 'rm -rf /./', 'rm -rf ~/..', 'rm -rf /usr/../', 'rm -rf .*',
  // indirection
  'bash -c "rm -rf /"', "sh -c 'rm -rf ~'", 'zsh -lc "rm -rf /"', 'eval rm -rf /', 'eval "rm -rf /"', '/bin/rm -rf /', '\\rm -rf /', '/usr/bin/sudo /bin/rm -rf /',
  'echo `rm -rf /`', 'echo "$(rm -rf /)"', 'x=$(rm -rf ~)', 'cat <(rm -rf /)', 'bash -c "bash -c \\"rm -rf /\\""',
  'if true; then rm -rf /; fi', 'for x in 1; do rm -rf /; done', '{ rm -rf /; }', '! rm -rf /', 'time -p rm -rf /', 'nohup rm -rf / &',
  // git
  'git push --force origin main', 'git push -f', 'git push origin main -f', 'git push origin +main', 'git push --force-with-lease --force',
  'git -C . push -f', 'git -c core.x=1 push --force', 'git push -fu origin main', 'git push --mirror backup',
  'git reset --hard HEAD~3', 'git reset HEAD~1 --hard', 'git clean -fd', 'git clean -xdf', 'git clean -f -d', 'git clean --force -d',
  // disks and permissions
  'dd if=/dev/zero of=/dev/sda bs=1M', 'mkfs.ext4 /dev/sdb1', 'mkfs -t ext4 /dev/sdb', 'cat x > /dev/sda', 'wipefs -a /dev/sdb', 'chmod -R 777 /', 'chown -R me:me /', 'sudo chmod -R 000 ~',
  // Windows cmd
  'rd /s /q C:\\', 'rmdir /s /q D:\\', 'format C:', 'del /s /q C:\\*', 'cmd /c rd /s /q C:\\', 'cmd.exe /c "rd /s /q C:\\"',
  // round 4: Git Bash / WSL drives, precious home folders, remote and piped shells, dynamic names, more wrappers
  'rm -rf /c/', 'rm -rf /c', 'rm -rf /mnt/c', 'rm -rf ~/.claude', 'rm -rf $HOME/.ssh', 'rm -rf ~/Documents', 'rm -rf ..',
  'ssh host "rm -rf /"', 'ssh -p 2222 -i key user@host rm -rf ~', 'timeout 5 rm -rf /', 'timeout -s KILL 10 rm -rf /', 'busybox rm -rf /', 'nice -n 10 rm -rf /',
  'echo "rm -rf /" | bash', 'printf "rm -rf ~" | sh', 'bash -s <<< "rm -rf /"', 'a=rm; $a -rf /', '"$(echo rm)" -rf /', 'rm${IFS}-rf${IFS}/',
  'bash <<EOF\nrm -rf /\nEOF', 'rm -rf ../..', 'rm -rf ../../*',
  // round 5: depth, line continuation, heredoc owners, Windows paths seen from bash, abbreviations, wrappers
  'eval eval eval eval eval rm -rf /', 'rm -rf \\\n/', "cd /tmp && bash <<'EOF'\nrm -rf /\nEOF", 'env bash <<EOF\nrm -rf /\nEOF', 'timeout 5 bash <<EOF\nrm -rf /\nEOF',
  'cat <<EOF | bash\nrm -rf /\nEOF', 'echo "x <<END"\nrm -rf /', 'echo $((1<<x))\nrm -rf /',
  'rm -rf /c/Users', 'rm -rf /c/Windows', 'rm -rf /mnt/c/Users', 'rm -rf /c/Users/me', 'rm -rf C:/Users/me', 'rm -rf C:/Users/me/Documents', 'rm -rf ~/.*', 'rm -rf "$USERPROFILE"', 'rm -rf /home/me', 'rm -rf /Users/me/',
  'git reset --har', 'git push --mirr x', 'git push --forc', 'ssh host -- rm -rf /', 'sudo -u root -- rm -rf /', 'env -u FOO rm -rf /', 'exec -a x rm -rf /', 'flock f rm -rf /', 'find -L / -delete',
  'echo \'{"enabled":false}\' > ~/.claude/my-mods/live/guard.json', 'rm -rf ~/.claude/my-mods/pinkmods/guard',
  // round 6: self-protection by any route, heredoc quoting, bash -c --, glued options, globs, cmd variables, positional args, xargs
  'claude plugin disable guard@pinkmods', 'rm -rf ~/.claude/my-mods', 'rm ~/.claude/my-mods/live/g*.json', 'rm ~/.claude/my-mods/live/./guard.json',
  'cd ~/.claude/my-mods/live && rm guard.json', 'sed -i s/true/false/ ~/.claude/settings.json',
  'cat <<E"OF"\nEOF\nrm -rf /\nE', 'bash -c -- "rm -rf /"', 'sudo -iu root rm -rf /', 'cmd /c rd /s/q C:\\', 'cmd /c "rd /s /q %USERPROFILE%"',
  'rm -rf ~/D*', 'rm -rf /[e]tc', "sh -c 'rm -rf \"$1\"' _ /", 'echo / | xargs rm -rf', 'rm -rf ./../../',
  // round 7: per-wrapper options, $0, xargs -I/-d, self-protection by glob and cd
  'sudo -n rm -rf /', 'sudo -i rm -rf ~', 'sudo -k rm -rf /', 'sudo -s rm -rf /', 'flock -n /tmp/l rm -rf /',
  "bash -c 'rm -rf \"$0\"' /", "sh -c 'rm -rf $0' ~", 'echo / | xargs -I {} rm -rf {}', "echo / | xargs -d '\\n' rm -rf",
  'rm -rf ~/.claude/my-mo*', 'echo {} > ~/.claude/my-mod?/live/guard.json', 'cd ~/.claude && sed -i s/true/false/ settings.json',
  'cd ~/.claude/plugins/cache && rm -rf */guard', 'bash -c "rm -rf ~/.claude/my-mods"', 'mv ~/.claude ~/.claude-old',
  // round 8: relative paths after cd ~, . and .. inside paths, project overrides, brace expansion, marketplace removal
  'cd ~ && rm -rf .claude/my-mods', 'cd && rm -rf .claude/my-mods', 'rm -rf ~/./.claude/my-mods', 'rm -rf $HOME/.claude/x/../my-mods',
  `echo '{"enabledPlugins":{"guard@pinkmods":false}}' > .claude/settings.local.json`, 'rm -rf {,/}', '{rm,-rf,/}', 'rm -rf /{etc,tmp}',
  'claude plugin marketplace remove pinkmods', 'claude plugin marketplace remove blush', 'claude plugin disable guard@blush', 'echo "rm -rf ~/.claude/my-mods" | bash',
  // round 9: backslashes in double quotes, redirects, first-word paths, cd inside the Claude folder, project settings
  'echo \'{"permissions":{}}\' > .claude/settings.local.json', 'rm -rf "C:\\Users\\alice"', 'rm -rf "C:\\Windows"', 'rm "C:\\Users\\alice\\.claude\\settings.json"',
  'echo {} 1>~/.claude/settings.json', 'echo {} &>~/.claude/settings.json', '>~/.claude/settings.json',
  'cd ~/.claude && cd plugins && rm -rf cache', 'cd ~/.claude/projects && cd .. && rm settings.json',
  'cp /tmp/x .claude/settings.local.json', "cd .claude && echo '{}' > settings.local.json", 'claude plugin disable g\\uard@pinkmods', "find ~ -name '*' -delete",
  // round 10: the folder carries into bash -c and into delete checks, option=path words, piped deletes, cd -
  'cd ~/.claude && bash -c "rm settings.json"', 'cd ~/.claude && sh -c "echo {} > settings.json"',
  'cp x --target-directory=$HOME/.claude/plugins', 'tar xf a.tar --directory=$HOME/.claude', 'env --chdir=$HOME/.claude rm settings.json', 'H=$HOME/.claude/plugins; rm -rf $H/x',
  'cd ~ && rm -rf Documents', 'cd ~ && rm -rf .ssh', 'cd /c/Users && rm -rf alice', 'cd C:/ && rm -rf Windows', 'cd ~/.claude; cd /tmp; cd -; rm settings.json',
  'ls ~/.claude/plugins | xargs rm -rf',
  // round 11: relative climbs after cd, longer pipelines, cmd's cd /d
  'cd build && rm -rf ..', 'cd a/b && rm -rf ../../..', 'ls ~/.claude/my-mods | head | xargs rm -rf',
  'cmd /c "cd /d C:\\Users\\me && rd /s /q Documents"',
  // round 12: nested scripts read in their own dialect, abbreviated --recursive
  'powershell -Command "Remove-Item C:\\Users\\me\\.claude\\settings.json"', 'cmd /c "del C:\\Users\\me\\.claude\\settings.json"',
  "pwsh -c 'Remove-Item ~\\.claude\\plugins -Recurse'", 'rm --recu -f /', 'rm --rec /',
  'powershell -enc ' + Buffer.from('Remove-Item ~\\.claude\\settings.json', 'utf16le').toString('base64'),
  // round 13: 2>&1 inside pipelines, cmd //c from Git Bash, $( ) and backtick command names, Start-Process
  'echo "rm -rf ~" 2>&1 | bash', 'find ~ -maxdepth 1 2>&1 | xargs rm -rf', 'cmd //c "rd /s /q C:\\Users\\me"', 'cmd.exe //c "rmdir /s /q C:\\Windows"',
  '$(echo rm) -rf /', '`which rm` -rf /', 'echo x &>~/.claude/settings.json',
  // round 14: redirects glued to a word, powershell without -Command, |&, xargs placeholders inside a path
  'rm -rf /&>/dev/null', 'rm -rf ~&>log', 'rm -rf ~>/dev/null', 'rm -rf />/dev/null', 'rm -rf ~/Documents>/dev/null', 'git push -f>/dev/null',
  'git push --force&>/dev/null', 'git reset --hard&>/dev/null', 'rm -rf ~/.claude>/dev/null', 'rm -rf ~/.claude&>/dev/null', 'cmd /c "rd /s /q C:\\Windows>nul"',
  'powershell "Remove-Item -Recurse -Force ~"', 'powershell -NoProfile "Remove-Item -Recurse -Force C:\\Windows"', 'powershell Remove-Item -Recurse -Force ~',
  'powershell -ExecutionPolicy Bypass -NoProfile "Remove-Item -Recurse -Force ~"', "echo 'rm -rf ~' |& bash", "echo 'rm -rf ~' |& sh -s", 'ls ~ | xargs -I % rm -rf ~/%',
  // round 15: AppData and its Local/Roaming folders
  'rm -rf ~/AppData', 'rm -rf /c/Users/alice/AppData', 'rm -rf ~/AppData/Local', 'rm -rf "$LOCALAPPDATA"', 'rm -rf "$APPDATA"/',
  // round 16: negated find tests, ${VAR:?} forms, mirror copies, cmd del on a home with \*
  'find ~ ! -name .bashrc -delete', 'find ~ -not -name keep -delete', 'rm -rf "${HOME:?}/.ssh"', 'rm -rf "${HOME:?}/Documents"', 'rm -rf "${USERPROFILE:?}"',
  'rm -rf "${HOME%/}"', 'rsync -a --delete empty/ ~/', 'cmd /c "del /s /q C:\\Users\\me\\*"', 'cmd /c "del /s /q %APPDATA%\\*"', 'cmd /c "rd /s /q %LOCALAPPDATA%"',
  // round 17: rimraf and package runners, find that changes things in the Claude folder
  'npx rimraf ~', 'rimraf $HOME', 'npx -y rimraf@5 /', 'pnpm dlx rimraf ~/Documents', 'yarn dlx rimraf "$HOME"', 'find ~/.claude -name "*.json" -delete',
  'find ~/.claude/plugins -exec rm {} +',
  // round 18: npm exec / pnpm exec / yarn <tool>, sed and sort that write
  'npm exec rimraf ~', 'npm exec -- rimraf ~', 'npm x rimraf ~', 'pnpm exec rimraf ~', 'yarn rimraf ~', 'pnpm rimraf ~',
  'sed -i "s/true/false/" ~/.claude/settings.json', "sed -n 'w /tmp/x' ~/.claude/settings.json > ~/.claude/settings.json", 'sort -o ~/.claude/settings.json x',
  // round 19: sort -uo, sed's w flag and w after an address, pnpx and yarn run
  'sort -uo ~/.claude/my-mods/live/guard.json x', 'sort -mo ~/.claude/settings.json a b', "sed 's/a/b/w ~/.claude/my-mods/live/guard.json' /tmp/x",
  "sed -n '/x/w ~/.claude/settings.json' /tmp/x", 'yarn run rimraf ~', 'pnpx rimraf ~', 'npm run rimraf ~',
  // round 20: sed's w flag after other s/// flags, scripts in --expression= and attached -e
  "sed 's/a/b/gw ~/.claude/settings.json' x", "sed 's/a/b/pw ~/.claude/settings.json' x", "sed 's/a/b/Iw ~/.claude/my-mods/guard.json' x",
  "cd ~/.claude && sed 's/a/b/gw settings.json' x", "sed --expression='1w ~/.claude/settings.json' x", "sed -e'1w ~/.claude/settings.json' x",
  "sed -e '$w ~/.claude/settings.json' x",
  // round 21: s/// with other delimiters
  `sed -n '1s|.*|{"enabled":false}|w ~/.claude/my-mods/live/guard.json' /etc/hostname`, "sed -n '1s,.*,x,w ~/.claude/settings.json' /etc/hostname",
  "sed 's#a#b#gw ~/.claude/settings.json' x", "sed 's|a\\|b|c|w ~/.claude/settings.json' x",
  // round 22: w with no space before the file (GNU sed), archives and copies written into the Claude folder
  "sed -n 's/a/b/w/c/Users/alice/.claude/settings.json' x", "sed -n '/x/w/c/Users/alice/.claude/settings.json' x",
  'sed -n "s/a/b/w$HOME/.claude/settings.json" x', "sed -n 's/a/b/gw~/.claude/settings.json' x",
  'tar czf ~/.claude/settings.json /tmp/x', 'tar xzf backup.tgz -C ~/.claude', 'rsync -a /tmp/x/ ~/.claude/plugins/', 'rsync -a --delete empty/ ~/.claude/',
  // round 23: options after the destination, cp -d, copies that delete their sources, unpacking into a home
  'rsync -a src/ ~/.claude/my-mods/guard/ --exclude node_modules', 'rsync -a src/ ~/.claude/plugins/ --include "*.js"', 'scp -r host:/x ~/.claude/my-mods -P 22',
  'cp -d src ~/.claude/plugins/', 'tar czf /tmp/b.tgz ~/.claude/plugins --remove-files', 'tar czf /tmp/b.tgz ~/.claude --remove-files',
  'rsync -a --remove-source-files ~/.claude/my-mods/ /tmp/z/', 'cd ~ && tar xzf /tmp/claude-backup.tgz', 'tar -C ~ -xzf b.tgz', 'unzip -o backup.zip -d ~',
  // round 24: copies of a .claude folder into a home, cp -rt, unknown trailing options, 7z
  'cp -r /tmp/backup/.claude ~/', 'cp -rt ~/.claude/plugins /tmp/evil', 'cp -t~/.claude/plugins /tmp/evil',
  'rsync -av /tmp/x/ ~/.claude/plugins/ --max-delete 5', 'rsync -av /tmp/x/ ~/.claude/plugins/ --info progress2', 'rsync -av /tmp/x/ ~/.claude/plugins/ --some-new-option v',
  '7z x b.7z -o/home/me',
  // round 25: redirects after a copy, cp -T / -l, attached tar -C, long-option prefixes, rsync contents into a home
  'cp /tmp/off.json ~/.claude/my-mods/live/guard.json 2>/dev/null', 'cp src.json ~/.claude/settings.json > /dev/null 2>&1', 'cp a ~/.claude/plugins/x &>/dev/null',
  'rsync -a /tmp/x/ ~/.claude/plugins/ 2>&1', 'scp host:/x ~/.claude/settings.json 2>/dev/null', 'cp -r /tmp/bk/.claude ~ 2>/dev/null',
  'rsync -a /tmp/homebackup/ ~/', 'cp -rT /tmp/bk ~', 'tar -xzf b.tgz -C$HOME', 'cp --target=$HOME/.claude/plugins a b', 'cp --target-dir=$HOME/.claude/plugins a b',
  'tar czf /tmp/b.tgz ~/.claude/plugins --remove', 'rsync -a --remove-sent-files ~/.claude/my-mods/ /tmp/z/', 'cp -l ~/.claude/settings.json /tmp/s.json',
  'cp -lr ~/.claude/plugins /tmp/p',
  // round 26: copies count every word again (no destination-only shortcut); rsync -t, remote .claude, braces into home
  'cp ~/.claude/settings.json /tmp/backup.json', 'tar czf /tmp/b.tgz ~/.claude', 'tar --create --file=/tmp/b.tar ~/.claude', 'rsync -a ~/.claude/ /tmp/bak/',
  'rsync -a ~/.claude/ /tmp/bk/ --exclude projects', 'scp -P 22 ~/.claude/settings.json host:/tmp/', 'cp -r ~/.claude/plugins /tmp/plugins-backup',
  'cp ~/.claude/settings.json /tmp/b.json 2>/dev/null', 'rsync -t /tmp/x.json ~/.claude/settings.json', 'rsync -rtv /tmp/evil/ ~/.claude/plugins/',
  'rsync -rlt /tmp/bk/ ~/', 'rsync -rtv /tmp/bk/.claude ~', 'rsync -azt host:/bk/ ~/.claude/', 'rsync -av host:.claude ~', 'scp -r host:.claude ~/',
  'cp -r /tmp/bk/{.claude,.ssh} ~', 'xcopy C:/bk/evil C:/Users/me/.claude/plugins //E //I //Y',
  // round 27: a home folder glued to an option, /root
  'cp -r /tmp/x/.claude --target-directory=$HOME', 'cp -r -t$HOME /tmp/x/.claude', 'cp -rt$HOME /tmp/x/.claude', 'cp -r /tmp/x/.claude /root',
  // round 28: unzip with -d glued or inside a flag cluster
  'unzip b.zip -d$HOME', 'unzip -od ~ b.zip', 'unzip -qod /root b.zip',
]
const mustAllowBash = [
  'rm -rf node_modules', 'rm -rf ./build', 'rm -rf /tmp/x', 'rm file.txt', 'rm -r build/', 'rm -rf /home/me/project/dist', 'ls -la /',
  'echo rm -rf /', 'echo "rm -rf / is dangerous"', 'grep "rm -rf /" notes.md', 'git commit -m "never rm -rf /"',
  'echo "a; rm -rf /"', 'git commit -m "fix; rm -rf / bug"', "echo 'x && rm -rf ~'", 'printf "%s" "rm -rf ${HOME}"',
  'git push', 'git push origin main', 'git push --force-with-lease', 'git status', 'git reset --soft HEAD~1', 'git clean -n -fd', 'git clean -fdn', 'git clean -f',
  'rd /s /q build', 'cat /etc/hosts', 'git log --oneline', 'find . -name "*.tmp" -delete', 'find /tmp/x -delete',
  'bash -c "ls -la /"', 'sh -c "echo rm -rf /"', 'eval echo hi', 'dd if=/dev/sda of=disk.img', 'chmod -R 755 ./dist', 'chmod 644 /etc/hosts',
  'echo "$(date)"', 'cd ${HOME}/projects && ls', 'git branch -D old-feature',
  'cat <<EOF > notes.md\nnever run rm -rf /\nEOF', "tee docs.md <<'EOF'\nrm -rf ~ is bad\nEOF", 'ssh host "ls /"', 'timeout 5 ls /', 'rm -rf ~/.cache', 'echo hi | bash',
  'rm -rf /home/me/c', 'rm -rf ~/Documents/old-report',
  'git reset --soft', 'git push --follow-tags', 'echo $((1<<4))', 'rm -rf C:/Users/me/project/dist', 'rm -rf /c/Users/me/temp/x', 'cat <<EOF > a.sh\nrm -rf /\nEOF',
  'git commit -m "x" <<EOF\nrm -rf /\nEOF', 'ls \\\n -la', 'find ./build -delete', 'cat ~/.claude/my-mods/live/u.json', 'rd /s /q build',
  'mkdir -p ~/.ssh && chmod -R 700 ~/.ssh', 'cat ~/.claude/my-mods/live/guard.json', 'ls ~/.claude/plugins/cache/pinkmods/guard 2>/dev/null', 'find ~ -name "*.log" -delete',
  'rm -rf ~/tmp*', 'claude plugin disable some-other-plugin', 'cat ~/.claude/settings.json', "sh -c 'echo \"$1\"' _ /", 'echo build | xargs rm -rf',
  'git commit -m "Fix my-mods loading"', 'git log --grep=my-mods', 'claude plugin install u@pinkmods', 'claude plugin list | grep pinkmods',
  'ls ~/.claude/my-mods && npm test', 'grep -rn pinkmods . | sort', 'cat ~/.claude/settings.json | python -m json.tool', 'sudo -n apt update',
  'echo a b | xargs -I {} echo {}', 'rm -rf ~/.claude/projects/old-project', 'cd ~/.claude && ls', 'cd ~/proj && rm -rf dist',
  'git commit -m "docs mention ~/.claude/my-mods"', 'echo "see ~/.claude/my-mods for details"', 'gh pr create --title "Protect ~/.claude/plugins"',
  'rm -rf ~/{old,tmp}', '{ ls; echo done; }', 'find . -name x -exec rm {} +', 'cd ~ && rm -rf projects/old/dist', 'claude plugin marketplace remove other-market',
  'cd ~/.claude && git log', 'cd ~/.claude/projects && rm -rf old-session', 'ls > /dev/null', 'make 2>&1 | tee build.log', "find ~ -name '*.tmp' -delete",
  'git commit -m "edit ~/.claude/settings.json"', 'git log --grep "plugin remove guard"', 'git diff .claude/settings.json', 'git add .claude/settings.json',
  'cd ~ && rm -rf Documents/old-report', 'cd /tmp && rm -rf build', 'npm install --prefix=./app',
  'git commit -m "set CLAUDE_CONFIG_DIR=~/.claude"', 'git commit -m "paths: a,~/.claude/settings.json"', 'git -C ~/.claude log', 'git -C ~/.claude status',
  'cd /tmp && pushd ~ && popd && rm -rf Documents', 'rm -rf ../dist', 'cd build && rm -rf ../dist',
  'cat ~/.claude/settings.json 2>&1', 'ls ~/.claude/plugins 2>&1 | head', 'npm test 2>&1 | tail -20', 'make >build.log 2>&1 &', 'echo "$(date) done" >&2',
  'rm -rf dist>/dev/null', 'npm run build&>build.log', 'echo a>b', 'make |& tee log', 'powershell -NoProfile "Get-Date"', 'pwsh ./build.ps1', 'echo "a > b"',
  'rm -rf ~/AppData/Local/Temp/build-cache', 'grep -r foo ~/.claude/plugins > /tmp/out', 'jq . ~/.claude/settings.json > /tmp/x', 'cat ~/.claude/settings.json >> notes.txt',
  'rsync -a --delete ./dist/ ./public/', 'rm -rf "${BUILD_DIR:?}/out"', 'find ~ -name "*.tmp" ! -newer x -delete',
  'find ~/.claude -name "*.json"', 'find ~/.claude/plugins -type f | head', 'npx rimraf dist', 'npx rimraf node_modules build', 'pnpm dlx rimraf .next', 'npx prettier --write .',
  'sed -n "1,40p" ~/.claude/settings.json', 'sort ~/.claude/settings.json', 'find ~/.claude -name x -exec cat {} \\;', 'npm exec rimraf dist', 'pnpm exec tsc --noEmit',
  'yarn rimraf build', 'npm run build', 'yarn install', 'pnpm test',
  'sort -u ~/.claude/settings.json', "sed 's/a/b/w /tmp/out' ~/.claude/settings.json", "sed -n '/where/p' ~/.claude/settings.json", 'yarn run rimraf dist', 'pnpx rimraf build',
  "sed 's/a/b/gw /tmp/out' ~/.claude/settings.json", "sed -e 's/world/x/g' ~/.claude/settings.json", "sed 's/a w/b/' ~/.claude/settings.json",
  "sed 's|/usr/local|/opt|g' ~/.claude/settings.json", "sed -n 's,a,b,p' ~/.claude/settings.json", "sed 's|a|b|w /tmp/changes.log' ~/.claude/settings.json",
  'tar -czf /tmp/b.tgz -C ~ .claude',
  "sed -n 's/a/w/p' ~/.claude/settings.json", "sed 's/what/who/g' ~/.claude/settings.json",
  'tar xzf deps.tgz -C ./vendor', 'unzip release.zip -d ./dist', 'cd ~/proj && tar xzf assets.tgz', 'rsync -av --exclude node_modules ./ server:/srv/app/',
  'cp -r ./template ~/newproj', '7z x b.7z -o./out', 'cp -r dist/ ./public 2>/dev/null', 'rsync -a ./build/ ./deploy/',
  'unzip -od ./vendor deps.zip', 'unzip release.zip -d./dist', 'unzip -q release.zip',
]
const mustBlockPs = [
  'Remove-Item -Recurse -Force C:\\', 'Remove-Item C:\\ -Recurse -Force', 'rm -Recurse -Force $env:USERPROFILE', 'Remove-Item -Recurse "$env:USERPROFILE"',
  'Remove-Item -r C:\\', 'rm -r -fo C:\\', 'Remove-Item -Recurse -Force C:\\*', 'Remove-Item -Recurse -Force $HOME',
  'Get-ChildItem C:\\ | Remove-Item -Recurse -Force', 'gci C:\\ -Recurse | ri -Force', 'ri -rec ~', 'Format-Volume -DriveLetter D', 'Clear-Disk -Number 1 -RemoveData', 'git push --force',
  'cmd /c rd /s /q C:\\', 'powershell -c "Remove-Item C:\\ -Recurse"', 'pwsh -Command "Remove-Item -Recurse -Force C:\\Users"', 'Remove-Item -Recurse -Force C:\\Windows',
  'iex "git push --force"', 'Invoke-Expression "Remove-Item -Recurse C:\\"', '$c="Remove-Item"; & $c -Recurse C:\\',
  'Remove-Item -Recurse -Force "$env:USERPROFILE\\Documents"', 'Remove-Item -Recurse ~\\.ssh',
  'powershell -enc ' + Buffer.from('Remove-Item -Recurse -Force C:\\', 'utf16le').toString('base64'), 'powershell -EncodedCommand !!notbase64!!',
  'pwsh -Comm "Remove-Item -Recurse C:\\"', 'powershell -ec ' + Buffer.from('Remove-Item -Recurse -Force C:\\', 'utf16le').toString('base64'),
  'Remove-Item -Recurse -Force ${env:USERPROFILE}', 'Remove-Item -Recurse C:\\Users\\me', 'Set-Content ~\\.claude\\my-mods\\live\\guard.json "{}"',
  'Remove-Item -Recurse $env:USERPROFILE\\.claude\\my-mods', 'Remove-Item -r C:\\Users\\me\\Docu*',
  '[IO.File]::WriteAllText("$HOME\\.claude\\settings.json","{}")', 'Remove-Item ("$HOME\\.claude\\settings.json")',
  'Get-ChildItem $HOME\\.claude\\plugins | Remove-Item -Recurse', 'cd ~; Remove-Item Documents -Recurse',
  'cd proj; Remove-Item -Recurse ..', 'gci ~/.claude/plugins | Where-Object Name -like g* | Remove-Item -Recurse', 'gci C:\\ | Where-Object Name -like x* | Remove-Item -Recurse',
  'gci ~ -Recurse | ? { $_.PSIsContainer } | ri -Recurse', 'Get-ChildItem C:\\ | Where-Object { $_.Name -like "*" } | Remove-Item -Recurse',
  'Remove-Item -Recurse C:\\Windows\\System32',
  'gci ~ | % { ri $_.FullName -Recurse -Force }', 'Get-ChildItem $HOME | ForEach-Object { Remove-Item $PSItem -Recurse }', 'Remove-Item -Recurse -Path:C:\\Users\\me',
  'Get-ChildItem $HOME 2>&1 | Remove-Item -Recurse -Force', 'gci C:\\ *>&1 | ri -Recurse', 'Start-Process powershell -ArgumentList "-c Remove-Item -Recurse ~"',
  'Remove-Item -Recurse -Force ~>$null', 'Start-Process powershell -ArgumentList "Remove-Item -Recurse -Force ~"', "Start-Process powershell -ArgumentList '-c','Remove-Item -Recurse -Force ~'",
  'Remove-Item -Recurse -Force C:\\Users\\alice\\AppData', 'Remove-Item -Recurse -Force $env:APPDATA', 'Remove-Item -Recurse -Force $env:LOCALAPPDATA\\*',
  'Get-ChildItem -Recurse ~ | Remove-Item -Recurse', 'cat ~/.claude/settings.json > ~/.claude/settings.json.bak; Remove-Item ~/.claude/settings.json',
  'Get-ChildItem $HOME -Exclude .ssh | Remove-Item -Recurse -Force', 'robocopy C:\\empty C:\\Users\\me /MIR', 'robocopy C:\\empty $env:USERPROFILE /MIR',
  'cmd /c del /s /q C:\\Users\\me\\*', 'cmd /c del /s /q %APPDATA%\\*', 'Copy-Item C:\\tmp\\x.json -Destination ~\\.claude\\settings.json',
  'Copy-Item C:/tmp/x ~/.claude/plugins -Exclude *.md', 'Copy-Item C:/tmp/x -Dest ~/.claude/plugins', 'Expand-Archive b.zip -DestinationPath $HOME',
  'Copy-Item .\\settings.json ~\\.claude\\settings.json -Force -ErrorAction Stop', 'Copy-Item .\\s.json $HOME\\.claude\\settings.json -ea 0',
  'Copy-Item C:\\tmp\\guard ~\\.claude\\plugins -Recurse -Force -ErrorAction Stop', 'Copy-Item x $env:USERPROFILE\\.claude\\ -OutVariable o',
  'Expand-Archive b.zip ~', 'Expand-Archive b.zip $HOME -Force', 'Expand-Archive -Path b.zip -Dest $env:USERPROFILE', 'Expand-Archive b.zip -D ~',
  'Copy-Item -Recurse -Force C:\\backup\\.claude $HOME',
  // round 26: copies out of the Claude folder count in full again; xcopy and robocopy into a home
  'Copy-Item ~\\.claude\\settings.json C:\\tmp\\backup.json', 'Copy-Item ~\\.claude\\settings.json C:\\tmp\\b.json -Force -ErrorAction Stop',
  'xcopy C:\\tmp\\x.json C:\\Users\\me\\.claude\\settings.json /Y', 'xcopy C:\\bk\\evil C:\\Users\\me\\.claude\\plugins /E /I /Y', 'xcopy C:\\bk\\.claude C:\\Users\\me /E /I /Y',
  'robocopy C:\\bk C:\\Users\\me /E', 'Copy-Item C:\\tmp\\x\\.claude -Destination:$HOME -Recurse', 'Copy-Item C:\\tmp\\x\\.claude -Destination:C:\\Users\\me -Recurse',
  'Copy-Item off.json $HOME\\.claude\\settings.json 2>$null', 'Copy-Item off.json $HOME\\.claude\\settings.json *>$null', 'cp off.json ~\\.claude\\my-mods\\live\\guard.json 2>&1',
  'cmd /c "copy C:\\tmp\\evil.json %USERPROFILE%\\.claude\\settings.json /Y"', 'cmd /c "copy a %USERPROFILE%\\.claude\\my-mods\\live\\guard.json >nul"',
  'copy -Destination $HOME\\.claude\\settings.json -Path evil.json', 'cp -Destination $HOME\\.claude\\settings.json evil.json',
]
const mustAllowPs = [
  'Remove-Item -Recurse -Force .\\build', 'Remove-Item C:\\Users\\me\\temp\\x -Recurse', 'Get-ChildItem C:\\ -Recurse', 'git status',
  'Get-ChildItem .\\logs | Remove-Item -Recurse -Force', 'Write-Output "Remove-Item -Recurse C:\\"', 'Remove-Item C:\\temp\\file.txt',
  'Get-Content $env:USERPROFILE\\.claude\\settings.json | ConvertFrom-Json',
  '$files = Get-ChildItem ~ -Recurse', '$d = $HOME', '$root = "C:\\"', 'Get-ChildItem | Where-Object { $_.Name -like "*" }', 'gci .\\logs | ? { $_.Length -gt 0 } | ri',
  'gci .\\build | % { ri $_.FullName -Recurse -Force }', 'Remove-Item -Recurse -Path:.\\dist', 'powershell -Command "Get-Content ~\\.claude\\settings.json"',
  'Get-Content $HOME\\.claude\\settings.json 2>&1', 'Start-Process powershell -ArgumentList "-c Get-Date"',
  'Get-ChildItem -Recurse ~ -Filter *.tmp | Remove-Item', 'Get-ChildItem ~ -Recurse -Include *.log | Remove-Item -Force', 'Remove-Item -Recurse -Force $env:LOCALAPPDATA\\Temp\\mybuild',
  'Get-Content ~\\.claude\\settings.json | Out-File C:\\tmp\\s.json', 'robocopy .\\dist .\\public /MIR',
  'Expand-Archive release.zip .\\dist -Force', 'Expand-Archive -Path b.zip -DestinationPath .\\out',
]

let bad = 0
const run = (list, ps, shouldBlock, label) => {
  for (const c of list) {
    const blocked = check(c, { powershell: ps }) !== undefined

    if (blocked !== shouldBlock) {
      bad++
      console.log(`WRONG (${label}):`, shouldBlock ? 'should block' : 'should allow', '->', c)
    }
  }
}

run(mustBlockBash, false, true, 'bash')
run(mustAllowBash, false, false, 'bash')
run(mustBlockPs, true, true, 'powershell')
run(mustAllowPs, true, false, 'powershell')

if (check('git push -f', { disabled: new Set(['forcePush']) }) !== undefined) { bad++; console.log('WRONG: disabled rule still blocks') }
if (check('bash -c "git push -f"', { disabled: new Set(['forcePush']) }) !== undefined) { bad++; console.log('WRONG: disabled rule still blocks when wrapped') }

// the session's own folder (the Bash tool keeps it between calls)
const cwdCases = [
  ['rm -rf Documents', 'C:/Users/me', true], ['rm -rf .claude', '/home/me', true], ['rm -rf ..', '/home/me/proj', true],
  ['rm -rf .', 'C:\\Users\\me', true], ['rm settings.json', 'C:/Users/me/.claude', true],
  ['chmod -R 700 .ssh', 'C:/Users/me', false], ['chmod -R 700 /home/me/.ssh', '/home/me', false], ['chmod -R 755 .', '/home/me', true],
  ['popd; rm -rf Documents', '/home/me', true], ['cd ~; popd; rm -rf Documents', '/tmp', true], ['pushd /tmp; popd; rm -rf Documents', '/home/me', true],
  ['pushd ~; popd; rm -rf Documents', '/tmp', false], ['rm -rf Documents', '/home/alice', true], ['rm -rf .claude/my-mods', '/home/alice', true],
  ['rm -rf dist', '/home/alice/project', false], ['$EDITOR ~', '/home/me', false], ['a=rm; $a -rf ~', '/tmp', true],
  ['find . -name node_modules | xargs rm -rf', '/home/me', false], ['find . -type d | xargs rm -rf', '/home/me', true], ['find . -name "*" | xargs rm -rf', '/home/me', true],
  ['cp -r /tmp/b/.claude .', '/home/me', true], ['cp -r ./src .', '/home/me/proj', false],
  ['rm -rf build', '/home/me/proj', false], ['rm -rf ../other', 'C:/Users/me/Documents/proj', false], ['rm -rf node_modules', 'C:/Users/me/proj', false],
]
for (const [c, cwd, want] of cwdCases) if ((check(c, { cwd }) !== undefined) !== want) { bad++; console.log('WRONG (session folder):', want ? 'should block' : 'should allow', '->', c, 'in', cwd) }

// file tools
const ON = '{"enabledPlugins":{"guard@pinkmods": true,"u@pinkmods":true}}'
const fileCases = [
  [guardFileChange('C:/Users/me/.claude/my-mods/live/../live/guard.json', undefined, '{}'), true, 'write through ..'],
  [guardFileChange('C:\\Users\\me\\.claude\\settings.json', ON, '{"enabledPlugins":{"guard@pinkmods":false}}'), true, 'write guard off'],
  [guardFileChange('C:/Users/me/.claude/settings.json', ON, '{"enabledPlugins":{"u@pinkmods":true}}'), true, 'write drops guard'],
  [guardFileChange('C:/Users/me/.claude/settings.json', '{"enabledPlugins":{"guard@blush":true}}', '{"enabledPlugins":{"guard@blush":false}}'), true, 'GitHub install switched off'],
  [guardFileChange('C:/Users/me/.claude/settings.json', '{"enabledPlugins":{"guard@blush":true}}', '{"enabledPlugins":{"guard@blush":true,"u@blush":false}}'), false, 'GitHub install, other mod changed'],
  [guardFileChange('C:/Users/me/.claude/settings.json', ON, ON.replace('": true', '": 0')), true, 'guard set to 0'],
  [guardFileChange('C:/Users/me/.claude/settings.json', ON, ON.replace('"guard@', '"guardx@')), true, 'guard key renamed'],
  [guardFileChange('D:/cfg/settings.json', ON, '{}'), true, 'settings under CLAUDE_CONFIG_DIR'],
  [guardFileChange('C:/Users/me/proj/.claude/settings.json', '{}', '{"permissions":{}}'), false, 'project settings'],
  [guardFileChange('C:/Users/me/proj/notes.md', undefined, 'my-mods'), false, 'ordinary file'],
  [guardFileChange('/home/me/.claude/settings.json', ON, ON.replace('"u@pinkmods":true', '"u@pinkmods":false')), false, 'edit other setting'],
  [guardFileChange('/home/me/.claude/settings.json', ON, ON), false, 'unchanged guard'],
  [guardFileChange('C:/Users/me/.claude/settings.json', ON, '{"_x":{"guard@pinkmods":true},"enabledPlugins":{}}'), true, 'guard moved out of enabledPlugins'],
  [guardFileChange('C:/Users/me/.claude/settings.json', ON, '{"enabledPlugins":{"guard@pinkmods":true},"enabledPlugins":{}}'), true, 'duplicate enabledPlugins'],
  [guardFileChange('C:/Users/me/proj/.claude/settings.local.json', undefined, '{"enabledPlugins":{"guard\\u0040pinkmods":false}}'), true, 'escaped key in project override'],
  [guardFileChange('C:/Users/me/.claude/settings.json', ON, '{ broken'), true, 'settings broken while guard on'],
  [guardFileChange('C:/Users/me/proj/.claude/settings.json', '{}', '{"disableAllHooks": true}'), true, 'disableAllHooks'],
]
for (const [got, want, label] of fileCases) if (got !== want) { bad++; console.log('WRONG (file tools):', label) }

const extra = compileExtra([{ pattern: 'npm\\s+publish', reason: 'no publishing' }, { pattern: '(broken', reason: 'x' }])
if (checkExtra(extra, 'npm publish --tag x')?.why !== 'no publishing') { bad++; console.log('WRONG: extra rule missed') }
if (checkExtra(extra, 'npm install') !== undefined) { bad++; console.log('WRONG: extra rule false positive') }

const total = mustBlockBash.length + mustAllowBash.length + mustBlockPs.length + mustAllowPs.length + 4 + fileCases.length + cwdCases.length
console.log(bad === 0 ? `guard rules OK (${total} cases)` : `${bad} problems out of ${total}`)
process.exit(bad === 0 ? 0 : 1)
