<script lang="ts">
  import { onMount } from 'svelte';
  import { Vydrop } from './lib/vydrop.svelte';
  import Home from './components/Home.svelte';
  import Waiting from './components/Waiting.svelte';
  import Status from './components/Status.svelte';
  import Connected from './components/Connected.svelte';
  import ErrorScreen from './components/ErrorScreen.svelte';
  import ReceivedList from './components/ReceivedList.svelte';
  import DotField from './components/DotField.svelte';
  import TransferIsland from './components/TransferIsland.svelte';

  const app = new Vydrop();
  onMount(() => {
    app.start();
  });
</script>

<DotField active={app.transferActive} />
<TransferIsland {app} />

<main class="app">
  <header class="brand">
    <h1>vydrop</h1>
    <p class="tagline">Send files straight to another device. Nothing is uploaded.</p>
  </header>

  {#if app.screen === 'loading'}
    <Status id="screen-loading" text="Connecting to server…" deferred />
  {:else if app.screen === 'home'}
    <Home {app} />
  {:else if app.screen === 'waiting'}
    <Waiting {app} />
  {:else if app.screen === 'connecting'}
    <Status id="screen-connecting" text="Connecting to the other device…" onleave={() => app.leaveRoom()} />
  {:else if app.screen === 'connected'}
    <Connected {app} />
  {:else}
    <ErrorScreen message={app.errorMessage} onrestart={() => app.restart()} />
  {/if}

  {#if app.received.length > 0}
    <ReceivedList {app} />
  {/if}
</main>
