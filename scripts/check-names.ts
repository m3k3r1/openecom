// Fails when a name in the code looks like an ad to a browser ad blocker.
// Blockers hide elements and block requests by id, class name and address, so
// one such name can blank a page for a user. Text a user reads is not checked.
// Run it with `pnpm check:names`. Run it after `pnpm build` to cover the built
// file names as well.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export type NameKind = 'route' | 'id' | 'class' | 'file' | 'built file';

/** A name that reaches the browser, and the file it comes from. */
export interface CodeName {
  kind: NameKind;
  name: string;
  file: string;
}

export interface Violation extends CodeName {
  /** The forbidden word parts found in the name. */
  parts: string[];
}

export interface SourceText {
  file: string;
  text: string;
}

const FORBIDDEN_PARTS = new Set([
  'ad',
  'ads',
  'advert',
  'adverts',
  'advertiser',
  'advertisers',
  'advertising',
  'advertisement',
  'banner',
  'banners',
  'sponsor',
  'sponsored',
  'promo',
  'promos',
]);

/** Splits a name on `/`, `-`, `_`, `.` and camelCase boundaries, in lower case. */
export function splitName(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .split(/[/\-_.]+/)
    .filter((part) => part !== '')
    .map((part) => part.toLowerCase());
}

function forbiddenParts(name: string): string[] {
  return [...new Set(splitName(name).filter((part) => FORBIDDEN_PARTS.has(part)))];
}

/** Returns the names that have a forbidden word part. */
export function findViolations(names: CodeName[]): Violation[] {
  return names.flatMap((entry) => {
    const parts = forbiddenParts(entry.name);
    return parts.length > 0 ? [{ ...entry, parts }] : [];
  });
}

// An `id`, `class` or `className` attribute with a quoted value. The lookbehind
// leaves out attributes that only end in one of these words, such as `data-id`.
const ATTRIBUTE = /(?<![\w-])(id|className|class)=(?:\{\s*)?(["'`])([\s\S]*?)\2/g;

/** Reads the element ids and class names written as string literals in a source file. */
export function namesInSource(source: SourceText): CodeName[] {
  const names: CodeName[] = [];
  for (const [, attribute, , value = ''] of source.text.matchAll(ATTRIBUTE)) {
    if (attribute === 'id') {
      names.push({ kind: 'id', name: value, file: source.file });
      continue;
    }
    for (const name of value.split(/\s+/).filter((entry) => entry !== '')) {
      names.push({ kind: 'class', name, file: source.file });
    }
  }
  return names;
}

/**
 * Finds the source file that declares the forbidden segment of a route path. A
 * path is often put together from a prefix in one file and a rest in another,
 * so this looks for the longest run of whole segments around that segment that
 * a file holds as one string literal.
 */
function declaringFile(path: string, sources: SourceText[]): string | undefined {
  const segments = path.split('/').filter((segment) => segment !== '');
  const at = segments.findIndex((segment) => forbiddenParts(segment).length > 0);
  if (at === -1) return undefined;

  for (let length = segments.length; length >= 1; length--) {
    for (let start = Math.max(0, at - length + 1); start <= at && start + length <= segments.length; start++) {
      const literal = `/${segments.slice(start, start + length).join('/')}`;
      const found = sources.find((source) =>
        ['"', "'", '`'].some((quote) => source.text.includes(`${quote}${literal}${quote}`)),
      );
      if (found) return found.file;
    }
  }
  return undefined;
}

/**
 * Turns the route paths registered on the app into names. A path with a
 * forbidden part is given the source file that declares it, or `appFile` when
 * no file holds it as a literal.
 */
export function routeNames(paths: string[], sources: SourceText[], appFile: string): CodeName[] {
  return paths.map((path) => ({
    kind: 'route',
    name: path,
    file: declaringFile(path, sources) ?? appFile,
  }));
}

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|html)$/;

function entriesUnder(folder: string) {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { recursive: true, withFileTypes: true }).map((entry) => ({
    name: entry.name,
    path: join(entry.parentPath, entry.name),
    isFile: entry.isFile(),
  }));
}

/**
 * Collects every checked name of the project at `root`: the route paths, the
 * file and folder names under `src`, the id and class literals in its source
 * files, and the file names under `dist/web` when that folder exists.
 */
export function collectNames(root: string, routePaths: string[]): CodeName[] {
  const shown = (path: string) => relative(root, path).split(sep).join('/');
  const names: CodeName[] = [];
  const serverSources: SourceText[] = [];

  for (const entry of entriesUnder(join(root, 'src'))) {
    const file = shown(entry.path);
    names.push({ kind: 'file', name: entry.name, file });
    if (!entry.isFile || !SOURCE_FILE.test(entry.name)) continue;
    const source = { file, text: readFileSync(entry.path, 'utf8') };
    names.push(...namesInSource(source));
    if (file.startsWith('src/server/')) serverSources.push(source);
  }

  names.push(...routeNames(routePaths, serverSources, 'src/server/app.ts'));

  const built = join(root, 'dist', 'web');
  for (const entry of entriesUnder(built)) {
    if (!entry.isFile) continue;
    names.push({
      kind: 'built file',
      name: relative(built, entry.path).split(sep).join('/'),
      file: shown(entry.path),
    });
  }

  return names;
}

async function main() {
  const { createApp } = await import('../src/server/app');
  const { createTestDeps } = await import('../test/helpers');
  // The route paths come from a built app, and an app needs its dependencies.
  // The ones the tests use will do, because no route is called here.
  const { deps, cleanup } = createTestDeps();
  let routePaths: string[];
  try {
    routePaths = [...new Set(createApp(deps).routes.map((route) => route.path))];
  } finally {
    cleanup();
  }

  const names = collectNames(process.cwd(), routePaths);
  const violations = findViolations(names).sort((a, b) => a.file.localeCompare(b.file));

  if (violations.length === 0) {
    console.log(`Name check passed. ${names.length} names checked.`);
    return;
  }

  for (const { file, kind, name, parts } of violations) {
    console.error(`${file}: ${kind} "${name}" has the word part "${parts.join('", "')}"`);
  }
  console.error(
    `\n${violations.length} of ${names.length} names look like ads to an ad blocker. ` +
      'Say "creative" for an ad and "brand" for an advertiser in code names.',
  );
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
