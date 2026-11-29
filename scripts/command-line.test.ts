import { describe, expect, it } from 'vitest';
import { commandLine } from './command-line';

describe('the command a script names in its usage line', () => {
  it('is tsx and the source file for a script started from a checkout', () => {
    expect(commandLine('reset-password', '/srv/tracker/scripts/reset-password.ts', '/srv/tracker')).toBe(
      'tsx scripts/reset-password.ts',
    );
  });

  it('is node and the built file for a script started from a production install', () => {
    expect(commandLine('adjust-balance', '/app/dist/server/adjust-balance.js', '/app')).toBe(
      'node dist/server/adjust-balance.js',
    );
  });

  it('names the file from the folder the person is in', () => {
    expect(commandLine('reset-password', '/app/dist/server/reset-password.js', '/app/dist')).toBe(
      'node server/reset-password.js',
    );
  });

  it('is the production command when the script was not started by its own file', () => {
    expect(commandLine('adjust-balance', '/srv/tracker/node_modules/vitest/vitest.mjs', '/srv/tracker')).toBe(
      'node dist/server/adjust-balance.js',
    );
    expect(commandLine('adjust-balance', undefined, '/srv/tracker')).toBe('node dist/server/adjust-balance.js');
  });
});
