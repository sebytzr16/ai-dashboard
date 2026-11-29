import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

/** Landscape threshold shared with the timeline CSS media query. */
export const TIMELINE_LANDSCAPE_MIN_WIDTH = 1000;
const MIN_FIT_HEIGHT = 320;

/**
 * Publishes the height AppShell leaves for the screen as `--tl-fit-height`.
 * The timeline may scroll in portrait; only the landscape layout pins the page to
 * the viewport so the event list scrolls inside its panel and the side cards stay
 * visible. The page top is measured in document coordinates, so pinning the height
 * cannot feed back into the measurement when the page is scrolled.
 */
export function useTimelineFit<T extends HTMLElement>(enabled: boolean): RefObject<T> {
  const rootRef = useRef<T>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const clear = (): void => { root.style.removeProperty('--tl-fit-height'); };

    const measure = (): void => {
      const landscape = typeof window.matchMedia === 'function'
        ? window.matchMedia(`(orientation: landscape) and (min-width: ${TIMELINE_LANDSCAPE_MIN_WIDTH}px)`).matches
        : window.innerWidth >= TIMELINE_LANDSCAPE_MIN_WIDTH;
      if (!landscape) {
        clear();
        return;
      }

      const main = root.parentElement;
      const layoutHeight = document.documentElement.clientHeight || window.innerHeight;
      // Chrome's collapsing bar shrinks the visual viewport before the layout one.
      const visual = window.visualViewport?.height;
      const viewport = visual && visual > 0 ? Math.min(layoutHeight, visual) : layoutHeight;
      const top = root.getBoundingClientRect().top + window.scrollY;
      const mainStyles = main ? window.getComputedStyle(main) : null;
      const bottomPadding = mainStyles ? Number.parseFloat(mainStyles.paddingBottom) || 0 : 0;
      const shell = main?.parentElement ?? null;
      const nav = shell ? shell.querySelector<HTMLElement>('.shell-nav') : null;
      const navVisible = Boolean(nav && nav.getClientRects().length > 0);
      const navHeight = nav && navVisible ? nav.getBoundingClientRect().height : 0;
      const available = Math.max(MIN_FIT_HEIGHT, Math.floor(viewport - top - bottomPadding - navHeight));
      root.style.setProperty('--tl-fit-height', `${available}px`);
    };

    measure();
    window.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('resize', measure);
    // Banners above the screen change the available height; observing the root
    // itself would feed its own height back into the measurement.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    const main = root.parentElement;
    const banners = main?.querySelector<HTMLElement>('.shell-banners');
    observer?.observe(banners ?? root);

    return () => {
      window.removeEventListener('resize', measure);
      window.visualViewport?.removeEventListener('resize', measure);
      observer?.disconnect();
      clear();
    };
  }, [enabled]);

  return rootRef;
}
