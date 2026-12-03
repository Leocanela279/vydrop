// Svelte action: focus the element when it mounts. Each screen focuses its
// own <section tabindex="-1">, which moves keyboard and screen reader users
// to the new content without painting a focus ring on a button.
export function focus(node: HTMLElement): void {
  node.focus({ preventScroll: true });
}
