// @vitest-environment jsdom
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NormalizedEvent } from '@aidash/contracts';
import { TimelineStrip } from '../../src/screens/overview/TimelineStrip';
import { useOverviewFit } from '../../src/screens/overview/useOverviewFit';

vi.hoisted(() => Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) }));

const state = vi.hoisted(() => ({ events: [] as NormalizedEvent[], snapshot: null as unknown, connection: 'connected', privacyMode: false }));
vi.mock('../../src/store', () => ({ useDashboard: (selector: (value: unknown) => unknown) => selector(state) }));

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];
  constructor(private callback: ResizeObserverCallback) { MockResizeObserver.instances.push(this); }
  observe(): void {}
  disconnect(): void {}
  trigger(): void { this.callback([] as unknown as ResizeObserverEntry[], this as unknown as ResizeObserver); }
}

let container: HTMLDivElement;
let root: Root;
let listHeight = 360;

beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', MockResizeObserver);
  MockResizeObserver.instances = [];
  listHeight = 360;
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const height = this.classList.contains('panel-body') ? listHeight
      : this.classList.contains('timeline-row') ? 30
        : this.classList.contains('shell-nav') ? 0 : 0;
    return { x: 0, y: 0, width: 500, height, top: 0, bottom: height, left: 0, right: 500, toJSON: () => ({}) } as DOMRect;
  });
  state.events = Array.from({ length: 20 }, (_, index) => ({
    eventId: `e${index}`, type: 'agent.started', observedTimestamp: new Date().toISOString(),
    hostSequence: index, agentId: 'a', payload: { status: 'active' },
  } as unknown as NormalizedEvent));
  state.snapshot = { agents: [], mode: 'demo' };
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('overview measured fit', () => {
  it('fits timeline rows to the measured body using the rendered row pitch', async () => {
    await act(async () => { root.render(<TimelineStrip />); });
    // The strip measures on mount, so no fixed fallback count is asserted here.
    await act(async () => { MockResizeObserver.instances.forEach((observer) => observer.trigger()); });
    expect(container.querySelectorAll('.timeline-row').length).toBeGreaterThan(6);
    listHeight = 120;
    await act(async () => { MockResizeObserver.instances.forEach((observer) => observer.trigger()); });
    expect(container.querySelectorAll('.timeline-row').length).toBeLessThan(6);
  });

  it('measures the panel-body content box, not its padding box', async () => {
    await act(async () => { root.render(<TimelineStrip />); });
    const body = container.querySelector<HTMLElement>('.panel-body');
    expect(body).not.toBeNull();
    if (!body) return;
    // 120px border-box minus 10px top + 10px bottom padding leaves 100px for
    // 30px rows, so three rows fit; the old 120/30 math showed four.
    body.style.paddingTop = '10px';
    body.style.paddingBottom = '10px';
    listHeight = 120;
    await act(async () => { MockResizeObserver.instances.forEach((observer) => observer.trigger()); });
    expect(container.querySelectorAll('.timeline-row').length).toBe(3);
  });

  it('measures the page node mounted after the skeleton node', async () => {
    function Harness({ page }: { page: boolean }) {
      const { rootRef } = useOverviewFit<HTMLDivElement>();
      return <div ref={rootRef} className={page ? 'page' : 'skeleton'} />;
    }
    await act(async () => { root.render(<Harness page={false} />); });
    await act(async () => { root.render(<Harness page />); });
    const page = container.querySelector<HTMLElement>('.page');
    expect(page?.dataset.fitHeight).toBeDefined();
    expect(page?.style.getPropertyValue('--overview-height')).toBeTruthy();
    expect(container.querySelector('.skeleton')).toBeNull();
  });
});
