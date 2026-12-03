<script lang="ts">
  // "Progress bar" from designs.here, ported from React. Class names and CSS
  // are kept as given; colours come from --dh-* variables set by the parent.
  import './progress-bar.css';

  let { label, value }: { label: string; value: number } = $props();

  const percent = $derived(Math.max(0, Math.min(100, Math.round(value))));
</script>

<div class="dh-progress">
  <div class="dh-progress-head">
    <!-- Keyed so a new label ("Sending" → "Delivered") fades in instead of snapping. -->
    {#key label}<span class="label">{label}</span>{/key}
    <span>{percent}%</span>
  </div>
  <div
    class="dh-progress-track"
    role="progressbar"
    aria-label={label}
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={percent}
  >
    <!-- style: sets the width through CSSOM, which the page's CSP allows. -->
    <i style:width="{percent}%"></i>
  </div>
</div>

<style>
  .label {
    transition:
      opacity 200ms var(--ease-out),
      filter 200ms var(--ease-out);
  }
  @starting-style {
    .label {
      opacity: 0;
      filter: blur(2px);
    }
  }
</style>
