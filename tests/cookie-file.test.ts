import { describe, expect, it } from 'vitest';
import { inspectCookieFile } from '../src/lib/cookie-file';

const header = '# Netscape HTTP Cookie File';
const record = '#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t0\tTEST\t';
describe('cookie upload preview', () => {
  it('keeps empty values and HttpOnly records but strips unrelated comments', () => {
    const result = inspectCookieFile([header, '# private comment', record, record.replace('.youtube', 'm.youtube')].join('\r\n'));
    expect(result?.domains).toEqual(['m.youtube.com', 'youtube.com']);
    expect(result?.content).not.toContain('comment');
    expect(result?.content).toContain(record + '\n');
  });
  it.each(['example.org', 'youtube.com.example.org', 'notyoutube.com', 'youtube.com/'])('rejects a mixed export containing %s', host => {
    expect(inspectCookieFile([header, record, record.replace('.youtube.com', host)].join('\n'))).toBeNull();
  });
  it.each([header, record, header + '\n# comment', header + '\n.youtube.com\tTRUE', header + '\n' + record + '\u2028extra'])('rejects incomplete data', input => {
    expect(inspectCookieFile(input)).toBeNull();
  });
});
