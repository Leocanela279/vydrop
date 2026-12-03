<script lang="ts">
  import { formatBytes } from '../lib/files';
  import FileName from './FileName.svelte';
  import FileTile from './FileTile.svelte';
  import ProgressBar from './ProgressBar.svelte';
  import Spinner from './Spinner.svelte';

  type Tone = 'waiting' | 'progress' | 'success' | 'error';

  let {
    id,
    name,
    size,
    done,
    tone,
    message,
    ondismiss,
    file = null,
  }: {
    id: string;
    name: string;
    file?: File | null;
    size: number;
    done: number;
    tone: Tone;
    message: string;
    ondismiss?: () => void;
  } = $props();

  const percent = $derived(size > 0 ? Math.floor((done / size) * 100) : 100);
</script>

<div {id} class="transfer" data-tone={tone}>
  <FileTile {name} {file} />
  <div class="body">
  <div class="row">
    <span class="name"><FileName {name} /></span>
    <span class="size">{formatBytes(size)}</span>
  </div>

  {#if tone === 'progress' || tone === 'success'}
    <!-- The bar stays through "Delivered", so it visibly finishes filling. -->
    <ProgressBar label={message} value={tone === 'success' ? 100 : percent} />
    <!-- Only the message is announced, not every percent. -->
    <span class="visually-hidden" role="status">{message}</span>
  {/if}

  {#if tone === 'waiting' || tone === 'error'}
    <div class="row status">
      {#if tone === 'waiting'}<Spinner />{/if}
      <span class="message" role="status">{message}</span>
    </div>
  {/if}

  {#if ondismiss && (tone === 'success' || tone === 'error')}
    <button class="dismiss" type="button" onclick={ondismiss}>Dismiss</button>
  {/if}
  </div>
</div>

<style>
  .transfer {
    /* Project colours for the designs.here progress bar. */
    --dh-accent: var(--accent);
    --dh-on-accent: var(--accent-text);
    --dh-fg: var(--text);
    --dh-bg: var(--bg);
    --dh-muted: var(--muted);
    --dh-faint: var(--border);
    --dh-well: var(--border);
    --dh-raised: var(--surface);
    --dh-edge: var(--border);
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: start;
    gap: 0.85rem;
    padding: 0.9rem 1rem;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--bg);
    transition: opacity 200ms var(--ease-out), transform 200ms var(--ease-out);
  }
  @starting-style {
    .transfer {
      opacity: 0;
      transform: translateY(4px);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    @starting-style {
      .transfer {
        transform: none;
      }
    }
  }
  .transfer[data-tone='success'] {
    --dh-accent: var(--success);
    --dh-fg: var(--success);
  }
  /* Fill the card instead of the design's fixed 15em. */
  .transfer :global(.dh-progress) {
    width: 100%;
  }
  .body {
    display: grid;
    gap: 0.5rem;
    min-width: 0;
  }
  .row {
    display: flex;
    align-items: baseline;
    gap: 0.75rem;
    min-width: 0;
  }
  .name {
    flex: 1;
    min-width: 0;
  }
  .size {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .size {
    flex: none;
    font-size: 0.875rem;
  }
  .status {
    align-items: center;
    gap: 0.5rem;
    font-size: 0.875rem;
    color: var(--muted);
  }
  .message {
    flex: 1;
  }
  [data-tone='error'] .message {
    color: var(--danger);
  }
  .dismiss {
    justify-self: end;
    appearance: none;
    border: 0;
    background: none;
    padding: 0.25rem 0;
    font: inherit;
    color: var(--muted);
    cursor: pointer;
    text-decoration: underline;
    text-underline-offset: 2px;
  }
</style>
