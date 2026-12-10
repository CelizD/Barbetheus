'use client';

import { useEffect } from 'react';

/**
 * Registers the BARBETHEUS PWA Service Worker (/sw.js) in supported browsers.
 * Never stores tokens or PII in caches or browser storage.
 */
export function PwaRegistrar() {
  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
      return;
    }
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Non-fatal in environments where service workers are disabled
    });
  }, []);

  return null;
}
