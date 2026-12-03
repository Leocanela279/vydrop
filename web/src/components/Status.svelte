<script lang="ts">
  import StatusPill from './StatusPill.svelte';
  import { focus } from '../lib/focus';

  let {
    id,
    text,
    onleave,
    deferred = false,
  }: { id: string; text: string; onleave?: () => void; deferred?: boolean } = $props();
</script>

<section {id} class="card" class:deferred tabindex="-1" use:focus>
  <p class="presence" role="status"><StatusPill state="wait">{text}</StatusPill></p>
  {#if onleave}
    <button class="btn ghost" type="button" data-action="leave" onclick={onleave}>Leave room</button>
  {/if}
</section>

<style>
  .presence {
    margin: 0;
  }
</style>
