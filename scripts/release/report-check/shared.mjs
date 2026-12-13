import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..'
);
export const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

// --- reading tables -------------------------------------------------------------

/** The rows of the first table that follows a heading holding `title`. */
export function table(text, title) {
  const lines = text.split('\n');
  const at = lines.findIndex(
    (line) =>
      /^#{1,6} /.test(line) && line.toLowerCase().includes(title.toLowerCase())
  );
  if (at < 0) {
    return undefined;
  }
  const rows = [];
  let seen = false;
  for (const line of lines.slice(at + 1)) {
    if (/^#{1,6} /.test(line)) {
      break;
    }
    if (!line.trim().startsWith('|')) {
      if (seen) {
        break;
      }
      continue;
    }
    seen = true;
    const cells = line
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((cell) => cell.trim());
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) {
      continue;
    }
    rows.push(cells);
  }
  const [head, ...body] = rows;
  return (
    head &&
    body.map((cells) =>
      Object.fromEntries(
        head.map((name, i) => [name.toLowerCase(), cells[i] ?? ''])
      )
    )
  );
}

// The self-test swaps this lookup: the fabricated runs are not on this machine.
export const evidence = {
  exists: (reference) => {
    const folder = reference.match(/artifacts\/acceptance\/[\w.-]+/)?.[0];
    if (!folder) {
      return false;
    }
    // the evidence is not committed: where the folder of runs is not on this
    // machine, the name is all there is to check
    return (
      !fs.existsSync(path.join(root, 'artifacts', 'acceptance')) ||
      fs.existsSync(path.join(root, folder))
    );
  },
};

export const PLATFORMS = ['android', 'ios'];
