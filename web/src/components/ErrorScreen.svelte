<script lang="ts">
  import { focus } from '../lib/focus';
  import StatusPill from './StatusPill.svelte';

  let { message, onrestart }: { message: string; onrestart: () => void } = $props();
</script>

<section id="screen-error" class="card" tabindex="-1" use:focus>
  <div class="head">
    <StatusPill state="down">Not connected</StatusPill>
    <p id="error-message" role="alert">{message}</p>
  </div>
  <button class="btn" type="button" data-action="restart" onclick={onrestart}>Start over</button>
</section>

<style>
  .head {
    display: grid;
    justify-items: start;
    gap: 0.6rem;
  }
  #error-message {
    margin: 0;
    text-wrap: pretty;
  }
</style>
