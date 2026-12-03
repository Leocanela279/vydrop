<script lang="ts">
  import type { Vydrop } from '../lib/vydrop.svelte';
  import type { IncomingTransfer, OutgoingTransfer } from '../lib/transfer';
  import { formatBytes } from '../lib/files';
  import { focus } from '../lib/focus';
  import IncomingOffer from './IncomingOffer.svelte';
  import SendPanel from './SendPanel.svelte';
  import TransferStatus from './TransferStatus.svelte';

  let { app }: { app: Vydrop } = $props();

  type View = { tone: 'waiting' | 'progress' | 'success' | 'error'; message: string };

  function outgoingView(t: OutgoingTransfer, limit: number | null): View {
    switch (t.status) {
      case 'awaiting-accept':
        return { tone: 'waiting', message: 'Waiting for the other device to accept…' };
      case 'sending':
        return { tone: 'progress', message: 'Sending' };
      case 'delivered':
        return { tone: 'success', message: 'Delivered' };
      case 'declined':
        return { tone: 'error', message: 'The other device declined the file.' };
      case 'too_large':
        return {
          tone: 'error',
          message: limit ? `Too large: the other device accepts up to ${formatBytes(limit)}.` : 'Too large for the other device.',
        };
      case 'busy':
        return { tone: 'error', message: 'The other device is busy with another transfer. Try again in a moment.' };
      case 'failed':
        return { tone: 'error', message: 'Sending failed.' };
    }
  }

  function incomingView(t: IncomingTransfer): View {
    switch (t.status) {
      case 'receiving':
        return { tone: 'progress', message: 'Receiving' };
      case 'failed':
        return { tone: 'error', message: 'Receiving failed.' };
      default:
        return { tone: 'waiting', message: '' };
    }
  }
</script>

<section id="screen-connected" class="card" tabindex="-1" use:focus>
  <div>
    <p class="connected"><span class="dot" aria-hidden="true"></span>Connected</p>
    <p id="connection-path" class="muted small">{app.connectionPath}</p>
  </div>

  {#if app.incoming?.status === 'offered'}
    <IncomingOffer {app} />
  {:else if app.incoming && app.incoming.status !== 'done'}
    {@const view = incomingView(app.incoming)}
    {#key app.incoming.transferId}
      <TransferStatus
        id="incoming-transfer"
        name={app.incoming.file.name}
        size={app.incoming.file.size}
        done={app.incoming.received}
        tone={view.tone}
        message={view.message}
        ondismiss={() => app.dismissIncoming()}
      />
    {/key}
  {/if}

  {#if app.outgoing}
    {@const view = outgoingView(app.outgoing, app.remoteMaxFileSize)}
    {#key app.outgoing.transferId}
      <TransferStatus
        id="outgoing-transfer"
        name={app.outgoing.file.name}
        size={app.outgoing.file.size}
        done={app.outgoing.sent}
        tone={view.tone}
        message={view.message}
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
  <button class="btn ghost" type="button" data-action="leave" onclick={() => app.leaveRoom()}>Leave room</button>
</section>

<style>
  .connected {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin: 0;
    font-weight: 600;
    font-size: 1.125rem;
  }
  .dot {
    width: 0.6rem;
    height: 0.6rem;
    border-radius: 50%;
    background: var(--success);
  }
  #connection-path {
    margin-top: 0.125rem;
  }
  #connection-path:empty {
    display: none;
  }
  .notice {
    margin: 0;
    color: var(--text);
  }
</style>
