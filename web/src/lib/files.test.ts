import { describe, expect, it } from 'vitest';
import { formatBytes, isMobileDevice, sanitizeFileName, splitFileName, MIB, GIB } from './files';

describe('sanitizeFileName', () => {
  it.each([
    ['report.pdf', 'report.pdf'],
    ['../../etc/passwd', 'passwd'],
    ['C:\\Users\\me\\secret.txt', 'secret.txt'],
    ['a<b>c:d"e|f?g*h.txt', 'abcdefgh.txt'],
    ['bad\u0000name\u001f.txt', 'badname.txt'],
    ['  ..hidden.  ', 'hidden'],
    ['', 'file'],
    ['...', 'file'],
    ['dir/', 'file'],
    [42, 'file'],
    [undefined, 'file'],
  ])('%j → %j', (input, expected) => {
    expect(sanitizeFileName(input)).toBe(expected);
  });

  it('caps long names and keeps the extension', () => {
    const name = sanitizeFileName('x'.repeat(500) + '.tar.gz');
    expect(name.length).toBe(200);
    expect(name.endsWith('.gz')).toBe(true);
  });
});

describe('formatBytes', () => {
  it.each([
    [0, '0 B'],
    [1023, '1023 B'],
    [1024, '1 KB'],
    [1536, '1.5 KB'],
    [500 * MIB, '500 MB'],
    [2 * GIB, '2 GB'],
    [1.25 * GIB, '1.3 GB'],
    [64 * MIB + 12345, '64 MB'],
    [150.6 * MIB, '151 MB'],
  ])('%d → %s', (bytes, expected) => {
    expect(formatBytes(bytes)).toBe(expected);
  });
});

describe('splitFileName', () => {
  it('keeps the extension and a few characters in the tail', () => {
    expect(splitFileName('vacation-photo-final-edit.jpeg')).toEqual({ head: 'vacation-photo-final', tail: '-edit.jpeg' });
  });
  it('leaves short names whole', () => {
    expect(splitFileName('a.txt')).toEqual({ head: 'a.txt', tail: '' });
  });
  it('handles names without an extension', () => {
    const { head, tail } = splitFileName('README-for-the-project');
    expect(head + tail).toBe('README-for-the-project');
    expect(tail).toBe('oject');
  });
  it('never loses characters', () => {
    for (const n of ['x', '.env', 'archive.tar.gz', 'a'.repeat(300) + '.pdf']) {
      const { head, tail } = splitFileName(n);
      expect(head + tail).toBe(n);
    }
  });
});

describe('isMobileDevice', () => {
  const nav = (userAgent: string, maxTouchPoints = 0, mobile?: boolean) =>
    ({ userAgent, maxTouchPoints, userAgentData: mobile === undefined ? undefined : { mobile } }) as unknown as Navigator;

  it('detects phones and tablets', () => {
    expect(isMobileDevice(nav('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'))).toBe(true);
    expect(isMobileDevice(nav('Mozilla/5.0 (Linux; Android 15; Pixel 9)'))).toBe(true);
    expect(isMobileDevice(nav('Mozilla/5.0', 0, true))).toBe(true);
  });
  it('detects iPads that claim to be Macs', () => {
    expect(isMobileDevice(nav('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5))).toBe(true);
  });
  it('treats desktops as desktops', () => {
    expect(isMobileDevice(nav('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0))).toBe(false);
    expect(isMobileDevice(nav('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 0, false))).toBe(false);
  });
});
