<script lang="ts"></script>

<span class="spinner" aria-hidden="true"></span>

<style>
  .spinner {
    width: 1rem;
    height: 1rem;
    flex: none;
    border: 2px solid var(--border);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: spin 600ms linear infinite;
  }
  @keyframes spin {
    to { transform: rotate(360deg); }
  }
  @media (prefers-reduced-motion: reduce) {
    .spinner { animation-duration: 2s; }
  }
</style>
