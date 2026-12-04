<script lang="ts">
  // A square tile for a file: an image thumbnail when we have the bytes and
  // they look like a picture, otherwise a badge with the file's extension.
  //
  // Safety (SPEC.md §4): thumbnails are only ever <img> elements on blob:
  // URLs. Images can't run script, and the CSP allows img-src blob:.
  // Received files stay application/octet-stream; <img> decodes by content.
  import { MIB } from '../lib/files';

  let {
    name,
    file = null,
    size = '2.75rem',
    quiet = false,
  }: { name: string; file?: File | null; size?: string; quiet?: boolean } = $props();

  // Don't decode huge files just for a 44px preview.
  const MAX_PREVIEW_BYTES = 25 * MIB;
  const IMAGE = /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i;

  const extension = $derived.by(() => {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 ? name.slice(dot + 1) : '';
    return ext && ext.length <= 4 ? ext.toUpperCase() : 'FILE';
  });

  let url = $state<string | null>(null);
  let broken = $state(false);

  $effect(() => {
    broken = false;
    if (!file || file.size > MAX_PREVIEW_BYTES || !IMAGE.test(name)) {
      url = null;
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    url = objectUrl;
    return () => URL.revokeObjectURL(objectUrl);
  });
</script>

<span class="tile" class:quiet style:--tile-size={size} aria-hidden="true">
  {#if url && !broken}
    <img src={url} alt="" decoding="async" onerror={() => (broken = true)} />
  {:else}
    <span class="ext" class:long={extension.length > 3}>{extension}</span>
  {/if}
</span>

<style>
  .tile {
    position: relative;
    display: grid;
    place-items: center;
    flex: none;
    width: var(--tile-size);
    height: var(--tile-size);
    overflow: hidden;
    border-radius: 10px;
    background: color-mix(in srgb, var(--accent) 12%, var(--surface));
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 18%, var(--border));
  }
  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    /* Fade in once decoded, instead of popping. */
    animation: appear 200ms var(--ease-out);
  }
  @keyframes appear {
    from { opacity: 0; }
  }
  .ext {
    color: var(--accent);
    font-family: var(--mono);
    font-size: 0.72rem;
    font-weight: 700;
    letter-spacing: 0.02em;
  }
  .ext.long {
    font-size: 0.62rem;
  }
  /* In a list: no filled chip, just a hairline so the row stays typographic. */
  .quiet {
    background: transparent;
    box-shadow: inset 0 0 0 1px var(--border);
    border-radius: 8px;
  }
  .quiet .ext {
    color: var(--muted);
    font-weight: 600;
  }
</style>
