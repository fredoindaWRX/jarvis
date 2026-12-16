// The local tool dispatcher must approve preview(input) once per call, even
// when the user has already approved other actions during the current turn.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');

const win = process.platform === 'win32';
const versions = ['git', 'node', 'python', 'python3', 'gcc', 'clang', 'cmake', 'rustc', 'go'];
const builtins = ['dir', 'ls', 'pwd'];
const unsafeText = /[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/;
const sensitive = /(?:^|[\\/\s"'._-])(?:ssh|aws|azure|gnupg|kube|docker|env|npmrc|pypirc|netrc|git-credentials|credentials?|secrets?|passwords?|tokens?|id_rsa|id_ed25519|keychains?|wallets?|cookies?|private[-_ ]?keys?|api[-_ ]?keys?)(?:[._/\\\s"'-]|$)|\.(?:pem|key|pfx|p12)\b/i;
const privateValue = /(?:password|token|api[_-]?key|secret|authorization)\s*[:=]|(?:gh[pousr]_|github_pat_|sk-|AKIA|AIza)[\w-]{10,}|eyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]{6,}|:\/\/[^/\s]+@/i;
const limit = 16 * 1024;
const execute = promisify(execFile);

// Never resolve a program from a workspace, virtual environment, local shim or
// a shell's command search. Only direct executable files in install locations.
function executable(program) {
  const base = process.env.ProgramFiles || 'C:\\Program Files';
  const dirs = win
    ? ['Git/cmd', 'nodejs', 'LLVM/bin', 'CMake/bin', 'Go/bin'].map(dir => path.join(base, dir))
    : ['/usr/bin', '/bin', '/usr/local/bin', '/opt/homebrew/bin', '/usr/local/go/bin'];
  if (win && program.startsWith('python')) {
    const python = path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Python');
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
      if (path.isAbsolute(dir) && [python, base].some(root => /^Python3\d{1,2}$/i.test(path.relative(root, dir)))) dirs.push(path.resolve(dir));
    }
  }
  for (const dir of dirs) {
    const candidate = path.join(dir, program + (win ? '.exe' : ''));
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  throw new Error('No supported installation of ' + program + ' was found.');
}

function gitArgs(args) {
  const [action, option] = args;
  if (action === 'status' && (!option || option === '--short')) {
    return ['status', '--short', '--ignore-submodules=all'];
  }
  if (action === 'diff' && (!option || ['--cached', '--staged', '--stat', '--name-only'].includes(option))) {
    const staged = ['--cached', '--staged'].includes(option);
    return ['diff', ...(staged ? ['--cached'] : []), option === '--name-only' ? option : '--stat',
      '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '--'];
  }
  if (action === 'log' && (!option || option === '--oneline')) {
    return ['log', '-10', '--no-show-signature', '--format=%h %as', '--'];
  }
  throw new Error('Only git status, diff summaries and recent log entries are supported.');
}

function plan(input) {
  const {program, args = [], cwd = os.homedir()} = input;
  if (Object.keys(input).some(k => !['program', 'args', 'cwd'].includes(k)) ||
      !Array.isArray(args) || args.length > 2 || !args.every(a => typeof a === 'string' && a.length > 0 && a.length <= 32)) {
    throw new Error('Provide a program and separate, supported arguments.');
  }
  if (typeof cwd !== 'string' || cwd.length > 1024 || !path.isAbsolute(cwd) ||
      (win && (!/^[A-Za-z]:[\\/]/.test(cwd) || cwd.slice(2).includes(':'))) ||
      unsafeText.test(cwd) || sensitive.test(cwd) || privateValue.test(cwd) || /(?:^|[\\/])\.[^\\/]/.test(cwd) ||
      (win ? /[\\/](?:Windows|ProgramData|Program Files(?: \(x86\))?|AppData[\\/](?!Local[\\/]Temp(?:[\\/]|$)))/i :
        /^\/(?:etc|proc|dev|sys|boot|System|private\/etc)(?:\/|$)/i).test(cwd)) {
    throw new Error('Choose an absolute local folder outside protected directories.');
  }
  if (builtins.includes(program) && args.length === 0) {
    return {builtin: program, args: [], cwd: path.resolve(cwd)};
  }
  if (!versions.includes(program)) throw new Error('This program is not supported.');
  const version = program === 'go' ? 'version' : '--version';
  let argv;
  if (args.length === 1 && args[0] === version) argv = [version];
  else if (program === 'git') argv = gitArgs(args);
  else throw new Error('Only version checks are supported for this program.');
  return {file: executable(program), args: argv, cwd: path.resolve(cwd)};
}

function preview(input) {
  const {file, builtin, args, cwd} = plan(input);
  return [file ? 'Executable: ' + file : 'Built-in: ' + builtin + ' (no process)',
    'Arguments: ' + JSON.stringify(args), 'Folder: ' + cwd].join('\n');
}

async function checkGitRoot(cwd) {
  // A repo can configure clean filters which even "git status" would launch.
  // Restrict commands to ordinary repositories with no external config.
  const dot = path.join(cwd, '.git');
  if (!(await fs.promises.lstat(dot)).isDirectory() ||
      ['commondir', 'config.worktree', 'objects/info/alternates'].some(f => fs.existsSync(path.join(dot, f)))) {
    throw new Error('Use the root of a standard Git checkout.');
  }
  const file = path.join(dot, 'config');
  const stat = await fs.promises.lstat(file);
  if (!stat.isFile() || stat.size > 65536) throw new Error('Unsupported Git configuration.');
  const config = await fs.promises.readFile(file, 'utf8');
  if (/\[\s*(?:include|filter)|\\\r?\n/i.test(config)) {
    throw new Error('Local Git checks are disabled for repositories with config includes or filters.');
  }
}

function environment(file, cwd, git) {
  const env = {PATH: path.dirname(file), LANG: 'C', LC_ALL: 'C',
    GOTOOLCHAIN: 'local', GOENV: 'off', GOWORK: 'off', GOPROXY: 'off', GOTELEMETRY: 'off'};
  if (win) env.SystemRoot = process.env.SystemRoot;
  if (git) Object.assign(env, {
    GIT_DIR: path.join(cwd, '.git'), GIT_WORK_TREE: cwd,
    GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: win ? 'NUL' : '/dev/null', GIT_ALLOW_PROTOCOL: 'none',
    GIT_NO_LAZY_FETCH: '1', GIT_PAGER: '', GIT_ATTR_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: '3',
    GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'false',
    GIT_CONFIG_KEY_1: 'core.hooksPath', GIT_CONFIG_VALUE_1: win ? 'NUL' : '/dev/null',
    GIT_CONFIG_KEY_2: 'status.submoduleSummary', GIT_CONFIG_VALUE_2: 'false',
  });
  return env;
}

async function listing(cwd, signal) {
  const lines = [];
  let size = 0;
  for await (const entry of await fs.promises.opendir(cwd)) {
    signal.throwIfAborted();
    if (entry.name.startsWith('.') || sensitive.test(entry.name) || privateValue.test(entry.name) || unsafeText.test(entry.name)) continue;
    const name = entry.name + (entry.isDirectory() ? '/' : '');
    if (lines.length === 200 || (size += Buffer.byteLength(name) + 1) > limit) {
      lines.push('[listing truncated]');
      break;
    }
    lines.push(name);
  }
  return lines.join('\n') || '(no visible entries)';
}

function clean(text) {
  return String(text || '').slice(0, limit).split(/\r?\n/).map(line =>
    sensitive.test(line) || unsafeText.test(line.replaceAll('\t', '')) || privateValue.test(line)
      ? '[sensitive or control text omitted]' : line).join('\n').slice(0, limit);
}

function build({signal}, {run = execute, timeoutMs = 12000} = {}) {
  const result = (text, isError = false) => ({content: [{type: 'text', text}], isError});
  return z => [{
    name: 'run_command', kind: 'command', preview,
    description: 'Request one approved local check. Use pwd, ls or dir without args, git status, git diff (summary only, optionally --cached or --name-only), git log (last ten IDs and dates), go version, or git/node/python/python3/gcc/clang/cmake/rustc --version. Set cwd to an absolute local folder, the repository root for Git. No shell, scripts or writes.',
    shape: {
      program: z.enum([...builtins, ...versions]),
      args: z.array(z.string().min(1).max(32)).max(2).optional(),
      cwd: z.string().max(1024).optional(),
    },
    async handler(input) {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
      try {
        deadline.throwIfAborted();
        const {file, builtin, args, cwd} = plan(input);
        const real = await fs.promises.realpath(cwd);
        if (path.relative(cwd, real) || sensitive.test(real) || !(await fs.promises.stat(real)).isDirectory()) {
          throw new Error('Use the actual local directory, not a link.');
        }
        deadline.throwIfAborted();
        if (builtin === 'pwd') return result(real);
        if (builtin) return result(await listing(real, deadline));
        const git = input.program === 'git' && args[0] !== '--version';
        if (git) await checkGitRoot(real);
        deadline.throwIfAborted();
        const {stdout, stderr} = await run(file, args, {
          cwd: real, shell: false, windowsHide: true, env: environment(file, real, git),
          encoding: 'utf8', maxBuffer: limit, signal: deadline, killSignal: 'SIGKILL',
        });
        deadline.throwIfAborted();
        return result((clean(stdout) || '(no output)') + (stderr ? '\nStderr: ' + clean(stderr) : ''));
      } catch (err) {
        if (signal.aborted) return result('Command cancelled.', true);
        if (deadline.aborted) return result('Command timed out.', true);
        if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return result('Command output exceeded the size limit.', true);
        if (typeof err.code === 'number') return result('Exit ' + err.code + '\n' + clean(err.stderr), true);
        if (err.code) return result('Cannot run that check in this directory (' + err.code + ').', true);
        return result(clean(err.message), true);
      }
    },
  }];
}

module.exports = {build, preview};
