// REV-305: the size budget of every app image, and the pure checks `npm run docker:size` runs on them.

/** Budgets in decimal MB (1 MB = 1,000,000 bytes, as `docker image ls` prints them). Raise one on purpose, in a PR that says why. */
export const IMAGE_SIZE_BUDGETS_MB = {
  'revamp-api': 300,
  'revamp-workers': 1000,
  'revamp-dashboard': 100,
};

/** An image whose headroom is under this share of its budget is warned about */
export const WARN_HEADROOM = 0.1;

const BYTES_PER_MB = 1_000_000;
const round = (value) => Math.round(value * 10) / 10;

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
