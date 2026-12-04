// Screen Wake Lock while a transfer is running (SPEC.md §5). Optional: a
// refusal, or a browser without the API, must not affect the transfer.

/** Asks the screen to stay on. Null when the browser refuses or the page is hidden. */
export async function requestScreenWakeLock(): Promise<WakeLockSentinel | null> {
  try {
    if (typeof navigator === 'undefined' || !navigator.wakeLock) return null;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return null;
    return await navigator.wakeLock.request('screen');
  } catch {
    return null;
  }
}
