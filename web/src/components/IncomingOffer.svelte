<script lang="ts">
  import type { Vydrop } from '../lib/vydrop.svelte';
  import { formatBytes } from '../lib/files';
  import FileName from './FileName.svelte';
  import { focus } from '../lib/focus';

  let { app }: { app: Vydrop } = $props();
  const files = $derived(app.incoming!.files);
  const total = $derived(files.reduce((sum, file) => sum + file.size, 0));

  function answer(accept: boolean) {
    app.respondToOffer(accept);
    // This prompt is about to disappear: don't drop keyboard focus on <body>.
    document.getElementById('screen-connected')?.focus({ preventScroll: true });
  }
</script>

<div id="incoming-offer" class="offer" role="alertdialog" aria-labelledby="offer-title" aria-describedby="offer-file" tabindex="-1" use:focus>
  <p id="offer-title" class="title">
    {files.length === 1 ? 'The other device wants to send you a file' : `The other device wants to send you ${files.length} files`}
  </p>
  <ul id="offer-file" class="files">
    {#each files as file (file.fileId)}
      <li class="file">
        <span class="name"><FileName name={file.name} /></span>
        <span class="size">{formatBytes(file.size)}</span>
      </li>
    {/each}
  </ul>
  {#if files.length > 1}
    <p class="total">Total {formatBytes(total)}</p>
  {/if}
  <div class="actions">
    <button class="btn primary" type="button" data-action="accept" onclick={() => answer(true)}>Accept</button>
    <button class="btn" type="button" data-action="decline" onclick={() => answer(false)}>Decline</button>
  </div>
</div>

<style>
  .offer {
    display: grid;
    gap: 0.75rem;
    padding: 1rem;
    border: 1px solid color-mix(in srgb, var(--accent) 40%, var(--border));
    border-radius: 10px;
    background: color-mix(in srgb, var(--accent) 6%, var(--surface));
    transition: opacity 200ms var(--ease-out), transform 200ms var(--ease-out);
  }
  @starting-style {
    .offer {
      opacity: 0;
      transform: translateY(4px);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    @starting-style {
      .offer {
        transform: none;
      }
    }
  }
  .offer:focus {
    outline: none;
  }
  .title {
    margin: 0;
    font-size: 0.875rem;
    color: var(--muted);
  }
  .files {
    max-height: 12rem;
    margin: 0;
    padding: 0;
    overflow: auto;
    list-style: none;
  }
  .file {
    display: flex;
    align-items: baseline;
    gap: 0.75rem;
    margin: 0;
    min-width: 0;
    padding: 0.2rem 0;
  }
  .total {
    margin: 0;
    color: var(--muted);
    font-size: 0.875rem;
    font-variant-numeric: tabular-nums;
  }
  .name {
    flex: 1;
    min-width: 0;
  }
  .size {
    flex: none;
    color: var(--muted);
    font-size: 0.875rem;
    font-variant-numeric: tabular-nums;
  }
  .actions {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.5rem;
  }
</style>
