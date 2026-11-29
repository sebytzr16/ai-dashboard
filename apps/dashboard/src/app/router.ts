import { useEffect, useState } from 'react';

export const ROUTES = ['/overview', '/performance', '/workflow', '/timeline', '/settings', '/pair'] as const;

/** The pairing screen is reached from the host QR code and renders without the app shell. */
export function isPairingPath(path: string): boolean {
  return path === '/pair';
}

/**
 * The boot module must not open the live stream before a device token exists:
 * gate `startStream()` with this helper so `/pair` renders without a WebSocket.
 */
export function shouldStartStream(path: string): boolean {
  return !isPairingPath(path);
}

export function readPath(): string {
  const path = window.location.pathname.replace(/\/+$/, '');
  return path || '/overview';
}

/** History-based navigation; no router dependency. */
export function navigate(path: string): void {
  if (path === readPath()) return;
  window.history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo({ top: 0 });
}

export function useCurrentPath(): string {
  const [path, setPath] = useState(readPath);
  useEffect(() => {
    const sync = () => setPath(readPath());
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  return path;
}

/** Agent detail routes are the only parameterized paths today. */
export function agentIdFromPath(path: string): string | null {
  const match = /^\/agents\/([^/]+)$/.exec(path);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}
