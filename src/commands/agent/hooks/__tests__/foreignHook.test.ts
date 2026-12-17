import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { huskySnippet, manualSnippet, safeToRename } from '../foreignHook';

const GIT_LFS = `#!/bin/sh
command -v git-lfs >/dev/null 2>&1 || { printf >&2 "\\n%s\\n\\n" "This repository is configured for Git LFS but 'git-lfs' was not found on your path. If you no longer wish to use Git LFS, remove this hook by deleting the 'pre-push' file in the hooks directory (set by 'core.hooksPath'; usually '.git/hooks')."; exit 2; }
git lfs pre-push "$@"
`;

describe('safeToRename：只有确认安全的 shell hook 才改名', () => {
  it.each([
    ['git-lfs', GIT_LFS],
    ['只取所在目录', '#!/bin/sh\ncd "$(dirname "$0")/../.." && "${0%/*}/../../tools/check" "$@"\n'],
    ['dirname -- 与反引号', '#!/bin/bash\nd=`dirname -- $0`\ne="$(dirname "${BASH_SOURCE[0]}")"\nf=$(dirname "${BASH_SOURCE[0]:-$0}")\n"$d/../../x"\n'],
    ['引入环境文件', '#!/usr/bin/env -S bash -e\n[ -s "$NVM_DIR/nvm.sh" ] && \\. "$NVM_DIR/nvm.sh"\n. ~/.profile\nsource "$HOME/.cargo/env"; . "${HOME}/.nvm/nvm.sh"\n. /etc/profile\nnpm test\n'],
    ['参数里的 .', '#!/bin/zsh\nnpx eslint . --max-warnings 0 && find . -name x | xargs cat\nprettier --check . || exit 1\nls .\n'],
    ...['sh', 'bash', 'dash', 'zsh', 'ksh'].map((sh) => [sh, `#!/bin/${sh}\nnpm test\n`]),
  ])('安全：%s', (_n, body) => expect(safeToRename(Buffer.from(body))).toBe(true));

  it.each([
    ['husky 4', '#!/bin/sh\n# husky\n. "$(dirname "$0")/husky.sh"\n'],
    ['basename', '#!/bin/sh\nexec run-hooks "$(basename "$0")" "$@"\n'],
    ['${0##*/}', '#!/bin/sh\nexec run-hooks "${0##*/}" "$@"\n'],
    ['$0.d 目录', '#!/bin/sh\nfor f in "$0.d"/*; do "$f" "$@" || exit 1; done\n'],
    ['dirname "$0/x" 就是自己', '#!/bin/sh\nrun "$(dirname "$0/x")"\n'],
    ['dirname 之外还用 $0', '#!/bin/sh\nd=$(dirname "$0")\n. /etc/profile\ncat "$0" | tail -3\n'],
    ['BASH_SOURCE', '#!/bin/bash\nsource_of=${BASH_SOURCE[0]}.conf\n'],
    ['zsh', '#!/bin/zsh\nn=$ZSH_ARGZERO\n'],
    ['写死自己的路径', '#!/bin/sh\ncmp -s .git/hooks/pre-push tools/hook || cp tools/hook .git/hooks/pre-push\n'],
    ['自己去调 pre-push.legacy', '#!/bin/sh\nd=$(dirname "$0"); "$d/pre-push.legacy" "$@"\n'],
    ['引入旁边的文件', '#!/bin/sh\n. "$(dirname "$0")/common.sh"\n'],
    ['引入相对路径的文件', '#!/bin/sh\nset -e; source ./scripts/hooks.sh\n'],
    ['引入变量指的文件', '#!/bin/sh\nif [ -f "$f" ]; then . "$f"; fi\n'],
    ['引入 $HOME 下的库', '#!/bin/sh\n. "$HOME/.githooks/lib.sh"\n'],
    ['引入 ~ 下的库', '#!/bin/bash\nsource ~/.githooks/lib.sh\n'],
    ['引入绝对路径的库', '#!/bin/sh\n. /opt/hooks/lib.sh\n'],
    ['环境文件名字出现在别处', '#!/bin/sh\n. "$HOME/.profile.d/lib.sh"\n'],
    ['引入命令的输出', '#!/bin/bash\nsource <(gen-hook)\n'],
    ['source -- 文件', '#!/bin/bash\nsource -- lib.sh\n'],
    ['eval 里引入', '#!/bin/sh\neval ". ./lib.sh"\n'],
    ['lefthook', '#!/bin/sh\nlefthook run "pre-push" "$@"\n'],
    ['没有 shebang', 'npm test\n'],
    ['overcommit', '#!/usr/bin/env ruby\nhook_type = File.basename($0)\n'],
    ['node require.main.filename', '#!/usr/bin/env node\nrequire(require.main.filename + ".conf")\n'],
    ['perl FindBin', '#!/usr/bin/perl\nuse FindBin;\ndo "$FindBin::Bin/$FindBin::Script.conf";\n'],
    ['python inspect.getfile', '#!/usr/bin/env python3\nimport inspect\nopen(inspect.getfile(inspect.currentframe()) + ".cfg")\n'],
    ['fish 不是 sh', '#!/usr/bin/env fish\nnpm test\n'],
    ['二进制', '\x7fELF\0\0\0'],
    ['带二进制内容的 sh', '#!/bin/sh\nexit 0\n\0\0'],
  ])('不改名：%s', (_n, body) => expect(safeToRename(Buffer.from(body))).toBe(false));
});

describe('手动片段真的能跑', () => {
  let dir: string;
  const LINE = 'refs/heads/a 1 refs/heads/a 0\n';
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'snippet-')));
    stub(`{ printf '%s|' "$@"; cat; } > '${dir}/saw'; echo 'good7ob：#41' >&2`);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stub = (body: string, shebang = '#!/bin/sh') => fs.writeFileSync(path.join(dir, 'good7ob'), `${shebang}\n${body}\n`, { mode: 0o755 });
  const saw = () => (fs.existsSync(path.join(dir, 'saw')) ? fs.readFileSync(path.join(dir, 'saw'), 'utf-8') : undefined);
  const sh = (args: string[], env: NodeJS.ProcessEnv = {}) =>
    spawnSync('/bin/sh', args, { input: LINE, encoding: 'utf-8', env: { PATH: `${dir}:/usr/bin:/bin`, ...env } });
  const run = (hook: string, env?: NodeJS.ProcessEnv) => sh(['-c', hook, 'pre-push', 'origin', 'url'], env);

  it.each([
    ['普通命令', 'true', 0],
    ['普通命令失败', 'false', 1],
    ['exit X → (exit X)，X 为 0', 'rc=0; [ $rc -ne 0 ] && echo failed\n(exit $rc)', 0],
    ['exit X → (exit X)，X 非 0', 'rc=6\n(exit $rc)', 6],
    ['set -e（husky 9）', 'set -e\ntrue', 0],
  ])('sh 片段：%s', (_n, before, code) => {
    const r = run(`${before}\n${manualSnippet('good7ob')}`);
    expect([r.status, r.stdout, r.stderr]).toEqual([code, '', code ? '' : 'good7ob：#41\n']);
    expect(saw()).toBe(code ? undefined : `agent|hook|git-pre-push|origin|url|${LINE}`);
  });
  it('husky 4 的命令：单独用，或接在原命令后面', () => {
    const cmd = JSON.parse(huskySnippet('good7ob')).hooks['pre-push'];
    expect(JSON.parse(huskySnippet('good7ob', true)).husky.hooks['pre-push']).toBe(cmd);
    const env = { HUSKY_GIT_STDIN: LINE.trim(), HUSKY_GIT_PARAMS: 'origin url' };
    for (const [line, code] of [[cmd, 0], [`true && ${cmd}`, 0], [`(exit 4) && ${cmd}`, 4]] as const) {
      fs.rmSync(path.join(dir, 'saw'), { force: true });
      const r = run(line, env);
      expect([r.status, r.stderr]).toEqual([code, code ? '' : 'good7ob：#41\n']);
      expect(saw()).toBe(code ? undefined : `agent|hook|git-pre-push|origin|url|${LINE}`);
    }
  });
  it.each([['没有这个命令', undefined], ['命令启动不了', '#!/usr/bin/env no-such-node'], ['命令失败', '#!/bin/sh\necho oops >&2; exit 1;']])('%s：不打印、不拦', (_n, shebang) => {
    fs.rmSync(path.join(dir, 'good7ob'));
    if (shebang) stub('', shebang);
    for (const hook of [manualSnippet('good7ob'), JSON.parse(huskySnippet('good7ob')).hooks['pre-push']]) {
      const r = run(hook);
      expect([r.status, r.stdout, r.stderr]).toEqual([0, '', '']);
    }
  });
});
