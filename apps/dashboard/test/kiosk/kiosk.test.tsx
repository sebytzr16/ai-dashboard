// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { FullscreenButton } from '../../src/app/AppShell';
import {
  readKeepAwakePreference,
  resetStoredFlagOverridesForTests,
  useWakeLock,
  writeKeepAwakePreference,
} from '../../src/lib/kiosk';
import { SessionCard } from '../../src/screens/settings/cards/SessionCard';
import { settingsFixture } from '../settings/fixtures';

// uPlot reads matchMedia at import time, before any beforeAll stub.
vi.hoisted(() => Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) }));
vi.mock('../../src/screens/settings/api', () => ({
  loadCurrentWorkSession: vi.fn(() => Promise.resolve({ workSession: null })),
  endCurrentWorkSession: vi.fn(),
  updateSettings: vi.fn(),
}));

interface FullscreenState {
  requests: number;
  exits: number;
  element: Element | null;
  options: FullscreenOptions | undefined;
}

function installFullscreen(enabled = true): FullscreenState {
  const state: FullscreenState = { requests: 0, exits: 0, element: null, options: undefined };
  Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, get: () => enabled });
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => state.element });
  Object.defineProperty(document.documentElement, 'requestFullscreen', {
    configurable: true,
    value: async (options?: FullscreenOptions) => {
      state.requests += 1;
      state.options = options;
      state.element = document.documentElement;
      document.dispatchEvent(new Event('fullscreenchange'));
    },
  });
  Object.defineProperty(document, 'exitFullscreen', {
    configurable: true,
    value: async () => {
      state.exits += 1;
      state.element = null;
      document.dispatchEvent(new Event('fullscreenchange'));
    },
  });
  return state;
}

function installMatchMedia(matches: (query: string) => boolean = () => false): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string): MediaQueryList => ({
      matches: matches(query),
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

interface WakeLockMock {
  request: ReturnType<typeof vi.fn>;
  releaseHandlers: (() => void)[];
  sentinel: { release: ReturnType<typeof vi.fn> };
}

function installWakeLock(secure = true): WakeLockMock {
  const releaseHandlers: (() => void)[] = [];
  const sentinel = {
    type: 'screen' as const,
    released: false,
    onrelease: null,
    release: vi.fn(async () => undefined),
    addEventListener: (type: string, listener: () => void): void => {
      if (type === 'release') releaseHandlers.push(listener);
    },
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  };
  const request = vi.fn(async () => sentinel);
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } });
  Object.defineProperty(window, 'isSecureContext', { configurable: true, get: () => secure });
  return { request, releaseHandlers, sentinel };
}

let container: HTMLDivElement;
let root: Root;

beforeAll(() => {
  // React 18 only enables act() when the test environment opts in.
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  Reflect.deleteProperty(navigator, 'wakeLock');
  Reflect.deleteProperty(document, 'fullscreenEnabled');
  Reflect.deleteProperty(document, 'fullscreenElement');
  Reflect.deleteProperty(document.documentElement, 'requestFullscreen');
  Reflect.deleteProperty(document, 'exitFullscreen');
  Object.defineProperty(window, 'isSecureContext', { configurable: true, get: () => false });

  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  window.localStorage.clear();
  // The in-memory fallback map lives in the module, not in storage, so it needs its own reset.
  resetStoredFlagOverridesForTests();
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.restoreAllMocks();
  resetStoredFlagOverridesForTests();
});

async function render(node: ReactElement): Promise<void> {
  await act(async () => {
    root.render(node);
  });
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click();
  });
}

function buttonByLabel(label: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`button[aria-label="${label}"]`);
}

describe('fullscreen toggle', () => {
  it('enters fullscreen, flips its label and stores the choice', async () => {
    const fs = installFullscreen(true);
    installMatchMedia();
    await render(<FullscreenButton />);

    const enter = buttonByLabel('Enter full screen');
    expect(enter).not.toBeNull();
    await click(enter as HTMLElement);

    expect(fs.requests).toBe(1);
    expect(fs.options?.navigationUI).toBe('hide');
    expect(window.localStorage.getItem('aidash.fullscreen')).toBe('1');

    const exit = buttonByLabel('Exit full screen');
    expect(exit).not.toBeNull();
    await click(exit as HTMLElement);

    expect(fs.exits).toBe(1);
    expect(window.localStorage.getItem('aidash.fullscreen')).toBe('0');
    expect(buttonByLabel('Enter full screen')).not.toBeNull();
  });

  it('is hidden when the browser reports no fullscreen support', async () => {
    installFullscreen(false);
    installMatchMedia();
    await render(<FullscreenButton />);
    expect(container.querySelector('button')).toBeNull();
  });

  it('is shown in a standalone app window, which still has a title bar', async () => {
    installFullscreen(true);
    installMatchMedia((query) => query === '(display-mode: standalone)');
    await render(<FullscreenButton />);
    expect(buttonByLabel('Enter full screen')).not.toBeNull();
  });

  it('is hidden when Chrome reports display-mode fullscreen without an element fullscreen', async () => {
    installFullscreen(true);
    installMatchMedia((query) => query === '(display-mode: fullscreen)');
    await render(<FullscreenButton />);
    expect(container.querySelector('button')).toBeNull();
  });

  it('keeps the Exit button while an element is fullscreen even though display-mode reports fullscreen', async () => {
    const fs = installFullscreen(true);
    // Chrome reports display-mode fullscreen only while the element is fullscreen.
    installMatchMedia((query) => query === '(display-mode: fullscreen)' && fs.element !== null);
    fs.element = document.documentElement;
    await render(<FullscreenButton />);

    const exit = buttonByLabel('Exit full screen');
    expect(exit).not.toBeNull();
    await click(exit as HTMLElement);
    expect(fs.exits).toBe(1);
    expect(buttonByLabel('Enter full screen')).not.toBeNull();
  });

  it('re-enters from the stored preference on the first pointerdown only', async () => {
    const fs = installFullscreen(true);
    installMatchMedia();
    window.localStorage.setItem('aidash.fullscreen', '1');
    await render(<FullscreenButton />);
    expect(fs.requests).toBe(0);
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(fs.requests).toBe(1);
    expect(removeSpy).toHaveBeenCalledWith('pointerdown', expect.any(Function), true);

    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(fs.requests).toBe(1);
  });

  it('does not treat the fullscreen button tap as the re-entry gesture', async () => {
    const fs = installFullscreen(true);
    installMatchMedia();
    window.localStorage.setItem('aidash.fullscreen', '1');
    await render(<FullscreenButton />);
    await act(async () => {
      buttonByLabel('Enter full screen')?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(fs.requests).toBe(0);
  });

  it('syncs a fullscreen exit performed outside the toggle to storage', async () => {
    const fs = installFullscreen(true);
    installMatchMedia();
    window.localStorage.setItem('aidash.fullscreen', '1');
    await render(<FullscreenButton />);
    fs.element = document.documentElement;
    document.dispatchEvent(new Event('fullscreenchange'));
    fs.element = null;
    document.dispatchEvent(new Event('fullscreenchange'));
    expect(window.localStorage.getItem('aidash.fullscreen')).toBe('0');
  });

  it('does not re-enter when the stored preference is off', async () => {
    const fs = installFullscreen(true);
    installMatchMedia();
    window.localStorage.setItem('aidash.fullscreen', '0');
    await render(<FullscreenButton />);

    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(fs.requests).toBe(0);
  });

  it('disarms the re-entry gesture when the toggle itself is tapped', async () => {
    const fs = installFullscreen(true);
    installMatchMedia();
    window.localStorage.setItem('aidash.fullscreen', '1');
    await render(<FullscreenButton />);

    await act(async () => {
      buttonByLabel('Enter full screen')?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(fs.requests).toBe(0);
  });

  it('does not re-enter after the user leaves fullscreen with Esc', async () => {
    const fs = installFullscreen(true);
    installMatchMedia();
    window.localStorage.setItem('aidash.fullscreen', '1');
    await render(<FullscreenButton />);

    await click(buttonByLabel('Enter full screen') as HTMLElement);
    expect(fs.requests).toBe(1);
    expect(window.localStorage.getItem('aidash.fullscreen')).toBe('1');

    // Esc: the browser drops the element and emits fullscreenchange.
    fs.element = null;
    await act(async () => {
      document.dispatchEvent(new Event('fullscreenchange'));
    });
    expect(window.localStorage.getItem('aidash.fullscreen')).toBe('0');

    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(fs.requests).toBe(1);
  });
});

function WakeProbe({ enabled }: { enabled: boolean }) {
  const status = useWakeLock(enabled);
  return <output data-available={String(status.available)} data-active={String(status.active)} />;
}

describe('screen wake lock', () => {
  it('requests the lock while visible and re-acquires it after the page becomes visible again', async () => {
    const wake = installWakeLock(true);
    let visibility: DocumentVisibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });

    await render(<WakeProbe enabled />);
    expect(wake.request).toHaveBeenCalledTimes(1);
    expect(wake.request).toHaveBeenCalledWith('screen');
    expect(container.querySelector('output')?.dataset.active).toBe('true');

    visibility = 'hidden';
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      for (const release of wake.releaseHandlers) release();
    });

    visibility = 'visible';
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(wake.request).toHaveBeenCalledTimes(2);
  });

  it('does not request the lock when the preference is off', async () => {
    const wake = installWakeLock(true);
    await render(<WakeProbe enabled={false} />);
    expect(wake.request).not.toHaveBeenCalled();
  });

  it('releases the lock on unmount and when disabled', async () => {
    const wake = installWakeLock(true);
    let visibility: DocumentVisibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    await render(<WakeProbe enabled />);
    const sentinel = await wake.request.mock.results[0]!.value;
    await act(async () => { root.unmount(); });
    expect(sentinel.release).toHaveBeenCalledTimes(1);

    root = createRoot(container);
    await render(<WakeProbe enabled />);
    const secondSentinel = await wake.request.mock.results[1]!.value;
    await render(<WakeProbe enabled={false} />);
    // The mock hands out one shared sentinel: one release from the unmount above, one now.
    expect(secondSentinel.release).toHaveBeenCalledTimes(2);
  });

  it('does not issue concurrent wake lock requests', async () => {
    const wake = installWakeLock(true);
    let resolveRequest!: (sentinel: typeof wake.sentinel) => void;
    wake.request.mockImplementation(() => new Promise((resolve) => { resolveRequest = resolve; }));
    let visibility: DocumentVisibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    await render(<WakeProbe enabled />);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(wake.request).toHaveBeenCalledTimes(1);
    await act(async () => { resolveRequest(wake.sentinel); });
  });
});

describe('settings display rows', () => {
  it('shows the plain-HTTP note and the full screen instructions', async () => {
    installMatchMedia();
    await render(<SessionCard settings={settingsFixture} snapshotSession={null} onSaved={() => undefined} />);

    const text = container.textContent ?? '';
    expect(text).toContain('Keep screen on');
    expect(text).toContain('Not available on plain HTTP');
    expect(text).toContain('Add to Home screen');
    expect(text).toContain('Install');
  });

  it('keeps the default on and persists the toggle', async () => {
    installMatchMedia();
    await render(<SessionCard settings={settingsFixture} snapshotSession={null} onSaved={() => undefined} />);

    const toggle = container.querySelector<HTMLButtonElement>('button[aria-label="Keep screen on"]');
    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute('aria-checked')).toBe('true');
    await click(toggle as HTMLButtonElement);
    expect(window.localStorage.getItem('aidash.keepAwake')).toBe('0');
    expect(toggle?.getAttribute('aria-checked')).toBe('false');
  });

  it('keeps the in-memory preference when storage refuses writes', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    writeKeepAwakePreference(false);
    expect(readKeepAwakePreference()).toBe(false);
  });
});

describe('kiosk shell entry points', () => {
  it('ships a manifest link and safe-area viewport in index.html', () => {
    const html = readFileSync(join(__dirname, '../../index.html'), 'utf8');
    expect(html).toContain('rel="manifest" href="/manifest.webmanifest"');
    expect(html).toContain('name="mobile-web-app-capable" content="yes"');
    expect(html).toContain('viewport-fit=cover');
    expect(html).toContain('rel="apple-touch-icon"');
  });
});
