<script lang="ts">
  import { onMount } from 'svelte';
  import { openUrl } from '@tauri-apps/plugin-opener';
  import '$lib/styles/hljs-themes.css';
  import { isSafeExternalUrl } from '$lib/security/sanitize';

  let { children } = $props();

  onMount(() => {
    function handleGlobalLinkClick(event: MouseEvent) {
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest('a');
      if (!anchor) return;

      const href = (anchor.getAttribute('href') || '').trim();
      if (!href) return;

      // Handle in-page section hash anchors smoothly
      if (href.startsWith('#')) {
        event.preventDefault();
        const elementId = href.substring(1);
        const targetEl = document.getElementById(elementId);
        if (targetEl) {
          targetEl.scrollIntoView({ behavior: 'smooth' });
        }
        return;
      }

      // Never allow untrusted schemes (javascript:, file:, ms-msdt:, data:, etc.)
      event.preventDefault();
      event.stopPropagation();

      if (!isSafeExternalUrl(href)) {
        console.warn('[DokAI Security] Blocked unsafe URL scheme:', href);
        return;
      }

      anchor.setAttribute('target', '_blank');
      anchor.setAttribute('rel', 'noopener noreferrer');

      openUrl(href).catch(() => {
        window.open(href, '_blank', 'noopener,noreferrer');
      });
    }

    window.addEventListener('click', handleGlobalLinkClick, true);
    return () => {
      window.removeEventListener('click', handleGlobalLinkClick, true);
    };
  });
</script>

{@render children()}
