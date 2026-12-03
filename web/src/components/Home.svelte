<script lang="ts">
  import type { Vydrop } from '../lib/vydrop.svelte';
  import { CODE_ALPHABET, CODE_LENGTH } from '../lib/protocol';
  import { focus } from '../lib/focus';

  let { app }: { app: Vydrop } = $props();
  let code = $state('');

  // Codes never contain O, 0, I, L or 1, so anything outside the alphabet is noise.
  const clean = (text: string) =>
    [...text.toUpperCase()].filter((c) => CODE_ALPHABET.includes(c)).join('').slice(0, CODE_LENGTH);

  function onInput() {
    code = clean(code);
    app.homeError = null;
  }

  // People paste whatever they were sent: a bare code or the whole link.
  function onPaste(event: ClipboardEvent) {
    const text = event.clipboardData?.getData('text') ?? '';
    const fromLink = text.match(/\/r\/([A-Za-z0-9]{6})(?:[/?#\s]|$)/);
    if (!fromLink && text.trim().length <= CODE_LENGTH) return; // let the browser paste it
    event.preventDefault();
    code = clean(fromLink ? fromLink[1]! : text);
    app.homeError = null;
  }

  function onSubmit(event: SubmitEvent) {
    event.preventDefault();
    app.joinRoom(code);
  }
</script>

<section id="screen-home" class="card" tabindex="-1" use:focus>
  <button
    id="create-btn"
    class="btn primary"
    type="button"
    aria-busy={app.pending}
    onclick={() => app.createRoom()}
  >
    Create a room
  </button>
  <div class="divider"><span>or join one</span></div>
  <form class="join" onsubmit={onSubmit}>
    <label for="join-code" class="visually-hidden">Room code</label>
    <input
      id="join-code"
      class="code-input"
      maxlength={CODE_LENGTH}
      required
      autocomplete="off"
      autocapitalize="characters"
      spellcheck="false"
      enterkeyhint="go"
      placeholder="CODE"
      aria-describedby="home-error"
      bind:value={code}
      oninput={onInput}
      onpaste={onPaste}
    />
    <button class="btn" type="submit" aria-busy={app.pending}>Join</button>
  </form>
  {#if app.homeError}
    <p id="home-error" class="error" role="alert">{app.homeError}</p>
  {/if}
</section>

<style>
  .divider {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    color: var(--muted);
    font-size: 0.875rem;
  }
  .divider::before,
  .divider::after {
    content: '';
    flex: 1;
    border-top: 1px solid var(--border);
  }
  .join {
    display: flex;
    gap: 0.5rem;
  }
  .code-input {
    flex: 1;
    font-family: var(--mono);
    font-size: 1.125rem; /* ≥16px: iOS won't zoom on focus */
    letter-spacing: 0.2em;
    text-transform: uppercase;
  }
</style>
