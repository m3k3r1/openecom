import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DiscoverImage, runLength } from './discover-results';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 28, 12);

afterEach(cleanup);

describe('the image of an ad from a search', () => {
  it('is asked for with no referrer', () => {
    render(<DiscoverImage src="https://images.example/one.jpg" alt="Ad image of a store" />);
    const image = screen.getByRole('img', { name: 'Ad image of a store' });
    expect(image.tagName).toBe('IMG');
    expect(image.getAttribute('referrerpolicy')).toBe('no-referrer');
  });

  it('is taken off the page when it does not load, and a plain block stands in its place', () => {
    const { container } = render(<DiscoverImage src="https://images.example/gone.jpg" alt="Ad image of a store" />);
    fireEvent.error(screen.getByRole('img', { name: 'Ad image of a store' }));

    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('img', { name: 'Image could not be shown' }).tagName).toBe('DIV');
  });

  it('shows the plain block for an ad with no image, and for an address that is no web address', () => {
    const none = render(<DiscoverImage src={null} alt="Ad image of a store" />);
    expect(none.container.querySelector('img')).toBeNull();
    expect(screen.getByRole('img', { name: 'No image' })).toBeTruthy();
    none.unmount();

    const unsafe = render(<DiscoverImage src="javascript:alert(1)" alt="Ad image of a store" />);
    expect(unsafe.container.querySelector('img')).toBeNull();
  });
});

describe('how long an ad of a search has run', () => {
  it('counts the whole days since it started', () => {
    expect(runLength({ startedAt: NOW - 124 * DAY_MS }, NOW)).toBe('Running 124 days');
    expect(runLength({ startedAt: NOW - DAY_MS }, NOW)).toBe('Running 1 day');
    expect(runLength({ startedAt: NOW - 1000 }, NOW)).toBe('Running less than a day');
  });

  it('says so when the start date is not known', () => {
    expect(runLength({ startedAt: null }, NOW)).toBe('Start date not known');
  });
});
