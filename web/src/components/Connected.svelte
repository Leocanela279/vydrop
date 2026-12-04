<script lang="ts">
  import type { Vydrop } from '../lib/vydrop.svelte';
  import {
    canCancel,
    incomingProgress,
    incomingStatusMessage,
    outgoingProgress,
    outgoingStatusMessage,
    positionLabel,
  } from '../lib/transfer';
  import { focus } from '../lib/focus';
  import { requestScreenWakeLock } from '../lib/wakelock';
  import IncomingOffer from './IncomingOffer.svelte';
  import SendPanel from './SendPanel.svelte';
  import TransferStatus from './TransferStatus.svelte';
  import StatusPill from './StatusPill.svelte';

  let { app }: { app: Vydrop } = $props();
  let leaveConfirm = $state(false);

  function askLeave() {
    if (app.transferActive) leaveConfirm = true;
    else app.leaveRoom();
  }

  // Keep the screen on for the transfer. Re-request when the tab becomes visible
  // again, because the browser drops the lock while the page is hidden.
  $effect(() => {
    if (!app.transferActive) return;
    let released = false;
    let sentinel: WakeLockSentinel | null = null;
    const acquire = () => {
      void requestScreenWakeLock().then((lock) => {
        if (!lock) return;
        if (released || !app.transferActive) void lock.release();
        else sentinel = lock;
      });
    };
    acquire();
    const onVisible = () => {
      if (document.visibilityState === 'visible') acquire();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      released = true;
      document.removeEventListener('visibilitychange', onVisible);
      void sentinel?.release();
    };
  });
</script>

<section id="screen-connected" class="card" tabindex="-1" use:focus>
  <div class="presence">
    <div class="pills">
      <StatusPill state="live" id="connected-pill">Connected</StatusPill>
      {#if app.serverLost}<StatusPill state="off">Server offline</StatusPill>{/if}
    </div>
    <p id="connection-path" class="muted small">{app.connectionPath}</p>
  </div>

  {#if app.incoming?.status === 'offered'}
    <IncomingOffer {app} />
  {:else if app.incoming && app.incoming.status !== 'done'}
    {@const view = incomingStatusMessage(app.incoming)}
    {@const progress = incomingProgress(app.incoming)}
    {#key app.incoming.transferId}
      <TransferStatus
        id="incoming-transfer"
        name={progress.file.name}
        size={progress.fileSize}
        done={progress.done}
        overallDone={progress.overallDone}
        overallSize={progress.overallSize}
        position={app.incoming.status === 'receiving' ? positionLabel(progress.index, app.incoming.files.length) : ''}
        tone={view.tone}
        message={view.message}
        oncancel={canCancel(app.incoming) ? () => app.cancelTransfer() : undefined}
        ondismiss={() => app.dismissIncoming()}
      />
    {/key}
  {/if}

  {#if app.outgoing}
    {@const view = outgoingStatusMessage(app.outgoing, app.remoteMaxFileSize)}
    {@const progress = outgoingProgress(app.outgoing)}
    {#key app.outgoing.transferId}
      <TransferStatus
        id="outgoing-transfer"
        name={progress.file.name}
        file={app.outgoingSources[progress.index] ?? null}
        size={progress.fileSize}
        done={progress.done}
        overallDone={progress.overallDone}
        overallSize={progress.overallSize}
        position={app.outgoing.status === 'sending' ? positionLabel(progress.index, app.outgoing.files.length) : ''}
        tone={view.tone}
        message={view.message}
        oncancel={canCancel(app.outgoing) ? () => app.cancelTransfer() : undefined}
        ondismiss={() => app.dismissOutgoing()}
      />
    {/key}
  {/if}

  {#if !app.transferActive}
    <SendPanel {app} />
  {/if}

  {#if app.notice}
    <p id="transfer-notice" class="notice small" role="status">{app.notice}</p>
  {/if}
  {#if app.serverLost}
    <p class="muted small">
      Lost contact with the server. This connection keeps working, but you can't pair new devices until you reload.
    </p>
  {/if}
  {#if leaveConfirm}
    <div id="leave-confirm" class="confirm" role="alertdialog" aria-labelledby="leave-title" tabindex="-1" use:focus>
      <p id="leave-title">A transfer is in progress. Leaving will stop it.</p>
      <div class="actions">
        <button class="btn" type="button" data-action="leave-stay" onclick={() => (leaveConfirm = false)}>Stay</button>
        <button class="btn primary" type="button" data-action="leave-confirm" onclick={() => app.leaveRoom()}>Leave</button>
      </div>
    </div>
  {/if}
  <button class="btn ghost" type="button" data-action="leave" onclick={askLeave}>Leave room</button>
</section>

<style>
  .confirm {
    display: grid;
    gap: 0.75rem;
    padding: 1rem;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--surface);
  }
  .confirm p {
    margin: 0;
  }
  .actions {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.5rem;
  }
  .presence {
    display: grid;
    gap: 0.4rem;
  }
  .pills {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }
  #connection-path:empty {
    display: none;
  }
  .notice {
    margin: 0;
    color: var(--text);
  }
</style>
