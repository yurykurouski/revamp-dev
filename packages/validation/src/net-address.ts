// REV-254, REV-260: pure address helpers shared by the API, the crawler's egress guard and the discovery assessor.
// No Node imports: this package is also bundled into the dashboard.

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

function isIPv4(text: string): boolean {
  return IPV4.test(text);
}

/** The eight 16-bit groups of an IPv6 address (an embedded IPv4 tail counts as two groups); undefined when it is not one */
function ipv6Groups(address: string): number[] | undefined {
  let text = address.toLowerCase();
  if (!/^[0-9a-f:.]+$/.test(text) || !text.includes(':')) return undefined;
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tail) {
    if (!isIPv4(tail[1]!)) return undefined;
    const o = tail[1]!.split('.').map(Number);
    text = `${text.slice(0, -tail[1]!.length)}${((o[0]! << 8) | o[1]!).toString(16)}:${((o[2]! << 8) | o[3]!).toString(16)}`;
  } else if (text.includes('.')) {
    return undefined;
  }
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const parse = (part: string): string[] => (part ? part.split(':') : []);
  const left = parse(halves[0] ?? '');
  const right = halves.length === 2 ? parse(halves[1] ?? '') : [];
  const all = [...left, ...right];
  if (!all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return undefined;
  if (halves.length === 1) return all.length === 8 ? all.map((g) => parseInt(g, 16)) : undefined;
  const missing = 8 - all.length;
  if (missing < 1) return undefined;
  return [...left, ...Array<string>(missing).fill('0'), ...right].map((g) => parseInt(g, 16));
}

const ipv4Of = (hi: number, lo: number): string => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

function blockedV4(address: string): boolean {
  const parts = address.split('.').map(Number);
  const [a = 0, b = 0, c = 0] = parts;
  if (a === 0 || a === 10 || a === 127) return true; // this network, private, loopback
  if (a === 169 && b === 254) return true; // link-local, the cloud metadata address
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return a >= 224; // multicast, reserved and broadcast
}

/** True when the address must never be fetched on an anonymous caller's behalf; anything that is not an IP address is blocked too */
export function isBlockedAddress(ip: string): boolean {
  const address = ip.replace(/^\[|\]$/g, '').split('%')[0] ?? '';
  if (isIPv4(address)) return blockedV4(address);
  const g = ipv6Groups(address);
  if (!g) return true;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (g.every((x) => x === 0) || (g.slice(0, 7).every((x) => x === 0) && g7 === 1)) return true; // :: and ::1
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true; // link-local, site-local
  if ((g0 & 0xff00) === 0xff00) return true; // multicast
  const zeros5 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  if (zeros5 && (g5 === 0xffff || g5 === 0)) return blockedV4(ipv4Of(g6, g7)); // IPv4-mapped and IPv4-compatible
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0)
    return blockedV4(ipv4Of(g6, g7)); // NAT64
  if (g0 === 0x2002) return blockedV4(ipv4Of(g1, g2)); // 6to4
  return false;
}

/**
 * What the per-IP limits count a caller by: an IPv4 address as it is, an IPv4-mapped IPv6 address as its IPv4 address,
 * any other IPv6 address as its /64 (one subscriber holds the whole prefix, so a host part would give a fresh budget
 * for free). No usable address is `unknown`.
 */
export function rateLimitIpKey(ip: string | undefined): string {
  const address = (ip ?? '').replace(/^\[|\]$/g, '');
  if (isIPv4(address)) return address;
  const g = ipv6Groups(address);
  if (!g) return 'unknown';
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return ipv4Of(g[6]!, g[7]!);
  return `${g
    .slice(0, 4)
    .map((x) => x.toString(16))
    .join(':')}::/64`;
}
