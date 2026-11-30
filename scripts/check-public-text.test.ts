import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  collectPublicText,
  findMethodWords,
  findWordingProblems,
  hitsIn,
  type SourceText,
  visibleMarkup,
  visibleText,
} from './check-public-text';

const text = (file: string, content: string): SourceText => ({ file, kind: 'text', text: content });
const code = (file: string, content: string): SourceText => ({ file, kind: 'code', text: content });

/** The words found in a text, in order. */
const words = (content: string) => findMethodWords(content).map((found) => found.word);

describe('findMethodWords', () => {
  it('finds each word that names a way of collecting data', () => {
    expect(words('We scrape the library.')).toEqual(['scrape']);
    expect(words('A scraper, two scrapers, scraping and scraped pages.')).toEqual([
      'scraper',
      'scrapers',
      'scraping',
      'scraped',
    ]);
    expect(words('It will crawl with a crawler. Crawling is slow.')).toEqual(['crawl', 'crawler', 'Crawling']);
    expect(words('A spider follows the links.')).toEqual(['spider']);
    expect(words('A headless run.')).toEqual(['headless']);
    expect(words('It uses browser automation.')).toEqual(['browser automation']);
    expect(words('It uses an automated browser.')).toEqual(['automated browser']);
    expect(words('Requests are sent with curl.')).toEqual(['curl']);
    expect(words('Set curl_cffi and --proxy.')).toEqual(['curl', 'proxy']);
    expect(words('Rotating proxies.')).toEqual(['proxies']);
  });

  it('leaves alone words that only look alike', () => {
    expect(words('Open the app in your browser.')).toEqual([]);
    expect(words('A scrap of paper, curly hair, approximately right, a crawlspace.')).toEqual([]);
    expect(words('The data comes from the Vexqo API.')).toEqual([]);
  });

  it('accepts "reverse proxy" and still fails on "through a proxy"', () => {
    expect(words('Run the app behind a reverse proxy.')).toEqual([]);
    expect(words('Two reverse proxies in a row.')).toEqual([]);
    expect(words('Requests go through a proxy.')).toEqual(['proxy']);
    expect(words('Put a reverse proxy in front. Requests then go through a proxy.')).toEqual(['proxy']);
  });

  it('accepts "reverse proxy" when a line break falls between the two words', () => {
    expect(words('Set the header only behind a reverse\nproxy that you control.')).toEqual([]);
    expect(words('- behind a reverse\n  proxy')).toEqual([]);
  });
});

describe('hitsIn', () => {
  it('fails on a README line that describes a collection method, and names the file and line', () => {
    const readme = text(
      'README.md',
      ['# Tracker', '', 'It shows the ads your competitors run.', 'The data is collected by scraping the library.'].join(
        '\n',
      ),
    );

    expect(hitsIn(readme)).toEqual([
      {
        file: 'README.md',
        line: 4,
        word: 'scraping',
        lineText: 'The data is collected by scraping the library.',
      },
    ]);
  });

  it('reports every hit of a file with its own line', () => {
    const doc = text('docs/notes.md', 'A crawler reads the pages.\n\nBehind a reverse proxy.\nThen through a proxy.\n');

    expect(hitsIn(doc).map(({ line, word }) => ({ line, word }))).toEqual([
      { line: 1, word: 'crawler' },
      { line: 4, word: 'proxy' },
    ]);
  });

  it('passes a text that says where the data comes from and not how it is collected', () => {
    const readme = text('README.md', 'All data comes from the Vexqo API.\nRun it behind a reverse proxy.\n');

    expect(hitsIn(readme)).toEqual([]);
  });

  it('ignores a class name and an import path in a web file', () => {
    const source = code(
      'src/web/components/card.tsx',
      [
        "import { Crawl } from './crawl/proxy';",
        "import { cn } from '../lib/cn';",
        "export { helper } from './scraper';",
        'export function Card({ on }: { on: boolean }) {',
        '  return (',
        '    <div className="proxy-pill headless">',
        "      <span className={cn('crawl-bar', on && 'scraper-on')}>Latest changes</span>",
        '    </div>',
        '  );',
        '}',
      ].join('\n'),
    );

    expect(hitsIn(source)).toEqual([]);
  });

  it('catches the same word in the visible text of a web file', () => {
    const source = code(
      'src/web/components/card.tsx',
      [
        "import { cn } from '../lib/cn';",
        'export function Card({ count }: { count: number }) {',
        "  const note = 'Read through a proxy.';",
        '  return (',
        '    <div className="proxy-pill" title="Found by our crawler">',
        '      <p>This page is filled by scraping.</p>',
        '      <p>{`${count} pages read by a headless run`}</p>',
        '      <p>{note}</p>',
        '    </div>',
        '  );',
        '}',
      ].join('\n'),
    );

    expect(hitsIn(source).map(({ line, word }) => ({ line, word }))).toEqual([
      { line: 3, word: 'proxy' },
      { line: 5, word: 'crawler' },
      { line: 6, word: 'scraping' },
      { line: 7, word: 'headless' },
    ]);
  });

  it('ignores code that a user never reads: comments, names and types', () => {
    const source = code(
      'src/web/lib/cache.ts',
      [
        '// A proxy object keeps the crawler out of the way.',
        "type Mode = 'headless' | 'plain';",
        'export function proxyOf<T extends object>(target: T, mode: Mode): T {',
        '  /* scraping is not what this does */',
        '  return mode ? new Proxy(target, {}) : target;',
        '}',
      ].join('\n'),
    );

    expect(hitsIn(source)).toEqual([]);
  });

  it('finds the word on the right line after text with other alphabets and symbols', () => {
    const source = code(
      'src/web/pages/about.tsx',
      [
        'export function About() {',
        "  const mark = 'é · … → 日本語 😀';",
        '  return <p title={mark}>Preise · über 20 € · read through a proxy</p>;',
        '}',
      ].join('\n'),
    );

    expect(hitsIn(source)).toEqual([
      {
        file: 'src/web/pages/about.tsx',
        line: 3,
        word: 'proxy',
        lineText: 'return <p title={mark}>Preise · über 20 € · read through a proxy</p>;',
      },
    ]);
  });
});

describe('the landing page', () => {
  it('reads the text of a page and the attributes a user reads, and blanks the rest', () => {
    const html = [
      '<!-- a proxy note for the owner -->',
      '<section class="proxy-row" data-x="crawl"><h1>Ads, next to prices</h1>',
      '<img src="img/scraper.png" alt="A headless shot" />',
      '<script>const via = "proxy";</script><style>.crawl { color: red; }</style>',
      '</section>',
    ].join('\n');
    const visible = visibleMarkup(html);

    expect(visible).toHaveLength(html.length);
    expect(visible.split('\n').map((line) => line.trim())).toEqual(['', 'Ads, next to prices', 'A headless shot', '', '']);
    expect(hitsIn({ file: 'landing/index.html', kind: 'markup', text: html }).map((hit) => hit.word)).toEqual([
      'headless',
    ]);
  });

  it('holds the page to its wording rules', () => {
    expect(findWordingProblems('Seamless tracking! The best and cheapest tool \u2014 now in beta.').map((found) => found.word)).toEqual([
      'Seamless',
      '!',
      'best',
      'cheapest',
      '\u2014',
      'beta',
    ]);
    expect(findWordingProblems('Unlock more. It is more reliable and powerful.').map((found) => found.word)).toEqual([
      'Unlock',
      'more reliable',
      'powerful',
    ]);
    expect(findWordingProblems('The app is free. A best-of list is not this page, and alphabet is fine.')).toEqual([
      { index: 19, word: 'best' },
    ]);
    expect(findWordingProblems('Your competitors\' ads, next to their prices. A digest by email or Slack.')).toEqual([]);
  });

  it('holds a store\'s words in the real set to the method words alone', () => {
    const root = mkdtempSync(join(tmpdir(), 'public-text-'));
    try {
      mkdirSync(join(root, 'landing', 'real'), { recursive: true });
      writeFileSync(join(root, 'landing', 'index.html'), '<p>Free and open source!</p>');
      writeFileSync(join(root, 'landing', 'app.js'), "node.textContent = 'Read through a proxy';");
      writeFileSync(join(root, 'landing', 'real', 'data.js'), "window.x = { text: 'HALF PRICE! The best gown \u2014 by a scraper' };");

      const hits = collectPublicText(root)
        .flatMap(hitsIn)
        .map(({ file, word }) => `${file} ${word}`);
      expect(hits).toEqual(['landing/app.js proxy', 'landing/index.html !', 'landing/real/data.js scraper']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('visibleText', () => {
  it('keeps the text a user reads at its place and blanks the rest', () => {
    const source = "const label = 'Open';\nexport const A = () => <b className=\"x\">Hi</b>;\n";
    const visible = visibleText(source, 'a.tsx');

    expect(visible).toHaveLength(source.length);
    expect(visible.split('\n').map((line) => line.trim())).toEqual(["'Open'", 'Hi', '']);
    expect(visible.indexOf('Hi')).toBe(source.indexOf('Hi'));
  });
});

describe('collectPublicText', () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function project(files: Record<string, string | Buffer>): string {
    const root = mkdtempSync(join(tmpdir(), 'public-text-'));
    roots.push(root);
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), content);
    }
    return root;
  }

  it('collects the README, the docs, the skills and the source of the web app', () => {
    const root = project({
      'README.md': '# Tracker\n',
      'docs/self-hosting.md': 'Install it.\n',
      'docs/images/watchlist.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x00, 0x0d]),
      'skills/review/SKILL.md': 'Write a review.\n',
      'src/web/pages/home.tsx': 'export const Home = () => <p>Home</p>;\n',
      'src/web/pages/home.test.tsx': "it('mentions a crawler', () => {});\n",
      'src/web/lib/format.ts': "export const unit = 'credits';\n",
      'src/web/index.css': '.proxy { color: red; }\n',
      'src/shared/name.ts': "export const productName = 'Tracker';\n",
      'src/server/main.ts': "console.log('through a proxy');\n",
      'CONTRIBUTING.md': 'Not checked.\n',
    });

    expect(collectPublicText(root).map(({ file, kind }) => ({ file, kind }))).toEqual([
      { file: 'README.md', kind: 'text' },
      { file: 'docs/self-hosting.md', kind: 'text' },
      { file: 'skills/review/SKILL.md', kind: 'text' },
      { file: 'src/shared/name.ts', kind: 'code' },
      { file: 'src/web/lib/format.ts', kind: 'code' },
      { file: 'src/web/pages/home.tsx', kind: 'code' },
    ]);
  });

  it('finds a hit in a collected project and gives the path from its root', () => {
    const root = project({
      'README.md': '# Tracker\n\nAll data comes from the API.\n',
      'docs/how.md': 'First line.\nThe pages are read with a headless run.\n',
      'src/web/pages/home.tsx': 'export const Home = () => <p>We crawl the library.</p>;\n',
    });

    expect(
      collectPublicText(root)
        .flatMap(hitsIn)
        .map(({ file, line, word }) => ({ file, line, word })),
    ).toEqual([
      { file: 'docs/how.md', line: 2, word: 'headless' },
      { file: 'src/web/pages/home.tsx', line: 1, word: 'crawl' },
    ]);
  });
});

describe('the repository', () => {
  it('passes on the shipped README, docs, skills and web app', () => {
    const sources = collectPublicText(resolve(import.meta.dirname, '..'));
    const files = sources.map((source) => source.file);

    // The check is of no use when it looked at nothing.
    expect(files).toContain('README.md');
    expect(files).toContain('docs/self-hosting.md');
    expect(files.some((file) => file.startsWith('skills/'))).toBe(true);
    expect(files.some((file) => file.startsWith('src/web/') && file.endsWith('.tsx'))).toBe(true);
    expect(files).toContain('landing/index.html');
    expect(files).toContain('landing/app.js');

    expect(sources.flatMap(hitsIn)).toEqual([]);
  });
});
