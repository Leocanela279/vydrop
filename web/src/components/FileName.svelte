<script lang="ts">
  import { splitFileName } from '../lib/files';

  let { name }: { name: string } = $props();
  const parts = $derived(splitFileName(name));
</script>

<!-- The start shrinks with an ellipsis; the end (with the extension) always
     stays visible, at any width: "IMG_2026-12-0…edit.jpeg". -->
<span class="filename" title={name}><span class="head">{parts.head}</span><span class="tail">{parts.tail}</span></span>

<style>
  .filename {
    display: flex;
    min-width: 0;
    font-weight: 600;
    white-space: nowrap;
  }
  .head {
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 1.5em;
  }
  .tail {
    flex: none;
  }
</style>
