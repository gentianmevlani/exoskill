import fs from 'node:fs';
import path from 'node:path';

function workspacePath(cwd, file) {
  if (typeof file !== 'string' || !file || path.isAbsolute(file)) {
    throw new Error('file must be a path relative to the working directory');
  }
  const root = fs.realpathSync(cwd);
  const candidate = path.resolve(root, file);
  checkInside(root, candidate);
  return { root, candidate };
}

function checkInside(root, target) {
  const relative = path.relative(root, target);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('PDF must be inside the working directory');
  }
}

export function withPdfInput(file, cwd, read) {
  const { root, candidate } = workspacePath(cwd, file);
  let resolved;
  try {
    resolved = fs.realpathSync(candidate);
  } catch {
    throw new Error('PDF file could not be resolved');
  }
  checkInside(root, resolved);
  const flags = fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW;
  const fd = fs.openSync(resolved, flags);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 25 * 1024 * 1024) {
      throw new Error('PDF must be a regular file no larger than 25 MiB');
    }
    return read(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export function newPdfOutput(file, cwd) {
  const { root, candidate } = workspacePath(cwd, file);
  if (path.extname(candidate).toLowerCase() !== '.pdf') throw new Error('output must end in .pdf');
  const parent = fs.realpathSync(path.dirname(candidate));
  checkInside(root, parent);
  const output = path.join(parent, path.basename(candidate));
  const noOverwrite = () => {
    try {
      fs.lstatSync(output);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    throw new Error('output already exists');
  };
  noOverwrite();
  return (bytes) => {
    const temp = fs.mkdtempSync(path.join(parent, '.abilities-pdf-'));
    try {
      const partial = path.join(temp, 'output.pdf');
      fs.writeFileSync(partial, bytes, { mode: 0o600 });
      try {
        fs.linkSync(partial, output);
      } catch (error) {
        if (error.code === 'EEXIST') throw new Error('output already exists');
        throw error;
      }
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  };
}

export function pageRange(first = 1, last) {
  const valid = (page) => Number.isInteger(page) && page > 0 && page <= 2_147_483_647;
  if (!valid(first) || (last !== undefined && (!valid(last) || last < first))) {
    throw new Error('first and last must be positive page numbers in ascending order');
  }
  return { first, last };
}
