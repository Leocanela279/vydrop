<script lang="ts">
  import type { Vydrop } from '../lib/vydrop.svelte';
  import StatusPill from './StatusPill.svelte';
  import { focus } from '../lib/focus';

  let { app }: { app: Vydrop } = $props();

  const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent);
  let copyLabel = $state('Copy link');
  let resetTimer: ReturnType<typeof setTimeout> | undefined;
  let linkInput: HTMLInputElement;

  async function copyLink() {
    try {
      // The Clipboard API needs a secure context (https or localhost).
      await navigator.clipboard.writeText(app.roomLink);
      copyLabel = 'Copied';
    } catch {
      linkInput.select();
      copyLabel = isMac ? 'Press ⌘C' : 'Press Ctrl+C';
    }
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => (copyLabel = 'Copy link'), 2000);
  }

  $effect(() => () => clearTimeout(resetTimer));
</script>

<section id="screen-waiting" class="card" tabindex="-1" use:focus>
  <p class="label">Room code</p>
  <p id="room-code" class="code" aria-live="polite">{app.roomCode}</p>
  <div class="share">
    <label for="room-link" class="visually-hidden">Room link</label>
    <input
      id="room-link"
      class="link"
      readonly
      value={app.roomLink}
      bind:this={linkInput}
      onfocus={() => linkInput.select()}
    />
    <button id="copy-btn" class="btn copy" type="button" onclick={copyLink}>
      {#key copyLabel}<span class="copy-label">{copyLabel}</span>{/key}
    </button>
  </div>
  <div id="waiting-status" class="presence" role="status">
    <StatusPill state="wait">
      {app.waitingReason === 'Reconnecting…' ? 'Reconnecting…' : 'Waiting for the other device'}
    </StatusPill>
    {#if app.waitingReason && app.waitingReason !== 'Reconnecting…'}<p class="muted small">{app.waitingReason}</p>{/if}
  </div>
  {#if app.notice}
    <p id="transfer-notice" class="small" role="status">{app.notice}</p>
  {/if}
  <button class="btn ghost" type="button" data-action="leave" onclick={() => app.leaveRoom()}>Leave room</button>
</section>

<style>
  .label {
    margin: 0;
    color: var(--muted);
    font-size: 0.875rem;
  }
  .code {
    margin: -0.75rem 0 0;
    font-family: var(--mono);
    font-size: 2.5rem;
    font-weight: 600;
    letter-spacing: 0.18em;
    user-select: all; /* one tap selects the whole code */
  }
  .share {
    display: flex;
    gap: 0.5rem;
  }
  .link {
    flex: 1;
    font-size: 0.875rem;
    color: var(--muted);
  }
  .presence {
    display: grid;
    justify-items: start;
    gap: 0.4rem;
  }
  /* Fixed width: the label changes, the layout doesn't. */
  .copy {
    min-width: 8.5rem;
  }
  /* Blur bridges the swap between labels into one smooth change. */
  .copy-label {
    display: inline-block;
    transition: opacity 150ms var(--ease-out), filter 150ms var(--ease-out);
  }
  @starting-style {
    .copy-label {
      opacity: 0;
      filter: blur(2px);
    }
  }
</style>
