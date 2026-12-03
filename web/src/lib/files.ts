// File helpers: size limits, name cleanup and formatting (SPEC.md §4).

export const KIB = 1024;
export const MIB = 1024 * KIB;
export const GIB = 1024 * MIB;

/** Hard limits on what this device accepts. The receiver holds the file in memory. */
export const MAX_FILE_SIZE_MOBILE = 500 * MIB;
export const MAX_FILE_SIZE_DESKTOP = 2 * GIB;

interface UADataNavigator extends Navigator {
  userAgentData?: { mobile?: boolean };
}

/** Phones and tablets, including iPads that present themselves as Macs. */
export function isMobileDevice(nav: Navigator = navigator): boolean {
  if ((nav as UADataNavigator).userAgentData?.mobile) return true;
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent)) return true;
  return /Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1;
}

/**
 * The largest file this device will receive. `localStorage["vydrop.maxFileSize"]`
 * (bytes) overrides it, for testing: it only changes what *this* device accepts.
 */
export function localMaxFileSize(): number {
  const override = Number(globalThis.localStorage?.getItem('vydrop.maxFileSize'));
  if (Number.isFinite(override) && override > 0) return override;
  return isMobileDevice() ? MAX_FILE_SIZE_MOBILE : MAX_FILE_SIZE_DESKTOP;
}

const MAX_NAME_LENGTH = 200;

/**
 * Makes a peer-supplied file name safe to save: keeps only the last path
 * segment, drops control and reserved characters, trims dots and spaces, and
 * caps the length while keeping the extension.
 */
export function sanitizeFileName(input: unknown): string {
  let name = typeof input === 'string' ? input : '';
  name = name.split(/[/\\]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  name = name.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '');
  name = name.replace(/^[.\s]+|[.\s]+$/g, '');

  if (name.length > MAX_NAME_LENGTH) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : '';
    name = name.slice(0, MAX_NAME_LENGTH - ext.length) + ext;
  }
  return name || 'file';
}

/** 1536 → "1.5 KB". Binary units with the familiar labels, like most OS file dialogs. */
export function formatBytes(bytes: number): string {
  if (bytes < KIB) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / KIB;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  // One decimal below 100, without a pointless ".0" (64.0 MB → 64 MB).
  const text = value >= 100 ? value.toFixed(0) : value.toFixed(1).replace(/\.0$/, '');
  return `${text} ${units[unit]}`;
}

/**
 * Splits a name so the UI can shrink the start and always show the end:
 * the extension plus a few characters before it ("…edit.jpeg").
 */
export function splitFileName(name: string): { head: string; tail: string } {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && name.length - dot <= 10 ? name.length - dot : 0;
  const tailLength = Math.min(name.length, ext + 5);
  if (name.length <= tailLength + 3) return { head: name, tail: '' };
  return { head: name.slice(0, name.length - tailLength), tail: name.slice(name.length - tailLength) };
}
