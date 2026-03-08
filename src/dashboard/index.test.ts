import { describe, it, expect } from 'vitest';
import { getDashboardHTML } from './index';

describe('Dashboard', () => {
  const html = getDashboardHTML(3457);

  it('returns string starting with <!DOCTYPE html>', () => {
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
  });

  it('contains OverClawck and loadData', () => {
    expect(html).toContain('OverClawck');
    expect(html).toContain('loadData');
  });

  it('contains required CSS classes', () => {
    expect(html).toContain('stats-grid');
    expect(html).toContain('stat-card');
    expect(html).toContain('engine-banner');
    expect(html).toContain('badge-completed');
    expect(html).toContain('badge-failed');
  });
});
