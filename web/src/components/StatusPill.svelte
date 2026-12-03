<script lang="ts" module>
  export type PillState = 'live' | 'wait' | 'down' | 'off';
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';

  let { state = 'live', id, children }: { state?: PillState; id?: string; children: Snippet } = $props();
</script>

<!--
  live: steady dot with a ring that ripples out, like a signal.
  wait: the dot breathes.
  down: solid, still: nothing is happening.
  off:  hollow: present, but switched off.
-->
<span class="pill" data-state={state} {id}>
  <span class="dot" aria-hidden="true"></span>
  <span class="label">{@render children()}</span>
</span>

<style>
  .pill {
    --tone: var(--success);
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    max-width: 100%;
    padding: 0.3rem 0.75rem 0.3rem 0.65rem;
    border: 1px solid color-mix(in srgb, var(--tone) 28%, var(--border));
    border-radius: 999px;
    background: color-mix(in srgb, var(--tone) 8%, var(--surface));
    color: var(--text);
    font-size: 0.875rem;
    font-weight: 500;
    line-height: 1.3;
    /* State changes recolour smoothly instead of snapping. */
    transition:
      border-color 200ms ease,
      background-color 200ms ease;
  }
  .pill[data-state='wait'] { --tone: var(--warn); }
  .pill[data-state='down'] { --tone: var(--danger); }
  .pill[data-state='off'] {
    --tone: var(--muted);
    color: var(--muted);
  }

  .label {
    min-width: 0;
  }

  .dot {
    position: relative;
    flex: none;
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 50%;
    background: var(--tone);
    transition: background-color 200ms ease;
  }
  .pill[data-state='off'] .dot {
    background: transparent;
    box-shadow: inset 0 0 0 1.5px var(--tone);
  }

  /* live: a ring leaves the dot and fades, every 2.4s. Transform + opacity only. */
  .pill[data-state='live'] .dot::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: 50%;
    background: var(--tone);
    animation: ripple 2.4s cubic-bezier(0.23, 1, 0.32, 1) infinite;
  }
  @keyframes ripple {
    0% { transform: scale(1); opacity: 0.45; }
    70%, 100% { transform: scale(2.8); opacity: 0; }
  }

  /* wait: a slow breath. */
  .pill[data-state='wait'] .dot {
    animation: breathe 1.4s ease-in-out infinite alternate;
  }
  @keyframes breathe {
    from { opacity: 1; }
    to { opacity: 0.3; }
  }

  @media (prefers-reduced-motion: reduce) {
    .pill[data-state='live'] .dot::after { animation: none; opacity: 0; }
    /* An opacity fade isn't motion: keep it, slower. */
    .pill[data-state='wait'] .dot { animation-duration: 2.4s; }
  }
</style>
