<script lang="ts">
  import type { Vydrop } from '../lib/vydrop.svelte';
  import { formatBytes } from '../lib/files';

  let { app }: { app: Vydrop } = $props();

  let input: HTMLInputElement;
  let dragDepth = $state(0);

  const ready = $derived(app.remoteMaxFileSize !== null);
  const disabled = $derived(!ready || app.transferActive);
  const hint = $derived(!ready ? 'Getting ready…' : `Up to ${formatBytes(app.remoteMaxFileSize!)} each`);

  function hasDirectory(items?: DataTransferItemList): boolean {
    if (!items) return false;
    for (const item of items) {
      if (item.webkitGetAsEntry?.()?.isDirectory) return true;
    }
    return false;
  }

  function send(files: FileList | null | undefined, items?: DataTransferItemList) {
    if (disabled || !files || files.length === 0) return;
    if (hasDirectory(items)) {
      app.notice = "Folders can't be sent yet. Choose files only.";
      return;
    }
    void app.sendFiles([...files]);
  }

  function onChange() {
    send(input.files);
    input.value = ''; // so choosing the same file again still fires change
  }

  function onDragEnter(event: DragEvent) {
    event.preventDefault();
    dragDepth++;
  }
  function onDragOver(event: DragEvent) {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
  }
  function onDragLeave() {
    dragDepth = Math.max(0, dragDepth - 1);
  }
  function onDrop(event: DragEvent) {
    event.preventDefault();
    dragDepth = 0;
    send(event.dataTransfer?.files, event.dataTransfer?.items);
  }

  // A file dropped anywhere else would make the browser open it and leave
  // the page, dropping the connection.
  $effect(() => {
    const block = (event: DragEvent) => event.preventDefault();
    window.addEventListener('dragover', block);
    window.addEventListener('drop', block);
    return () => {
      window.removeEventListener('dragover', block);
      window.removeEventListener('drop', block);
    };
  });
</script>

<label
  id="send-zone"
  class="dropzone"
  class:dragging={dragDepth > 0 && !disabled}
  class:disabled
  ondragenter={onDragEnter}
  ondragover={onDragOver}
  ondragleave={onDragLeave}
  ondrop={onDrop}
>
  <input id="send-input" class="visually-hidden" type="file" multiple {disabled} bind:this={input} onchange={onChange} />
  <span class="icon" aria-hidden="true">
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 15V4" />
      <path d="m7 8.5 5-4.5 5 4.5" />
      <path d="M4.5 14.5v3a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3" />
    </svg>
  </span>
  <!-- Looks like a button; the whole zone is the click target (it's a label). -->
  <span class="choose">{dragDepth > 0 && !disabled ? 'Drop to send' : 'Choose files'}</span>
  <span class="or">or drop them here</span>
  <span class="hint">{hint}</span>
</label>

<style>
  /* A bold, solid zone. --drop is its colour: set it to #dc2f2f for red. */
  .dropzone {
    --drop: var(--accent);
    --on-drop: var(--accent-text);
    position: relative;
    display: grid;
    justify-items: center;
    gap: 0.35rem;
    padding: 1.6rem 1rem 1.4rem;
    border-radius: 14px;
    background: var(--drop);
    color: var(--on-drop);
    text-align: center;
    cursor: pointer;
    box-shadow:
      inset 0 1px 0 rgb(255 255 255 / 0.18),
      0 1px 2px color-mix(in srgb, var(--drop) 30%, transparent),
      0 8px 20px -10px color-mix(in srgb, var(--drop) 70%, transparent);
    transition:
      background-color 180ms ease,
      transform 160ms var(--ease-out);
  }
  /* Drag-over: an inset dashed ring appears and the colour deepens. */
  .dropzone::after {
    content: '';
    position: absolute;
    inset: 6px;
    border: 1.5px dashed color-mix(in srgb, var(--on-drop) 55%, transparent);
    border-radius: 10px;
    opacity: 0;
    transform: scale(1.02);
    transition:
      opacity 180ms var(--ease-out),
      transform 180ms var(--ease-out);
    pointer-events: none;
  }
  .dropzone.dragging {
    background: color-mix(in srgb, var(--drop) 82%, #000);
  }
  .dropzone.dragging::after {
    opacity: 1;
    transform: none;
  }
  .dropzone:active:not(.disabled) {
    transform: scale(0.99);
  }
  .dropzone:focus-within {
    outline: 2px solid var(--drop);
    outline-offset: 3px;
  }
  .dropzone:focus-within:not(:has(:focus-visible)) {
    outline: none;
  }
  .dropzone.disabled {
    cursor: not-allowed;
    opacity: 0.55;
  }

  .icon {
    display: grid;
    place-items: center;
    width: 2.6rem;
    height: 2.6rem;
    margin-bottom: 0.35rem;
    border-radius: 50%;
    background: color-mix(in srgb, var(--on-drop) 16%, transparent);
    transition: transform 220ms var(--ease-out);
  }
  .dragging .icon {
    transform: translateY(-3px);
  }

  .choose {
    padding: 0.55rem 1.1rem;
    border-radius: 999px;
    background: var(--on-drop);
    color: var(--drop);
    font-weight: 700;
    transition: transform 160ms var(--ease-out);
  }
  .dropzone:active:not(.disabled) .choose {
    transform: scale(0.97);
  }
  .or {
    font-size: 0.875rem;
    opacity: 0.9;
    transition: opacity 150ms ease;
  }
  /* "Drop to send" already says it. */
  .dragging .or {
    opacity: 0;
  }
  .hint {
    font-size: 0.78rem;
    opacity: 0.72;
  }

  @media (hover: hover) and (pointer: fine) {
    .dropzone:not(.disabled):hover {
      background: color-mix(in srgb, var(--drop) 90%, #000);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .dropzone:active:not(.disabled),
    .dropzone:active:not(.disabled) .choose,
    .dragging .icon,
    .dropzone::after {
      transform: none;
    }
  }
</style>
