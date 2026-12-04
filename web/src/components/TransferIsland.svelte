<script lang="ts">
  // Transfer notifications: the status island drops from the top of the page
  // while a file is offered, sent or received, settles on a tick when it
  // completes, and goes away on its own a few seconds later.
  import { untrack } from 'svelte';
  import type { Vydrop } from '../lib/vydrop.svelte';
  import { incomingProgress, outgoingProgress, type IncomingTransfer, type OutgoingTransfer } from '../lib/transfer';
  import StatusIsland, { type IslandState } from './StatusIsland.svelte';

  let { app }: { app: Vydrop } = $props();

  interface Note {
    key: string;
    state: IslandState;
    label: string;
    name: string;
    progress?: number;
    /** Stays until the situation changes (offers and running transfers). */
    sticky: boolean;
    /** What a click brings into view. */
    target: string;
  }

  const DONE_MS = 4000;
  const REST_MS = 5000;

  function batchName(count: number, fallback: string): string {
    return count > 1 ? `${count} files` : fallback;
  }

  function fromIncoming(t: IncomingTransfer): Note {
    const progress = incomingProgress(t);
    const many = t.files.length > 1;
    const base = { key: `${t.transferId}:${t.status}`, name: progress.file.name };
    const fraction = progress.overallSize > 0 ? progress.overallDone / progress.overallSize : 1;
    switch (t.status) {
      case 'offered':
        return {
          ...base,
          name: batchName(t.files.length, progress.file.name),
          state: 'rest',
          label: many ? 'Incoming files' : 'Incoming file',
          sticky: true,
          target: '#incoming-offer',
        };
      case 'receiving':
        return {
          ...base,
          state: 'busy',
          label: many ? `Receiving ${progress.index + 1} of ${t.files.length}` : 'Receiving',
          progress: fraction,
          sticky: true,
          target: '#incoming-transfer',
        };
      case 'done':
        return {
          ...base,
          name: batchName(t.files.length, progress.file.name),
          state: 'done',
          label: 'Received',
          sticky: false,
          target: '#received',
        };
      case 'cancelled':
        return { ...base, state: 'rest', label: 'Cancelled', sticky: false, target: '#incoming-transfer' };
      case 'failed':
        return { ...base, state: 'rest', label: 'Not received', sticky: false, target: '#incoming-transfer' };
    }
  }

  function fromOutgoing(t: OutgoingTransfer): Note {
    const progress = outgoingProgress(t);
    const many = t.files.length > 1;
    const base = { key: `${t.transferId}:${t.status}`, name: progress.file.name, target: '#outgoing-transfer' };
    const fraction = progress.overallSize > 0 ? progress.overallDone / progress.overallSize : 1;
    switch (t.status) {
      case 'awaiting-accept':
        return {
          ...base,
          name: batchName(t.files.length, progress.file.name),
          state: 'busy',
          label: 'Waiting to accept',
          progress: 0,
          sticky: true,
        };
      case 'sending':
        return {
          ...base,
          state: 'busy',
          label: many ? `Sending ${progress.index + 1} of ${t.files.length}` : 'Sending',
          progress: fraction,
          sticky: true,
        };
      case 'delivered':
        return { ...base, name: batchName(t.files.length, progress.file.name), state: 'done', label: 'Sent', sticky: false };
      case 'declined':
        return { ...base, state: 'rest', label: 'Declined', sticky: false };
      case 'cancelled':
        return { ...base, state: 'rest', label: 'Cancelled', sticky: false };
      default:
        return { ...base, state: 'rest', label: 'Not sent', sticky: false };
    }
  }

  // When each note first appeared: the newest finished one wins.
  const firstSeen = new Map<string, number>();
  const stamp = (n: Note) => {
    if (!firstSeen.has(n.key)) firstSeen.set(n.key, performance.now());
    return n;
  };

  /** What deserves the island right now, if anything. */
  const current = $derived.by((): Note | null => {
    const notes = [app.incoming && fromIncoming(app.incoming), app.outgoing && fromOutgoing(app.outgoing)]
      .filter((n): n is Note => n !== null)
      .map(stamp);
    const active = notes.find((n) => n.sticky);
    if (active) return active;
    return notes.sort((a, b) => firstSeen.get(b.key)! - firstSeen.get(a.key)!)[0] ?? null;
  });

  // Each layer keeps its last text, so the one fading out doesn't change
  // its words mid-fade ("Sending" doesn't turn into "Sent" as it leaves).
  let layers = $state<Record<IslandState, { label: string; name: string }>>({
    rest: { label: '', name: '' },
    busy: { label: '', name: '' },
    done: { label: '', name: '' },
  });
  let shown = $state<Note | null>(null);
  let visible = $state(false);
  const dismissed = new Set<string>();

  function show(note: Note) {
    layers[note.state] = { label: note.label, name: note.name };
    shown = note;
    visible = true;
  }

  function hide() {
    if (shown) dismissed.add(shown.key);
    visible = false;
  }

  $effect(() => {
    const note = current && !dismissed.has(current.key) ? current : null;
    const previous = untrack(() => shown);
    let timer: ReturnType<typeof setTimeout> | undefined;

    if (note) {
      untrack(() => show(note));
      if (!note.sticky) timer = setTimeout(hide, note.state === 'done' ? DONE_MS : REST_MS);
    } else if (previous && previous.state === 'busy' && untrack(() => visible) && !app.outgoing && !app.incoming) {
      // The transfer vanished mid-way: the connection dropped or someone left.
      untrack(() => show({ ...previous, key: `${previous.key}:lost`, state: 'rest', label: 'Interrupted', sticky: false }));
      timer = setTimeout(hide, REST_MS);
    } else {
      untrack(() => (visible = false));
    }
    return () => clearTimeout(timer);
  });

  function reveal() {
    if (!shown) return;
    const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.querySelector(shown.target)?.scrollIntoView({ block: 'nearest', behavior: smooth ? 'smooth' : 'auto' });
    if (shown.target === '#received') {
      // A received file: put the keyboard on its Save button.
      document.querySelector<HTMLElement>('#received li:first-child [data-action="save"]')?.focus({ preventScroll: true });
    }
    if (!shown.sticky) hide();
  }
</script>

<div class="dock" class:visible inert={!visible}>
  <StatusIsland
    id="transfer-island"
    state={shown?.state ?? 'rest'}
    progress={shown?.state === 'busy' ? shown.progress : undefined}
    onclick={reveal}
  >
    {#snippet rest()}{layers.rest.label}{" "}<small>{layers.rest.name}</small>{/snippet}
    {#snippet busy()}{layers.busy.label}{" "}<small>{layers.busy.name}</small>{/snippet}
    {#snippet done()}{layers.done.label}{" "}<small>{layers.done.name}</small>{/snippet}
  </StatusIsland>
</div>

<style>
  /* Hangs from the top edge; slides up out of sight when there's nothing to say. */
  .dock {
    --dh-accent: var(--accent);
    --dh-on-accent: var(--accent-text);
    --dh-fg: var(--text);
    --dh-bg: var(--bg);
    --dh-muted: var(--muted);
    --dh-faint: var(--muted);
    --dh-well: var(--border);
    --dh-raised: var(--surface);
    --dh-edge: var(--border);
    position: fixed;
    top: max(0.75rem, env(safe-area-inset-top));
    left: 0;
    right: 0;
    z-index: 10;
    display: flex;
    justify-content: center;
    pointer-events: none;
    opacity: 0;
    transform: translateY(calc(-100% - 1rem));
    transition:
      transform 420ms var(--ease-out),
      opacity 240ms var(--ease-out);
  }
  .dock.visible {
    opacity: 1;
    transform: none;
  }
  .dock :global(.dh-island) {
    pointer-events: auto;
  }
  /* Long names shrink with an ellipsis instead of stretching the pill off screen. */
  .dock :global(.dh-island small) {
    display: block;
    max-width: min(14em, 42vw);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  @media (prefers-reduced-motion: reduce) {
    .dock {
      transform: none;
    }
  }
</style>
