// Local file tools run only after the caller has approved this call's full arguments.
// Paths and content from the model are still untrusted, including search results.
const fs = require('node:fs/promises');
const {constants} = require('node:fs');
const {isUtf8} = require('node:buffer');
const {randomUUID} = require('node:crypto');
const os = require('node:os');
const path = require('node:path');

const WINDOWS = process.platform === 'win32';
const HOME = os.homedir();
const MAX_FILE = 256 * 1024;
const MAX_OUTPUT = 6000;
const textFile = /\.(?:txt|md|markdown|mdx|jsonc?|ya?ml|toml|xml|csv|tsv|log|html?|css|scss|[cm]?[jt]sx?|py|rs|go|c|cpp|h|hpp|java|cs|sql|rb|php|vue|svelte|rtf)$/i;
const privateName = /(?:^|[._ -])(?:env|auth|secrets?|tokens?|credentials?|passwords?|passwd|shadow|cookies?|private[-_ ]?keys?|api[-_ ]?keys?|keychains?|wallets?|id_rsa|id_ed25519)(?:[._ -]|$)/i;
const privateFolder = /^(?:AppData|Library|System Volume Information|Start Menu|Startup|autostart|node_modules|Windows|Program Files(?: \(x86\))?|ProgramData|Recovery|\$Recycle\.Bin|Local Storage|User Data|Login Data|Keychains)$/i;
const secretText = /-----BEGIN [^\r\n-]*PRIVATE KEY-----|\b(?:sk-[\w-]{15,}|gh[pousr]_[\w-]{16,}|github_pat_[\w-]{15,}|AIza[\w-]{30,}|AKIA[A-Z0-9]{16}|eyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]{6,})|(?:password|passwd|passphrase|api[_-]?key|token|secret|authorization|cookie|access_key_id|private_key)["']?\s*[:=]\s*\S|(?:bearer\s+[\w.-]{8,}|:\/\/[^/\s:@]+:[^/\s@]+@)/i;
const unsafeChars = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/;
class FileError extends Error {}
function check(value, message) { if (!value) throw new FileError(message); }
const blocked = 'Choose an ordinary absolute text path inside your home or a folder named in your message.';
const skippable = err => err instanceof FileError || ['ENOENT','ENOTDIR','EACCES','EPERM'].includes(err.code);
function validateText(text) {
  check(Buffer.byteLength(text) <= MAX_FILE && !unsafeChars.test(text), 'Only small UTF-8 text files are supported.');
  check(!secretText.test(text), 'This looks like sensitive content. Choose another file or remove secrets.');
}
function inside(root, file) {
  const rel = path.relative(root, file);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}
function cleanName(name) {
  return name && !name.startsWith('.') && !privateName.test(name) && !privateFolder.test(name) &&
    !unsafeChars.test(name) && !/[\r\n\t\\/:*?"<>|]|[ .]$|~\d(?:\.|$)/.test(name) &&
    !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name);
}

function scope({memoryFile, learned, text = ''}) {
  const normalize = s => WINDOWS ? s.replace(/\//g, '\\').toLowerCase() : s;
  const message = normalize(text);
  const memory = memoryFile && path.resolve(memoryFile);
  const skills = learned?.dir && path.resolve(learned.dir);
  const equals = (a, b) => b && normalize(a) === normalize(b);
  // An unquoted path ending at whitespace can be the start of a longer name.
  // Require quotes around out-of-home paths with spaces, or a whole line.
  function named(file) {
    for (let p = file; p !== path.dirname(p); p = path.dirname(p)) {
      const target = normalize(p);
      if (message.includes('"' + target + '"') || message.includes("'" + target + "'") ||
          message.split(/\r?\n/).some(line => line.trim() === target)) return true;
    }
    return false;
  }
  return raw => {
    check(typeof raw === 'string' && path.isAbsolute(raw) && !/^[\\/]{2}/.test(raw) &&
      (!WINDOWS || /^[a-z]:[\\/]/i.test(raw)), blocked);
    const root = path.parse(raw).root;
    const parts = raw.slice(root.length).split(path.sep === '\\' ? /[\\/]/ : /\//).filter(Boolean);
    check(parts.length && !parts.some(p => p === '.' || p === '..' || /[:\r\n\t]/.test(p) || unsafeChars.test(p)), blocked);
    const file = path.resolve(raw);
    if (equals(file, memory) || equals(file, skills)) return file;
    if (equals(path.dirname(file), skills)) {
      check(cleanName(path.basename(file)) && /\.md$/i.test(file), 'Learned tasks must be Markdown files.');
      return file;
    }
    if (memory) check(!inside(path.dirname(memory), file), 'Only memory.md and learned tasks are available in the Raiku profile.');
    check(parts.every(cleanName) && (inside(HOME, file) || named(file)), blocked);
    if (!WINDOWS) check(!/^\/(?:etc|proc|dev|sys|root|bin|sbin|usr|boot|System|private\/etc)(?:\/|$)/i.test(file), blocked);
    return file;
  };
}

// Check every path component, including Windows directory junctions. Verify
// the opened file identity again before using its contents.
async function inspect(file) {
  const root = path.parse(file).root;
  let current = root, stat;
  for (const part of file.slice(root.length).split(path.sep)) {
    current = path.join(current, part);
    stat = await fs.lstat(current);
    check(!stat.isSymbolicLink(), 'Links are not supported.');
  }
  check(stat && (stat.isDirectory() || (stat.isFile() && stat.nlink === 1)), 'Choose a regular file or folder without links.');
  return stat;
}
function unchanged(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}
async function load(file, signal) {
  signal?.throwIfAborted();
  check(textFile.test(file), 'Choose a supported text file.');
  const stat = await inspect(file);
  check(stat.isFile() && stat.size <= MAX_FILE, 'Choose a text file no larger than 256 KiB.');
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    check(unchanged(stat, await handle.stat()), 'File changed. Read it again.');
    const buffer = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < buffer.length) {
      signal?.throwIfAborted();
      const {bytesRead} = await handle.read(buffer, length, buffer.length - length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    check(length === stat.size && unchanged(stat, await handle.stat()), 'File changed. Read it again.');
    check(isUtf8(buffer), 'Only UTF-8 text is supported.');
    const content = buffer.toString('utf8', 0, length);
    validateText(content);
    return {content, stat};
  } finally { await handle.close(); }
}

// Only relative * and ? segments and a single recursive ** are allowed.
// Matching uses bounded string operations, never user-provided regular expressions.
function matcher(pattern) {
  const parts = pattern.replace(/\\/g, '/').split('/');
  const deep = parts.indexOf('**');
  check(parts.length <= 10 && deep === parts.lastIndexOf('**') &&
    parts.every(p => p && !p.startsWith('.') && !/[:[\]{}()!|<>\r\n]/.test(p) &&
      (p === '**' || !p.includes('**'))), 'Use a relative glob such as **/*.md.');
  function match(name, mask) {
    if (WINDOWS) { name = name.toLowerCase(); mask = mask.toLowerCase(); }
    let i = 0, j = 0, star = -1, retry = 0;
    while (i < name.length) {
      if (mask[j] === '*') { star = j++; retry = i; }
      else if (mask[j] === '?' || name[i] === mask[j]) { i++; j++; }
      else if (star >= 0) { j = star + 1; i = ++retry; }
      else return false;
    }
    return j === mask.length || mask.slice(j) === '*';
  }
  return relative => {
    const names = relative.split(path.sep);
    const shift = names.length - parts.length;
    if (deep === -1 ? shift !== 0 : shift < -1) return false;
    return parts.every((p, i) => i === deep || match(names[i + (deep >= 0 && i > deep ? shift : 0)], p));
  };
}

async function search(args, resolve, signal, grep) {
  const start = resolve(args.path);
  const folder = (await inspect(start)).isDirectory();
  check(folder || grep, 'Glob requires a directory.');
  const matches = matcher(grep ? (args.glob ?? '**/*') : args.pattern);
  const needle = args.ignore_case ? args.pattern.toLowerCase() : args.pattern;
  const pending = folder ? [[start, 0]] : [];
  let output = '', count = 0, scanned = 0, bytes = 0, limited = false;
  function add(line) {
    if (output.length + line.length > MAX_OUTPUT || ++count > 50) { limited = true; return; }
    output += line + '\n';
  }
  async function visit(file) {
    if (!matches(folder ? path.relative(start, file) : path.basename(file))) return;
    resolve(file);
    if (!grep) {
      if (textFile.test(file) && (await inspect(file)).isFile()) add(file);
      return;
    }
    const {content, stat} = await load(file, signal);
    bytes += stat.size;
    if (bytes > 4 * 1024 * 1024) { limited = true; return; }
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length && !limited; i++) {
      const line = lines[i];
      const pos = (args.ignore_case ? line.toLowerCase() : line).indexOf(needle);
      if (pos >= 0) add(file + ':' + (i + 1) + ': ' + line.slice(Math.max(0, pos - 80), pos + 240));
    }
  }
  if (!folder) await visit(start);
  while (pending.length && !limited) {
    const [dir, depth] = pending.shift();
    signal?.throwIfAborted();
    let entries;
    try {
      await inspect(dir);
      entries = await fs.opendir(dir);
    } catch (err) {
      if (depth && skippable(err)) continue;
      throw err;
    }
    for await (const entry of entries) {
      signal?.throwIfAborted();
      if (limited || ++scanned > 500) { limited = true; break; }
      if (!cleanName(entry.name) || entry.isSymbolicLink()) continue;
      const file = path.join(dir, entry.name);
      try {
        if (entry.isDirectory() && depth < 6) pending.push([resolve(file), depth + 1]);
        else if (entry.isFile() && textFile.test(file)) await visit(file);
      } catch (err) {
        signal?.throwIfAborted();
        if (!skippable(err)) throw err;
      }
    }
  }
  return (output || 'No matching text files or lines.\n') + (limited ? '[Search limit reached. Narrow the folder or pattern.]' : '');
}

function build({memoryFile, learned, text, signal}) {
  const resolve = scope({memoryFile, learned, text});
  return z => {
    const file_path = z.string().min(1).max(1024).describe('Absolute local text file path.');
    const pattern = z.string().min(1).max(140);
    const string = z.string().max(64000);
    function tool(name, description, shape, action) {
      const schema = z.object(shape).strict();
      return {name, kind: 'file', description, shape, async handler(input) {
        try {
          signal?.throwIfAborted();
          const parsed = schema.safeParse(input);
          check(parsed.success, 'Invalid arguments for ' + name + '.');
          const result = await action(parsed.data);
          signal?.throwIfAborted();
          return {content: [{type: 'text', text: result}]};
        } catch (err) {
          const message = signal?.aborted ? 'Cancelled.' : err instanceof FileError ? err.message :
            err.code === 'EEXIST' ? 'File already exists. Use Edit for a unique replacement.' :
            err.code === 'ENOENT' ? 'The file or parent folder was not found.' : 'Local file operation failed.';
          return {isError: true, content: [{type: 'text', text: message}]};
        }
      }};
    }
    return [
      tool('Read', 'Read numbered lines of a small UTF-8 text file. Offset starts at 1.',
        {file_path, offset: z.number().int().min(1).optional(), limit: z.number().int().min(1).max(120).optional()},
        async ({file_path, offset = 1, limit = 80}) => {
          const {content} = await load(resolve(file_path), signal);
          const lines = content.split(/\r?\n/);
          const slice = lines.slice(offset - 1, offset - 1 + limit).map((s,i) => (offset + i) + ': ' + s).join('\n');
          return (slice.slice(0, MAX_OUTPUT) || '[End of file]') +
            (slice.length > MAX_OUTPUT || offset - 1 + limit < lines.length ? '\n[Truncated]' : '');
        }),
      tool('Glob', 'List up to 50 text files under an absolute folder. Relative wildcard patterns support *, ? and **/.',
        {path: file_path, pattern}, args => search(args, resolve, signal, false)),
      tool('Grep', 'Search an absolute file or folder for literal text. Optionally restrict filenames with a relative glob.',
        {path: file_path, pattern, glob: pattern.optional(), ignore_case: z.boolean().optional()},
        args => search(args, resolve, signal, true)),
      tool('Write', 'Create a new UTF-8 file in an existing folder. Never replaces a file.',
        {file_path, content: string}, async ({file_path, content}) => {
          const file = resolve(file_path);
          check(textFile.test(file), 'Choose a supported text extension.');
          validateText(content);
          const parent = path.dirname(file);
          if (learned?.dir && parent === path.resolve(learned.dir) && /^[-a-z0-9_]+\.md$/i.test(path.basename(file))) {
            await inspect(path.dirname(parent));
            signal?.throwIfAborted();
            try { await fs.mkdir(parent, {mode: 0o700}); } catch (e) { if (e.code !== 'EEXIST') throw e; }
          }
          check((await inspect(parent)).isDirectory(), 'Choose an existing directory.');
          signal?.throwIfAborted();
          await fs.writeFile(file, content, {flag: 'wx', mode: 0o600});
          return 'Created ' + file;
        }),
      tool('Edit', 'Replace exactly one occurrence of old_string in a UTF-8 text file. Read the file first.',
        {file_path, old_string: string.min(1), new_string: string}, async ({file_path, old_string, new_string}) => {
          const file = resolve(file_path);
          const {content, stat} = await load(file, signal);
          const pos = content.indexOf(old_string);
          check(pos >= 0 && pos === content.lastIndexOf(old_string), 'The old text must match exactly once.');
          const next = content.slice(0, pos) + new_string + content.slice(pos + old_string.length);
          check(next.trim() && next !== content, 'Edit would clear the file or make no change.');
          check(stat.mode & 0o200, 'File is read-only.');
          validateText(next);
          const temp = path.join(path.dirname(file), '.raiku-' + randomUUID() + '.tmp');
          const handle = await fs.open(temp, 'wx', stat.mode & 0o777);
          try {
            try { await handle.writeFile(next); } finally { await handle.close(); }
            check(unchanged(stat, await inspect(file)), 'The file changed. Read it again.');
            signal?.throwIfAborted();
            await fs.rename(temp, file);
          } finally { await fs.rm(temp, {force: true}); }
          return 'Updated ' + file;
        }),
    ];
  };
}
module.exports = {build};
