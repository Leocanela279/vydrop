<script lang="ts">
  import { focus } from '../lib/focus';

  let { message, onrestart }: { message: string; onrestart: () => void } = $props();
</script>

<section id="screen-error" class="card" tabindex="-1" use:focus>
  <p id="error-message" class="error" role="alert">{message}</p>
  <button class="btn" type="button" data-action="restart" onclick={onrestart}>Start over</button>
</section>
