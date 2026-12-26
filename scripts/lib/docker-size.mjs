// REV-305: the size budget of every app image, and the pure checks `npm run docker:size` runs on them.

/** Budgets for the apparent size of the image's files, in decimal MB (1 MB = 1,000,000 bytes). Raise one on purpose, in a PR that says why. */
export const IMAGE_SIZE_BUDGETS_MB = {
  'revamp-api': 300,
  'revamp-workers': 1000,
  'revamp-dashboard': 100,
};

/** An image whose headroom is under this share of its budget is warned about */
export const WARN_HEADROOM = 0.1;

const BYTES_PER_MB = 1_000_000;
const round = (value) => Math.round(value * 10) / 10;

/** What the sizes are, printed with the table so a CI log says what its figures are */
export const SIZE_METHOD = 'apparent size of the files in the image (`docker export`)';

const BLOCK = 512;

/** The size field of a tar header: octal text, or base-256 when the high bit of its first byte is set */
function headerSize(header) {
  const field = header.subarray(124, 136);
  if (field[0] & 0x80) {
    return field.reduce((value, byte, i) => value * 256 + (i === 0 ? byte & 0x7f : byte), 0);
  }
  const text = field.toString('latin1').replace(/\0.*$/s, '').trim();
  if (!/^[0-7]*$/.test(text)) throw new Error('unreadable size field in a tar header');
  return text === '' ? 0 : parseInt(text, 8);
}

/** The `size=` record of a PAX extended header ("<length> <key>=<value>\n" records), or null */
function paxSize(data) {
  for (let at = 0; at < data.length;) {
    const space = data.indexOf(' ', at);
    const length = Number(data.toString('latin1', at, space));
    if (space < 0 || !Number.isInteger(length) || length <= 0) break;
    const record = data.toString('utf-8', space + 1, at + length - 1);
    if (record.startsWith('size=')) return Number(record.slice(5));
    at += length;
  }
  return null;
}

/**
 * Sums the sizes of the regular files of a tar stream, fed to `write` in chunks of any length, holding no file content.
 * Directories, symlinks and hard links (their header size is 0, the file they name is already counted) add nothing;
 * neither do the PAX (`x`, `g`) and GNU long-name (`L`, `K`) headers. `total` throws unless the archive ended.
 */
export function createTarSizeCounter() {
  const header = Buffer.alloc(BLOCK);
  let filled = 0;
  let skip = 0; // bytes of the current entry's content and padding still to pass over
  let pax = null; // the content of a PAX header being collected: { data, filled }
  let override = null; // the PAX size of the next entry
  let ended = false;
  let sum = 0;

  function readHeader() {
    if (header.every((byte) => byte === 0)) {
      ended = true;
      return;
    }
    const type = String.fromCharCode(header[156]);
    let size = headerSize(header);
    if (type === 'x') {
      pax = { data: Buffer.alloc(size), filled: 0 };
    } else if (!['g', 'L', 'K'].includes(type)) {
      size = override ?? size;
      override = null;
      if (type === '0' || type === '\0') sum += size;
    }
    skip = Math.ceil(size / BLOCK) * BLOCK;
  }

  return {
    write(chunk) {
      let at = 0;
      while (at < chunk.length && !ended) {
        if (skip > 0) {
          const take = Math.min(skip, chunk.length - at);
          if (pax) pax.filled += chunk.copy(pax.data, pax.filled, at, at + take);
          at += take;
          skip -= take;
          if (skip === 0 && pax) {
            override = paxSize(pax.data);
            pax = null;
          }
        } else {
          const take = chunk.copy(header, filled, at, at + BLOCK - filled);
          filled += take;
          at += take;
          if (filled === BLOCK) {
            filled = 0;
            readHeader();
          }
        }
      }
    },
    total() {
      if (!ended) throw new Error('truncated tar stream');
      if (sum === 0) throw new Error('the export holds no files');
      return sum;
    },
  };
}

/**
 * One row per budget, in budget order. `sizes` maps a repository to its image size in bytes, `null` when there is no image.
 */
export function checkImageSizes(sizes, budgets = IMAGE_SIZE_BUDGETS_MB) {
  return Object.entries(budgets).map(([repository, budgetMb]) => {
    const bytes = sizes[repository] ?? null;
    if (bytes === null) {
      return { repository, sizeMb: null, budgetMb, headroomMb: null, status: 'missing' };
    }
    const headroom = budgetMb - bytes / BYTES_PER_MB;
    let status = 'ok';
    if (headroom < 0) status = 'over';
    else if (headroom < budgetMb * WARN_HEADROOM) status = 'warn';
    return {
      repository,
      sizeMb: round(bytes / BYTES_PER_MB),
      budgetMb,
      headroomMb: round(headroom),
      status,
    };
  });
}

export function formatSizeTable(rows) {
  const cell = (value) => value ?? '-';
  return [
    '| Image | Size (MB) | Budget (MB) | Headroom (MB) | Status |',
    '| --- | --- | --- | --- | --- |',
    ...rows.map(
      (row) =>
        `| ${row.repository} | ${cell(row.sizeMb)} | ${row.budgetMb} | ${cell(row.headroomMb)} | ${row.status} |`,
    ),
  ].join('\n');
}

export function exitCode(rows) {
  return rows.some((row) => row.status === 'over' || row.status === 'missing') ? 1 : 0;
}
