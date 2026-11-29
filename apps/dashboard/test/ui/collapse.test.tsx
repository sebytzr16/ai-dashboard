// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import type { ReactElement } from 'react';
import { Panel, collapseRows, usePanelCollapsed } from '../../src/components/ui/Panel';

/**
 * Shared collapse control: one chevron in the existing panel header row, state persisted
 * per card in localStorage and exposed to the card body through context.
 */

let container!: HTMLDivElement;
let root!: Root;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  window.localStorage.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.restoreAllMocks();
});

/** Renders into a fresh root; used by the persistence test to remount the card. */
async function mount(ui: ReactElement): Promise<void> {
  if (container) {
    act(() => {
      root.unmount();
    });
    container.remove();
  }
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(ui);
  });
}

function panelSection(): HTMLElement {
  const section = container.querySelector<HTMLElement>('section.panel');
  expect(section).not.toBeNull();
  return section!;
}

function chevron(): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>('button.panel-collapse');
  expect(button).not.toBeNull();
  return button!;
}

async function click(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

describe('Panel collapse control', () => {
  it('starts collapsed by default and links the chevron to the panel body', async () => {
    await mount(
      <Panel title="Workflow tasks" collapsible={{ storageKey: 'workflow-tasks' }}>
        <p>rows</p>
      </Panel>,
    );

    expect(panelSection().getAttribute('data-collapsed')).toBe('true');
    const button = chevron();
    expect(button.getAttribute('type')).toBe('button');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.getAttribute('aria-label')).toBe('Expand Workflow tasks');
    expect(button.getAttribute('title')).toBe('Expand Workflow tasks');

    const body = container.querySelector<HTMLElement>('.panel-body');
    expect(body).not.toBeNull();
    expect(body!.id.length).toBeGreaterThan(0);
    expect(button.getAttribute('aria-controls')).toBe(body!.id);
  });

  it('toggles aria-expanded and data-collapsed on click', async () => {
    await mount(
      <Panel title="Agent events" collapsible={{ storageKey: 'agent-events' }}>
        <p>rows</p>
      </Panel>,
    );

    await click(chevron());
    expect(chevron().getAttribute('aria-expanded')).toBe('true');
    expect(panelSection().getAttribute('data-collapsed')).toBe('false');
    expect(chevron().getAttribute('aria-label')).toBe('Collapse Agent events');

    await click(chevron());
    expect(chevron().getAttribute('aria-expanded')).toBe('false');
    expect(panelSection().getAttribute('data-collapsed')).toBe('true');
  });

  it('persists the flag in localStorage and restores it after a remount', async () => {
    await mount(
      <Panel title="Agent relationships" collapsible={{ storageKey: 'agent-relationships' }}>
        <p>rows</p>
      </Panel>,
    );

    await click(chevron());
    expect(window.localStorage.getItem('aidash.collapse.agent-relationships')).toBe('0');

    await mount(
      <Panel title="Agent relationships" collapsible={{ storageKey: 'agent-relationships' }}>
        <p>rows</p>
      </Panel>,
    );
    expect(chevron().getAttribute('aria-expanded')).toBe('true');
    expect(panelSection().getAttribute('data-collapsed')).toBe('false');
  });

  it('still toggles when localStorage throws', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });

    await mount(
      <Panel title="Performance detail" collapsible={{ storageKey: 'blocked-storage' }}>
        <p>rows</p>
      </Panel>,
    );

    expect(chevron().getAttribute('aria-expanded')).toBe('false');
    await click(chevron());
    expect(chevron().getAttribute('aria-expanded')).toBe('true');
    await click(chevron());
    expect(chevron().getAttribute('aria-expanded')).toBe('false');
  });

  it('does not trigger onActivate when the chevron is clicked', async () => {
    const onActivate = vi.fn();
    await mount(
      <Panel title="Workflow tasks" onActivate={onActivate} collapsible={{ storageKey: 'activate-card' }}>
        <p>rows</p>
      </Panel>,
    );

    await click(chevron());
    expect(onActivate).not.toHaveBeenCalled();

    await click(container.querySelector('.panel-body')!);
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it('shows a muted row count next to the chevron while collapsed', async () => {
    await mount(
      <Panel title="Workflow tasks" collapsible={{ storageKey: 'count-card', total: 12 }}>
        <p>rows</p>
      </Panel>,
    );

    const count = container.querySelector('.panel-collapse-count');
    expect(count?.textContent?.trim()).toBe('3 of 12');

    await click(chevron());
    expect(container.querySelector('.panel-collapse-count')).toBeNull();
  });

  it('renders no chevron without the collapsible prop', async () => {
    await mount(
      <Panel title="Plain card">
        <p>rows</p>
      </Panel>,
    );

    expect(container.querySelector('button.panel-collapse')).toBeNull();
    expect(panelSection().getAttribute('data-collapsed')).toBeNull();
  });

  it('exposes the collapsed state to children through usePanelCollapsed', async () => {
    function Child(): ReactElement {
      return <span data-testid="child">{usePanelCollapsed() ? 'collapsed' : 'expanded'}</span>;
    }

    await mount(
      <Panel title="Workflow tasks" collapsible={{ storageKey: 'context-card' }}>
        <Child />
      </Panel>,
    );
    expect(container.textContent).toContain('collapsed');

    await click(chevron());
    expect(container.textContent).toContain('expanded');
  });
});

describe('collapseRows', () => {
  const items = Array.from({ length: 12 }, (_, index) => index);

  it('keeps every row when expanded', () => {
    expect(collapseRows(items, false)).toEqual({ visible: items, hidden: 0 });
  });

  it('shows the first three rows and counts the rest when collapsed', () => {
    const result = collapseRows(items, true);
    expect(result.visible).toEqual([0, 1, 2]);
    expect(result.hidden).toBe(9);
  });

  it('honours a custom limit and never reports negative hidden rows', () => {
    expect(collapseRows(items, true, 5).hidden).toBe(7);
    expect(collapseRows([1, 2], true).hidden).toBe(0);
    expect(collapseRows(items, true, 0)).toEqual({ visible: [], hidden: 12 });
  });
});
