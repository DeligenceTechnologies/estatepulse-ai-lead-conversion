import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EmptyState } from './EmptyState';

describe('EmptyState', () => {
  it('says what is empty, what will be here and the next step', () => {
    const html = renderToString(
      <EmptyState icon={<svg />} title="No calls yet" points={[{ icon: <svg />, title: 'Recording', text: 'Play the call back.' }]} action={<button>Go to Leads</button>}>
        Calls show up here.
      </EmptyState>,
    );
    for (const text of ['No calls yet', 'Calls show up here.', 'Recording', 'Play the call back.', 'Go to Leads']) expect(html).toContain(text);
  });

  it('is not an alert: nothing went wrong', () => {
    expect(renderToString(<EmptyState icon={<svg />} title="No calls yet" />)).not.toContain('role="alert"');
  });

  it('has no list and no action row when given neither', () => {
    const html = renderToString(<EmptyState variant="inline" icon={<svg />} title="No calls match these filters" />);
    expect(html).not.toContain('<ul');
    expect(html).not.toContain('<button');
  });
});
