<script lang="ts">
  import Spinner from './Spinner.svelte';
  import { focus } from '../lib/focus';

  let {
    id,
    text,
    onleave,
    deferred = false,
  }: { id: string; text: string; onleave?: () => void; deferred?: boolean } = $props();
</script>

<section {id} class="card" class:deferred tabindex="-1" use:focus>
  <p class="status"><Spinner />{text}</p>
  {#if onleave}
    <button class="btn ghost" type="button" data-action="leave" onclick={onleave}>Leave room</button>
  {/if}
</section>
