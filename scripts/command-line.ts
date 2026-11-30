// How a command-line script names itself in its usage line. A script runs in
// two ways: from a checkout with the development tools, as
// `tsx scripts/<name>.ts`, and from a production install, which has no tsx,
// as `node dist/server/<name>.js`. The usage line shows the way it was run.

import { existsSync } from 'node:fs';
import { basename, relative } from 'node:path';

/**
 * The command that starts the script `name`, as a person in `folder` would
 * type it. `started` is the file the process was started with. When that is
 * not the script's own file, the answer is the command of a production
 * install.
 */
export function commandLine(name: string, started = process.argv[1], folder = process.cwd()): string {
  const file = started === undefined ? '' : basename(started);
  if (started !== undefined && file === `${name}.ts`) return `tsx ${relative(folder, started)}`;
  if (started !== undefined && file === `${name}.js`) return `node ${relative(folder, started)}`;
  return `node dist/server/${name}.js`;
}

/**
 * `pnpm dev` and `pnpm start` read .env from the folder they run in, and so
 * does this. A setting that is already in the environment wins.
 */
export function loadDotEnv(): void {
  if (existsSync('.env')) process.loadEnvFile('.env');
}
