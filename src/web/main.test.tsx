import { screen } from '@testing-library/dom';
import { expect, it } from 'vitest';
import { productName } from '../shared/name';

it('shows the product name on the index page', async () => {
  document.body.innerHTML = '<div id="root"></div>';
  // The router scrolls to the top when a page loads, and jsdom has no scrollTo.
  window.scrollTo = () => {};

  await import('./main');

  const heading = await screen.findByRole('heading', { name: productName });
  expect(heading.textContent).toBe(productName);
});
