import { useCallback, useEffect, useState } from 'react';
import type { RefCallback } from 'react';

/** Landscape Overview layout threshold, matching the FIT-1 spec. */
export const OVERVIEW_LANDSCAPE_MIN_WIDTH = 1100;
const MIN_FIT_HEIGHT = 0;

/**
 * Sizes the Overview root to the space AppShell leaves between the top bar, the
 * banners above the screen, the main padding and the bottom nav. AppShell does not
 * expose height variables, so the remaining viewport height is measured here and
 * published as `--overview-height`; a ResizeObserver keeps it current when the
 * Chrome bar appears/disappears, the demo banner wraps or the orientation changes.
 */
export function useOverviewFit<T extends HTMLElement>(): {
  rootRef: RefCallback<T>;
  landscape: boolean;
} {
  const [root, setRoot] = useState<T | null>(null);
  const rootRef = useCallback<RefCallback<T>>((node) => setRoot(node), []);
  const [landscape, setLandscape] = useState(true);

  useEffect(() => {
    if (!root) return;

    const measure = (): void => {
      const main = root.parentElement;
      const layoutViewport = document.documentElement.clientHeight || window.innerHeight;
      // Chrome's collapsing bar shrinks the visual viewport before the layout one.
      const visualViewport = window.visualViewport?.height;
      const viewport = visualViewport && visualViewport > 0
        ? Math.min(layoutViewport, visualViewport)
        : layoutViewport;
      const rect = root.getBoundingClientRect();
      const mainStyles = main ? window.getComputedStyle(main) : null;
      const bottomPadding = mainStyles ? Number.parseFloat(mainStyles.paddingBottom) || 0 : 0;
      const shell = main?.parentElement ?? null;
      const nav = shell ? shell.querySelector<HTMLElement>('.shell-nav') : null;
      const navVisible = Boolean(nav && nav.getClientRects().length > 0);
      const navHeight = nav && navVisible ? nav.getBoundingClientRect().height : 0;
      const available = Math.max(
        MIN_FIT_HEIGHT,
        Math.floor(viewport - rect.top - bottomPadding - navHeight),
      );
      const value = `${available}px`;
      if (root.dataset.fitHeight !== value) {
        root.dataset.fitHeight = value;
        root.style.setProperty('--overview-height', value);
      }
      // Same breakpoint as the landscape media query: the CSS viewport width.
      setLandscape(window.innerWidth >= OVERVIEW_LANDSCAPE_MIN_WIDTH);
    };

    // An Overview visit always starts at the top; there is no page scrolling here.
    if (window.scrollY !== 0) window.scrollTo(0, 0);
    measure();
    window.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('resize', measure);
    // Observe the banners above the screen (demo/reconnect notices change the
    // available height); observing the root itself would feed its own resize back.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    const main = root.parentElement;
    const banners = main?.querySelector<HTMLElement>('.shell-banners');
    observer?.observe(banners ?? main ?? root);

    return () => {
      window.removeEventListener('resize', measure);
      window.visualViewport?.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [root]);

  return { rootRef, landscape };
}
