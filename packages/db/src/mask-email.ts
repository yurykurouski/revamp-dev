/**
 * An email address that is safe to log (REV-297): the first character of the local part and the
 * whole domain, `jane.doe@example.com` -> `j***@example.com`. Logs go to container storage and
 * Loki, so an address is logged only through this function, never raw. Never throws.
 */
export function maskEmail(address: string): string {
  if (typeof address !== 'string') return '***';
  const value = address.trim();
  const at = value.lastIndexOf('@');
  if (at <= 0 || at === value.length - 1) return '***';
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  return local.length === 1 ? `*@${domain}` : `${local[0]}***@${domain}`;
}
