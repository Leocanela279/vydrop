<script lang="ts">
  import type { Vydrop } from '../lib/vydrop.svelte';
  import { formatBytes } from '../lib/files';
  import FileName from './FileName.svelte';
  import FileTile from './FileTile.svelte';

  let { app }: { app: Vydrop } = $props();

  // A new file is the next thing the user acts on: bring it into view.
  function reveal(node: HTMLElement) {
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    requestAnimationFrame(() => node.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' }));
  }
</script>

<section id="received" class="card received" aria-labelledby="received-title">
  <h2 id="received-title" class="heading">
    Received
    {#if app.unsavedCount > 0}<span class="count">{app.unsavedCount} not saved</span>{/if}
  </h2>
  <ul class="list">
    {#each app.received as item (item.id)}
      <li class="item" use:reveal>
        <FileTile name={item.name} file={item.file} />
        <div class="meta">
          <FileName name={item.name} />
          <span class="size">{formatBytes(item.size)}{#if item.saved} · Saved{/if}</span>
        </div>
        <button
          class="btn save"
          class:primary={!item.saved}
          type="button"
          data-action="save"
          onclick={() => app.saveFile(item.id)}
        >
          {item.saved ? 'Save again' : 'Save'}
        </button>
        <button
          class="remove"
          type="button"
          aria-label={`Remove ${item.name}`}
          title="Remove"
          onclick={() => app.removeFile(item.id)}
        >×</button>
      </li>
    {/each}
  </ul>
  <p class="muted small">Files stay on this page until you save them. Closing the tab discards them.</p>
</section>

<style>
  .received {
    margin-top: 1rem;
  }
  .heading {
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
    margin: 0;
    font-size: 1rem;
  }
  .count {
    font-size: 0.875rem;
    font-weight: 500;
    color: var(--muted);
  }
  .list {
    display: grid;
    gap: 0.5rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .item {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    min-width: 0;
    transition: opacity 200ms var(--ease-out), transform 200ms var(--ease-out);
  }
  @starting-style {
    .item {
      opacity: 0;
      transform: translateY(4px);
    }
  }
  .meta {
    display: grid;
    flex: 1;
    min-width: 0;
  }
  .size {
    font-size: 0.875rem;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .save {
    flex: none;
    min-width: 5.5rem; /* fits "Save again"; leaves room for the name on phones */
    padding: 0.5rem 0.9rem;
  }
  .remove {
    flex: none;
    appearance: none;
    width: 2.75rem; /* 44px: comfortable tap target */
    height: 2.75rem;
    border: 0;
    border-radius: 8px;
    background: none;
    color: var(--muted);
    font-size: 1.25rem;
    line-height: 1;
    cursor: pointer;
    touch-action: manipulation;
    transition: transform 160ms var(--ease-out);
  }
  .remove:active {
    transform: scale(0.92);
  }
  .remove:focus-visible {
    outline: 2px solid var(--accent);
  }
  @media (prefers-reduced-motion: reduce) {
    @starting-style {
      .item {
        transform: none;
      }
    }
    .remove:active {
      transform: none;
    }
  }
  @media (hover: hover) and (pointer: fine) {
    .remove:hover {
      background: color-mix(in srgb, var(--text) 6%, transparent);
      color: var(--text);
    }
  }
</style>
