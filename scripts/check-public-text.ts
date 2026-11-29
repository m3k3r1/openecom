// Fails when public text says how the data source collects its data. The
// README, the docs, the skills and the web app say what the app shows and
// that the data comes from the data source's API. They say nothing about the
// way that data is gathered. Run it with `pnpm check:text`.
//
// A doc is checked as a whole. A source file of the web app is checked only
// where a user reads it: its string literals, its template text and its JSX
// text. Import paths, class names, comments and the code itself are left out.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseAst } from 'vite';

export interface SourceText {
  /** The path from the project's root, with forward slashes. */
  file: string;
  /**
   * `text` for a file that is public as a whole, such as a doc. `code` for a
   * source file of the web app, where only the text a user reads is checked.
   */
  kind: 'text' | 'code';
  text: string;
}

export interface Hit {
  file: string;
  /** The line the word starts on, counted from 1. */
  line: number;
  /** The word as the file spells it. */
  word: string;
  /** That line of the file, without the space around it. */
  lineText: string;
}

export interface FoundWord {
  /** Where the word starts in the text. */
  index: number;
  word: string;
}

// The words that describe a way of collecting data, with their endings. A
// word counts when no letter or digit touches it, so `curl_cffi` and `--proxy`
// are found, and `curly` and `approximately` are not.
const METHOD_WORDS = new RegExp(
  '(?<![a-z0-9])(?:' +
    [
      'scrap(?:e|es|ed|er|ers|ing)',
      'crawl(?:s|ed|er|ers|ing)?',
      'spider(?:s|ed|ing)?',
      'headless',
      'browser[\\s-]+automation',
      'automated[\\s-]+browsers?',
      'curl',
      'prox(?:y|ies|ied|ying)',
    ].join('|') +
    ')(?![a-z0-9])',
  'gi',
);

// A reverse proxy stands in front of the app itself and has nothing to do
// with collecting data, so this one phrase is allowed. The two words may sit
// on two lines of a wrapped paragraph.
const AFTER_REVERSE = /(?<![a-z0-9])reverse[\s-]+$/i;
const PROXY_WORD = /^prox/i;

/** Finds the words in a text that describe a way of collecting data. */
export function findMethodWords(text: string): FoundWord[] {
  const found: FoundWord[] = [];
  for (const match of text.matchAll(METHOD_WORDS)) {
    const word = match[0];
    if (PROXY_WORD.test(word) && AFTER_REVERSE.test(text.slice(Math.max(0, match.index - 40), match.index))) {
      continue;
    }
    found.push({ index: match.index, word });
  }
  return found;
}

// The helpers that put class names together. Their arguments are class names
// wherever they are called.
const CLASS_HELPERS = new Set(['cn', 'cva', 'clsx', 'twMerge']);
const CLASS_ATTRIBUTES = new Set(['className', 'class']);

interface SyntaxNode {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

function isNode(value: unknown): value is SyntaxNode {
  return typeof value === 'object' && value !== null && typeof (value as SyntaxNode).type === 'string';
}

/** Whether the node and everything in it holds no text a user reads. */
function isSkipped(node: SyntaxNode): boolean {
  switch (node.type) {
    // An import, and an export that only passes names on, holds a path and names.
    case 'ImportDeclaration':
    case 'ExportAllDeclaration':
    // A string in a type is never shown.
    case 'TSLiteralType':
      return true;
    case 'JSXAttribute':
      return isNode(node.name) && CLASS_ATTRIBUTES.has(String(node.name.name));
    case 'CallExpression':
      return isNode(node.callee) && node.callee.type === 'Identifier' && CLASS_HELPERS.has(String(node.callee.name));
    default:
      return false;
  }
}

function isVisible(node: SyntaxNode): boolean {
  if (node.type === 'Literal') return typeof node.value === 'string';
  return node.type === 'TemplateElement' || node.type === 'JSXText';
}

/** Adds the start and end of every piece of visible text in the node to `ranges`. */
function collectVisible(node: SyntaxNode, ranges: [number, number][]): void {
  if (isSkipped(node)) return;
  if (isVisible(node)) {
    ranges.push([node.start, node.end]);
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    // The path of `export ... from` and of a dynamic import.
    if (key === 'source' && (node.type === 'ExportNamedDeclaration' || node.type === 'ImportExpression')) continue;
    for (const child of Array.isArray(value) ? value : [value]) {
      if (isNode(child)) collectVisible(child, ranges);
    }
  }
}

/**
 * The text of a TypeScript or TSX source that a user can read, each piece at
 * the place it has in the source. Every other character is a space, and line
 * breaks stay, so a place in the result is the same place in the source.
 */
export function visibleText(code: string, file: string): string {
  const program: unknown = parseAst(code, { lang: file.endsWith('x') ? 'tsx' : 'ts' });
  const ranges: [number, number][] = [];
  if (isNode(program)) collectVisible(program, ranges);

  // The parser counts places the way a string does, so the blank copy and the
  // pieces cut from the source line up, also after an emoji. No two pieces
  // overlap, because a piece has nothing inside it.
  const blank = code.replace(/[^\n\r]/g, ' ');
  let result = '';
  let at = 0;
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
    result += blank.slice(at, start) + code.slice(start, end);
    at = end;
  }
  return result + blank.slice(at);
}

/** The words of one file that describe a way of collecting data, each with its line. */
export function hitsIn(source: SourceText): Hit[] {
  const checked = source.kind === 'code' ? visibleText(source.text, source.file) : source.text;
  const lines = source.text.split('\n');
  return findMethodWords(checked).map(({ index, word }) => {
    const line = checked.slice(0, index).split('\n').length;
    return { file: source.file, line, word, lineText: (lines[line - 1] ?? '').trim() };
  });
}

const WEB_SOURCE = /\.tsx?$/;
const TEST_FILE = /\.test\.tsx?$/;

function filesUnder(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}

/**
 * Reads the public text of the project at `root`: the README, every file
 * under `docs` and `skills`, and the source of the web app, which is the
 * TypeScript under `src/web` and under `src/shared` without the tests. A file
 * that is no text, such as an image, is left out.
 */
export function collectPublicText(root: string): SourceText[] {
  const shown = (path: string) => relative(root, path).split(sep).join('/');
  const sources: SourceText[] = [];

  const documents = [join(root, 'README.md'), ...filesUnder(join(root, 'docs')), ...filesUnder(join(root, 'skills'))];
  for (const path of documents) {
    if (!existsSync(path)) continue;
    const bytes = readFileSync(path);
    // A text file has no zero byte. An image has one within its first bytes.
    if (bytes.includes(0)) continue;
    sources.push({ file: shown(path), kind: 'text', text: bytes.toString('utf8') });
  }

  for (const path of [...filesUnder(join(root, 'src', 'shared')), ...filesUnder(join(root, 'src', 'web'))]) {
    if (!WEB_SOURCE.test(path) || TEST_FILE.test(path)) continue;
    sources.push({ file: shown(path), kind: 'code', text: readFileSync(path, 'utf8') });
  }

  return sources;
}

function main() {
  const sources = collectPublicText(process.cwd());
  const hits = sources.flatMap(hitsIn);

  if (hits.length === 0) {
    console.log(`Public text check passed. ${sources.length} files checked.`);
    return;
  }

  for (const { file, line, word, lineText } of hits) {
    console.error(`${file}:${line}: "${word}" in: ${lineText}`);
  }
  console.error(
    `\n${hits.length} ${hits.length === 1 ? 'place describes' : 'places describe'} how data is collected. ` +
      "Public text says what the app shows and that the data comes from the data source's API, " +
      'and not how that data is gathered. "Reverse proxy" is the one phrase that is allowed.',
  );
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
