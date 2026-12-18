/** The table's short label and, when it differs, the full one for the tooltip (REV-290) */
export const tableLabel = (
  short: string,
  full: string,
): { label: string; tooltip: string | null } =>
  short === full ? { label: short, tooltip: null } : { label: short, tooltip: full };
