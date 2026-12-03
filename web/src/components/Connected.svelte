<script lang="ts">
  import type { Vydrop } from '../lib/vydrop.svelte';
  import { focus } from '../lib/focus';

  let { app }: { app: Vydrop } = $props();
</script>

<section id="screen-connected" class="card" tabindex="-1" use:focus>
  <p class="connected"><span class="dot" aria-hidden="true"></span>Connected</p>
  <p id="connection-path" class="muted">{app.connectionPath}</p>
  <div class="dropzone" aria-disabled="true">Sending files is coming next.</div>
  {#if app.serverLost}
    <p class="muted small">
      Lost contact with the server. This connection keeps working, but you can't pair new devices until you reload.
    </p>
  {/if}
  <button class="btn ghost" type="button" data-action="leave" onclick={() => app.leaveRoom()}>Leave room</button>
</section>

<style>
  .connected {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin: 0;
    font-weight: 600;
    font-size: 1.125rem;
  }
  .dot {
    width: 0.6rem;
    height: 0.6rem;
    border-radius: 50%;
    background: var(--success);
  }
  #connection-path:empty {
    display: none;
  }
  .dropzone {
    border: 2px dashed var(--border);
    border-radius: var(--radius);
    padding: 2rem 1rem;
    text-align: center;
    color: var(--muted);
  }
</style>
