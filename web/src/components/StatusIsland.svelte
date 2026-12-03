<script lang="ts" module>
  export type IslandState = 'rest' | 'busy' | 'done';
</script>

<script lang="ts">
  // "Status island" from designs.here, ported from React. Class names and CSS
  // are kept as given (status-island.css, spinner.css).
  //
  // Differences from the React version:
  // - rest/busy/done are snippets, so they can hold markup (a <small> name).
  // - `progress` (0..1) is optional. When given, the busy fill follows it
  //   instead of running on the `time` timer: transfers report real progress.
  // - No aria-live: the transfer card already announces each status, and two
  //   live regions would read everything twice. The two hidden layers are
  //   aria-hidden, so the button's name is only what is showing.
  import type { Snippet } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import './status-island.css';
  import './spinner.css';

  let {
    state = 'rest',
    rest,
    busy,
    done,
    time = 2600,
    progress,
    ...props
  }: {
    state?: IslandState;
    rest: Snippet;
    busy: Snippet;
    done: Snippet;
    time?: number;
    progress?: number;
  } & Omit<HTMLButtonAttributes, 'children'> = $props();

  let island: HTMLButtonElement;

  // React measured in useLayoutEffect whenever the texts changed. Snippet
  // contents aren't props we can list, so a ResizeObserver refits whenever
  // any layer changes size, plus on every state change.
  $effect(() => {
    const showing = state;
    const fit = () => {
      const part = island.querySelector<HTMLElement>(`[data-for="${showing}"]`);
      if (part) island.style.setProperty('--dh-island-width', part.offsetWidth + 'px');
    };
    fit();
    document.fonts?.ready.then(fit);
    const observer = new ResizeObserver(fit);
    island.querySelectorAll('[data-for]').forEach((part) => observer.observe(part));
    return () => observer.disconnect();
  });
</script>

<button
  bind:this={island}
  class="dh-island"
  type="button"
  data-state={state}
  data-progress={progress === undefined ? undefined : ''}
  style:--dh-island-time="{time}ms"
  style:--dh-island-progress={progress === undefined ? undefined : String(Math.max(0, Math.min(1, progress)))}
  {...props}
>
  <span data-for="rest" aria-hidden={state !== 'rest'}>{@render rest()}</span>
  <span data-for="busy" aria-hidden={state !== 'busy'}>
    <span class="dh-spinner"></span>
    {@render busy()}
  </span>
  <span data-for="done" aria-hidden={state !== 'done'}>
    <i>
      <svg
        viewBox="0 0 16 16"
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M3.500 8.500l3 3 6-7" />
      </svg>
    </i>
    {@render done()}
  </span>
</button>

<style>
  /* Project addition: real progress. Updates arrive every ~100ms, so the
     fill glides between them on the same curve as the progress bar. */
  :global(.dh-island[data-progress][data-state='busy']::before) {
    transform: scaleX(var(--dh-island-progress, 0));
    transition:
      opacity 400ms var(--dh-island-ease),
      transform 320ms cubic-bezier(0.32, 0.72, 0, 1);
  }
</style>
