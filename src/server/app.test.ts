import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDeps, type TestDeps } from '../../test/helpers';
import { createApp } from './app';

let test: TestDeps;

beforeEach(() => {
  test = createTestDeps();
});

afterEach(() => {
  test.cleanup();
});

describe('GET /api/health', () => {
  it('answers 200 with ok', async () => {
    const response = await createApp(test.deps).request('/api/health');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });
});
