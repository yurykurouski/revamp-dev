/**
 * REV-315: loaded with `--import` into the workers of `npm run demo:rehearse`, before they capture
 * `dns.promises.resolveMx`. The demo dataset's recipients end in `.test`, which has no mail server, so the email worker
 * would bounce them. Only those names get a supplied answer; every other name goes to real DNS. Delivery itself is
 * already simulated (REV-221).
 */
import dns from 'node:dns';

const original = dns.promises.resolveMx;

dns.promises.resolveMx = (domain) =>
  domain.toLowerCase().endsWith('.test')
    ? Promise.resolve([{ exchange: `mx.${domain}`, priority: 10 }])
    : original.call(dns.promises, domain);
