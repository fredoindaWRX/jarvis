const fs = require('node:fs');
const crypto = require('node:crypto');

// Cache successful checks in memory only. Replacing a file under the same
// name, even with the same size and modification time, invalidates the entry.
const checked = new Map();
function identity(file, stat) {
  if (!stat.isFile()) throw Error('Expected a local GGUF file.');
  return [file, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('|');
}

function isVerified(file, digest) {
  if (!checked.has(digest)) return false;
  try {
    return checked.get(digest) === identity(file, fs.lstatSync(file, {bigint:true}));
  } catch {
    return false;
  }
}

async function verify(file, signal, digest, onStart) {
  signal.throwIfAborted();
  const stat = await fs.promises.lstat(file, {bigint:true});
  const key = identity(file, stat);
  signal.throwIfAborted();
  if (checked.get(digest) === key) return;
  onStart?.();
  signal.throwIfAborted();
  const handle = await fs.promises.open(file, 'r');
  try {
    const changed = () => Error('The local model changed during verification. Retry setup.');
    if (key !== identity(file, await handle.stat({bigint:true}))) throw changed();
    const hash = crypto.createHash('sha256');
    // Alternate two fixed buffers so the next disk read can run while this
    // chunk is hashed. Even large GGUFs yield to the event loop every MiB.
    let current = Buffer.allocUnsafe(1024 * 1024);
    let next = Buffer.allocUnsafe(current.length);
    let read = handle.read(current);
    for (;;) {
      const {bytesRead} = await read;
      signal.throwIfAborted();
      if (!bytesRead) break;
      read = handle.read(next);
      hash.update(current.subarray(0, bytesRead));
      [current, next] = [next, current];
    }
    if (hash.digest('hex') !== digest) throw Error('The local 4B model failed verification. Move it out of the models folder and run setup again.');
    if (key !== identity(file, await fs.promises.lstat(file, {bigint:true}))) throw changed();
    signal.throwIfAborted();
    checked.set(digest, key);
  } finally {
    await handle.close();
  }
}

module.exports = {isVerified, verify};
