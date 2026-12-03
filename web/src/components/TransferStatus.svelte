<script lang="ts">
  import { formatBytes } from '../lib/files';
  import FileName from './FileName.svelte';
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
  }: {
    id: string;
    name: string;
    size: number;
    done: number;
    tone: Tone;
    message: string;
    ondismiss?: () => void;
  } = $props();

  const percent = $derived(size > 0 ? Math.floor((done / size) * 100) : 100);
</script>

<div {id} class="transfer" data-tone={tone}>
  <div class="row">
    <span class="name"><FileName {name} /></span>
    <span class="size">{formatBytes(size)}</span>
  </div>

  {#if tone === 'progress'}
    <ProgressBar value={done} max={size} label={`${message} ${name}`} />
  {/if}

  <div class="row status">
    {#if tone === 'waiting'}<Spinner />{/if}
    <span class="message">
      <!-- Only the message is live; the percentage would be read out every 100ms. -->
      <span role="status">{message}</span>{#if tone === 'progress'}<span class="percent" aria-hidden="true"
          >{' · '}{percent}%</span
        >{/if}
    </span>
    {#if ondismiss && (tone === 'success' || tone === 'error')}
      <button class="dismiss" type="button" onclick={ondismiss}>Dismiss</button>
    {/if}
  </div>
</div>

<style>
  .transfer {
    display: grid;
    gap: 0.5rem;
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
  .size,
  .percent {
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
  [data-tone='success'] .message {
    color: var(--success);
  }
  [data-tone='error'] .message {
    color: var(--danger);
  }
  .dismiss {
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
