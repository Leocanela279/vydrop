<script lang="ts">
  let { value, max, label }: { value: number; max: number; label: string } = $props();

  const fraction = $derived(max > 0 ? Math.min(1, value / max) : 1);
</script>

<div
  class="track"
  role="progressbar"
  aria-label={label}
  aria-valuemin={0}
  aria-valuemax={100}
  aria-valuenow={Math.round(fraction * 100)}
>
  <!-- transform, not width: no layout work on every update -->
  <div class="fill" style:transform="scaleX({fraction})"></div>
</div>

<style>
  .track {
    height: 6px;
    border-radius: 999px;
    background: var(--border);
    overflow: hidden;
  }
  .fill {
    height: 100%;
    background: var(--accent);
    transform-origin: left center;
    /* Updates arrive every ~100ms: linear glides between them. */
    transition: transform 120ms linear;
  }
</style>
