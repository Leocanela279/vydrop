// Random identifiers for transfers and files.
//
// Not crypto.randomUUID(): it only exists in secure contexts (https or
// localhost), and vydrop is often used over plain http on a LAN.
// crypto.getRandomValues works everywhere.

export function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
