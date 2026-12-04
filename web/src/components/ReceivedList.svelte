<script lang="ts">
  import type { Vydrop } from '../lib/vydrop.svelte';
  import { formatBytes } from '../lib/files';
  import FileName from './FileName.svelte';
  import FileTile from './FileTile.svelte';

  let { app }: { app: Vydrop } = $props();

  // A new file is the next thing the user acts on. Only move the page when
  // that row is actually off screen, so an arrival doesn't yank the view.
  function reveal(node: HTMLElement) {
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const box = node.getBoundingClientRect();
    const visible = box.top >= 0 && box.bottom <= window.innerHeight;
    if (visible) return;
    requestAnimationFrame(() => node.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' }));
  }
</script>

<section id="received" class="received" aria-labelledby="received-title">
  <div class="heading">
    <h2 id="received-title">Received</h2>
    {#if app.unsavedCount > 0}<span class="count">{app.unsavedCount} not saved</span>{/if}
  </div>
  <ul class="list">
    {#each app.received as item (item.id)}
      <li class="item" use:reveal>
        <FileTile name={item.name} file={item.file} size="2.25rem" quiet />
        <div class="meta">
          <FileName name={item.name} />
          <span class="size">{formatBytes(item.size)}{#if item.saved} · Saved{/if}</span>
        </div>
        <div class="actions">
          <button
            class="action save"
            class:done={item.saved}
            type="button"
            data-action="save"
            onclick={() => app.saveFile(item.id)}
          >
            {item.saved ? 'Save again' : 'Save'}
          </button>
          <button class="action remove" type="button" aria-label={`Remove ${item.name}`} onclick={() => app.removeFile(item.id)}>
            Remove
          </button>
        </div>
      </li>
    {/each}
  </ul>
  <p class="note">Files stay on this page until you save them. Closing the tab discards them.</p>
</section>

<style>
  /* Not a card. A quiet list under the session, the way a file list sits on a page. */
  .received {
    margin-top: 2.25rem;
  }
  .heading {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.75rem;
    margin-bottom: 0.15rem;
  }
  h2 {
    margin: 0;
    font-size: 0.75rem;
    font-weight: 500;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .count {
    font-size: 0.75rem;
    color: var(--muted);
  }
  .list {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .item {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 0.85rem;
    padding: 0.7rem 0;
    border-top: 1px solid var(--border);
    opacity: 1;
    transform: translateY(0);
    /* Softer than the screen curve: a file arriving should settle, not snap. */
    transition:
      opacity 280ms cubic-bezier(0.32, 0.72, 0, 1),
      transform 280ms cubic-bezier(0.32, 0.72, 0, 1);
  }
  @starting-style {
    .item {
      opacity: 0;
      transform: translateY(6px);
    }
  }
  .meta {
    display: grid;
    min-width: 0;
    gap: 0.05rem;
  }
  .size {
    font-size: 0.8125rem;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 0.1rem;
  }
  .action {
    appearance: none;
    border: 0;
    background: none;
    padding: 0.65rem 0.45rem;
    border-radius: 8px;
    font: inherit;
    font-size: 0.8125rem;
    color: var(--muted);
    cursor: pointer;
    touch-action: manipulation;
    transition:
      transform 160ms var(--ease-out),
      color 150ms ease,
      background-color 150ms ease;
  }
  .save:not(.done) {
    color: var(--accent);
    font-weight: 600;
  }
  .action:active {
    transform: scale(0.97);
  }
  .action:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .note {
    margin: 0.65rem 0 0;
    font-size: 0.8125rem;
    color: var(--muted);
  }
  @media (hover: hover) and (pointer: fine) {
    .action:hover {
      color: var(--text);
      background: color-mix(in srgb, var(--text) 5%, transparent);
    }
    .save:not(.done):hover {
      color: var(--accent);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .item {
      transition: opacity 200ms ease;
    }
    @starting-style {
      .item {
        transform: none;
      }
    }
    .action:active {
      transform: none;
    }
  }
</style>
