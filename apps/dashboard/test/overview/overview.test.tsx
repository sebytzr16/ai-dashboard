import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ContextMeter, MeasuredValue, QualityBadge, StatusChip } from '../../src/components/ui';
import { Sparkline } from '../../src/components/charts/Sparkline';

describe('MeasuredValue', () => {
  it('renders an em dash and an unavailable tooltip for null, never a zero', () => {
    const html = renderToStaticMarkup(<MeasuredValue value={null} />);
    expect(html).toContain('—');
    expect(html).toContain('Not available');
    expect(html).not.toMatch(/>0</);
    expect(html).toContain('data-unknown="true"');
  });

  it('renders a real zero as zero', () => {
    const html = renderToStaticMarkup(<MeasuredValue value={0} format={(value) => String(value)} />);
    expect(html).toContain('>0<');
    expect(html).not.toContain('—');
  });

  it('formats a known value with its unit', () => {
    const html = renderToStaticMarkup(<MeasuredValue value={1234} format={(value) => value.toLocaleString('en-US')} unit="t/s" />);
    expect(html).toContain('1,234');
    expect(html).toContain('t/s');
  });
});

describe('quality markers', () => {
  it('marks estimated values with est.', () => {
    expect(renderToStaticMarkup(<QualityBadge quality="estimated" />)).toContain('est.');
  });

  it('marks stale values with their age', () => {
    const html = renderToStaticMarkup(
      <QualityBadge quality="stale" asOf={new Date(Date.now() - 125_000).toISOString()} />,
    );
    expect(html).toMatch(/stale \d+m/);
  });

  it('hides the badge for exact values', () => {
    expect(renderToStaticMarkup(<QualityBadge quality="exact" />)).toBe('');
  });
});

describe('ContextMeter', () => {
  it('shows Not available when capacity is unknown', () => {
    const html = renderToStaticMarkup(<ContextMeter used={null} max={null} />);
    expect(html).toContain('Not available');
    expect(html).not.toContain('aria-valuenow');
  });

  it('renders a ratio and segments only when both sides are measured', () => {
    const html = renderToStaticMarkup(<ContextMeter used={110_000} max={160_000} />);
    expect(html).toContain('68.8%');
    expect(html).toContain('110K / 160K');
    expect(html).toContain('role="meter"');
  });
});

describe('StatusChip', () => {
  it('always pairs the status colour with a dot and text', () => {
    const html = renderToStaticMarkup(<StatusChip status="awaiting_tool" />);
    expect(html).toContain('status-dot');
    expect(html).toContain('Awaiting tool');
    expect(html).toContain('aria-label="Status: Awaiting tool"');
  });
});

describe('Sparkline', () => {
  it('handles an empty series', () => {
    const html = renderToStaticMarkup(<Sparkline values={[]} label="Throughput" />);
    expect(html).toContain('No samples');
    expect(html).not.toContain('<svg');
  });

  it('handles a single point without a line path', () => {
    const html = renderToStaticMarkup(<Sparkline values={[42]} label="Throughput" />);
    expect(html).toContain('<svg');
    expect(html).toContain('<circle');
    expect(html).toContain('42');
    expect(html).not.toContain('sparkline-line');
  });

  it('draws a line for two or more points and skips null gaps', () => {
    const html = renderToStaticMarkup(<Sparkline values={[1, null, 3, 2]} label="Throughput" />);
    expect(html).toContain('sparkline-line');
    expect(html).not.toContain('NaN');
  });
});
