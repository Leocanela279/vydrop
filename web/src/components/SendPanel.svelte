<script lang="ts">
  import type { Vydrop } from '../lib/vydrop.svelte';
  import { formatBytes } from '../lib/files';

  let { app }: { app: Vydrop } = $props();

  let input: HTMLInputElement;
  let dragDepth = $state(0);

  const ready = $derived(app.remoteMaxFileSize !== null);
  const disabled = $derived(!ready || app.transferActive);
  const hint = $derived(
    !ready ? 'Getting ready…' : `One file at a time, up to ${formatBytes(app.remoteMaxFileSize!)}`,
  );

  function send(files: FileList | null | undefined, items?: DataTransferItemList) {
    if (disabled || !files || files.length === 0) return;
    if (files.length > 1) {
      app.notice = 'One file at a time for now.';
      return;
    }
    if (items?.[0]?.webkitGetAsEntry?.()?.isDirectory) {
      app.notice = "Folders can't be sent yet. Choose a single file.";
      return;
    }
    void app.sendFile(files[0]!);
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
  <input id="send-input" class="visually-hidden" type="file" {disabled} bind:this={input} onchange={onChange} />
  <span class="title">{dragDepth > 0 && !disabled ? 'Drop to send' : 'Choose a file or drop it here'}</span>
  <span class="hint">{hint}</span>
</label>

<style>
  .dropzone {
    display: grid;
    gap: 0.25rem;
    justify-items: center;
    text-align: center;
    padding: 1.75rem 1rem;
    border: 2px dashed var(--border);
    border-radius: var(--radius);
    cursor: pointer;
    transition:
      border-color 150ms ease,
      background-color 150ms ease,
      transform 160ms var(--ease-out);
  }
  .dropzone:active:not(.disabled) {
    transform: scale(0.99);
  }
  .dropzone:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .dropzone:focus-within:not(:has(:focus-visible)) {
    outline: none;
  }
  .dropzone.dragging {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 6%, transparent);
  }
  .dropzone.disabled {
    cursor: not-allowed;
    opacity: 0.55;
  }
  @media (hover: hover) and (pointer: fine) {
    .dropzone:not(.disabled):hover {
      border-color: color-mix(in srgb, var(--accent) 50%, var(--border));
    }
  }
  .title {
    font-weight: 600;
  }
  .hint {
    font-size: 0.875rem;
    color: var(--muted);
  }
  @media (prefers-reduced-motion: reduce) {
    .dropzone:active:not(.disabled) {
      transform: none;
    }
  }
</style>
