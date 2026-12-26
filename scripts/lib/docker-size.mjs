// REV-305: the size budget of every app image, and the pure checks `npm run docker:size` runs on them.

/** Budgets for the unpacked image, in decimal MB (1 MB = 1,000,000 bytes). Raise one on purpose, in a PR that says why. */
export const IMAGE_SIZE_BUDGETS_MB = {
  'revamp-api': 300,
  'revamp-workers': 1000,
  'revamp-dashboard': 100,
};

/** An image whose headroom is under this share of its budget is warned about */
export const WARN_HEADROOM = 0.1;

const BYTES_PER_MB = 1_000_000;
const round = (value) => Math.round(value * 10) / 10;

/** How `unpackedSize` measures, printed with the table so a CI log says what its figures are */
export const SIZE_METHOD = 'unpacked size, the sum of the `docker history` layer sizes';

/**
 * The unpacked size of an image in bytes, from the output of `docker history --human=false --format '{{.Size}}'`.
 * `docker image inspect .Size` is not used as the size: with the containerd image store it is the compressed content
 * (moby daemon/containerd/image_inspect.go), while history reports the disk usage of each unpacked layer
 * (image_history.go). With the classic overlay2 store the two are equal. The containerd history lists a layer that
 * is not unpacked as 0, so a sum below `inspectBytes` is refused rather than reported as a small image.
 */
export function unpackedSize(historyText, inspectBytes) {
  const lines = historyText.split('\n').filter((line) => line.trim() !== '');
  if (!lines.every((line) => /^\d+$/.test(line.trim()))) {
    throw new Error('unexpected `docker history` output');
  }
  const total = lines.reduce((sum, line) => sum + Number(line), 0);
  if (total === 0) throw new Error('`docker history` reports no layer sizes');
  if (total < inspectBytes) {
    throw new Error(
      `layers not unpacked: \`docker history\` sums to ${total} B, below the ${inspectBytes} B of \`docker image inspect\``,
    );
  }
  return total;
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
