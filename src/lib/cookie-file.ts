/** Reject a mixed export locally, before any data is sent to the server. */
export function inspectCookieFile(input: string) {
  if (!input || input.length > 262144 || /[\0\v\f\x1c-\x1e\u0085\u2028\u2029]/.test(input)) return null;
  const [header, ...lines] = input.split(/\r\n?|\n/);
  if (!/^# (?:Netscape )?HTTP Cookie File$/.test(header)) return null;
  const domains = new Set<string>();
  const records: string[] = [];
  for (const line of lines) {
    if (!line.trim() || (line.startsWith('#') && !line.startsWith('#HttpOnly_'))) continue;
    const parts = line.replace(/^#HttpOnly_/, '').split('\t');
    const [domain, includeSubdomains, path, secure, expires, name] = parts;
    if (parts.length !== 7 || !/^\.?(?:[a-z0-9-]+\.)*youtube\.com$/i.test(domain)
      || !/^(TRUE|FALSE)$/.test(includeSubdomains) || !path.startsWith('/')
      || !/^(TRUE|FALSE)$/.test(secure) || !/^[0-9]*$/.test(expires) || !name) return null;
    domains.add(domain.toLowerCase().replace(/^\./, ''));
    records.push(line);
  }
  if (!records.length) return null;
  const content = ['# Netscape HTTP Cookie File', ...records, ''].join('\n');
  return content.length <= 262144 ? { domains: [...domains].sort(), content } : null;
}
