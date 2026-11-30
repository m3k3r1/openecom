import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type CodeName,
  collectNames,
  findViolations,
  namesInLandingSource,
  namesInSource,
  routeNames,
  splitName,
} from './check-names';

describe('splitName', () => {
  it('splits on slashes, hyphens, underscores, dots and camelCase boundaries', () => {
    expect(splitName('/api/brand-list')).toEqual(['api', 'brand', 'list']);
    expect(splitName('creative_card.test.tsx')).toEqual(['creative', 'card', 'test', 'tsx']);
    expect(splitName('AdCard.tsx')).toEqual(['ad', 'card', 'tsx']);
    expect(splitName('creativeAdList')).toEqual(['creative', 'ad', 'list']);
    expect(splitName('ADCard')).toEqual(['ad', 'card']);
  });
});

describe('findViolations', () => {
  it('fails a route path /api/ads and names the file', () => {
    const sources = [
      {
        file: 'src/server/app.ts',
        text: "app.get('/api/health', health);\napp.get('/api/ads', list);\n",
      },
    ];
    const names = routeNames(['/api/health', '/api/ads'], sources, 'src/server/app.ts');

    expect(findViolations(names)).toEqual([
      { kind: 'route', name: '/api/ads', file: 'src/server/app.ts', parts: ['ads'] },
    ]);
  });

  it('names the file that declares a route mounted under a prefix', () => {
    const sources = [
      { file: 'src/server/app.ts', text: "app.route('/api', creatives);\n" },
      { file: 'src/server/routes/creatives.ts', text: "creatives.get('/ads/:id', show);\n" },
    ];
    const names = routeNames(['/api/ads/:id'], sources, 'src/server/app.ts');

    expect(findViolations(names)).toEqual([
      {
        kind: 'route',
        name: '/api/ads/:id',
        file: 'src/server/routes/creatives.ts',
        parts: ['ads'],
      },
    ]);
  });

  it('fails a component file AdCard.tsx', () => {
    const names: CodeName[] = [
      { kind: 'file', name: 'AdCard.tsx', file: 'src/web/components/AdCard.tsx' },
    ];

    expect(findViolations(names)).toEqual([
      {
        kind: 'file',
        name: 'AdCard.tsx',
        file: 'src/web/components/AdCard.tsx',
        parts: ['ad'],
      },
    ]);
  });

  it('passes a route path /api/creatives and a visible label "New ads"', () => {
    const source = {
      file: 'src/web/pages/Timeline.tsx',
      text: '<button id="refresh" className="rounded px-3">New ads</button>',
    };
    const names = [
      ...routeNames(['/api/creatives'], [], 'src/server/app.ts'),
      ...namesInSource(source),
    ];

    expect(names.map((entry) => entry.name)).toEqual(['/api/creatives', 'refresh', 'rounded', 'px-3']);
    expect(findViolations(names)).toEqual([]);
  });

  it('fails every forbidden word part and no word that only contains one', () => {
    const forbidden = [
      'ad', 'ads', 'advert', 'adverts', 'advertiser', 'advertisers', 'advertising',
      'advertisement', 'banner', 'banners', 'sponsor', 'sponsored', 'promo', 'promos',
    ];
    const allowed = ['add', 'header', 'download', 'shadow', 'upload', 'badge', 'promote', 'roadmap'];
    const asClasses = (words: string[]): CodeName[] =>
      words.map((word) => ({ kind: 'class', name: `${word}-row`, file: 'src/web/main.tsx' }));

    expect(findViolations(asClasses(forbidden)).map((found) => found.parts)).toEqual(
      forbidden.map((word) => [word]),
    );
    expect(findViolations(asClasses(allowed))).toEqual([]);
  });
});

describe('namesInSource', () => {
  it('reads id and class literals and leaves other text alone', () => {
    const source = {
      file: 'src/web/pages/Home.tsx',
      text: [
        '<section id="promo-strip" className="grid sponsored-row" data-id="ad-1">',
        "  <p class='lead'>Sponsored ads</p>",
        '</section>',
      ].join('\n'),
    };

    expect(namesInSource(source)).toEqual([
      { kind: 'id', name: 'promo-strip', file: 'src/web/pages/Home.tsx' },
      { kind: 'class', name: 'grid', file: 'src/web/pages/Home.tsx' },
      { kind: 'class', name: 'sponsored-row', file: 'src/web/pages/Home.tsx' },
      { kind: 'class', name: 'lead', file: 'src/web/pages/Home.tsx' },
    ]);
  });
});

describe('namesInLandingSource', () => {
  const kinds = (file: string, text: string) =>
    namesInLandingSource({ file, text }).map((entry) => `${entry.kind} ${entry.name}`);

  it('reads the ids, classes and data attributes of the markup', () => {
    expect(
      kinds('landing/index.html', '<div id="hero" class="tile big" data-part="shot" data-ready><p>New ads</p></div>'),
    ).toEqual(['id hero', 'class tile', 'class big', 'data attribute data-part', 'data attribute shot', 'data attribute data-ready']);
  });

  it('reads the class and id selectors of a style sheet and leaves values, numbers and urls alone', () => {
    expect(
      kinds(
        'landing/styles.css',
        '/* .sponsor-note */\n@font-face { src: url(fonts/ad.woff2); }\n.tile.big > .m-shot, #sketch:hover { opacity: .5; content: ".promo"; }\n@media (width <= 620px) { .wrap { margin: 0; } }',
      ),
    ).toEqual(['class tile', 'class big', 'class m-shot', 'id sketch', 'class wrap']);
  });

  it('reads the names a script sets and looks up', () => {
    expect(
      kinds(
        'landing/app.js',
        "row.classList.toggle('is-on', on); probe.className = 'probe'; byId('sketch-play'); copyOf('tpl-card'); root.dataset.view = 'x'; part(root, 'shot'); el.textContent = 'Ads that lead here';",
      ),
    ).toEqual(['class is-on', 'class probe', 'id sketch-play', 'id tpl-card', 'data attribute view']);
  });

  it('fails an ad-like name in each of the three', () => {
    const names = [
      ...namesInLandingSource({ file: 'landing/index.html', text: '<div data-part="ad-slot"></div>' }),
      ...namesInLandingSource({ file: 'landing/styles.css', text: '.banner-row { color: red; }' }),
      ...namesInLandingSource({ file: 'landing/app.js', text: "node.classList.add('sponsored');" }),
    ];
    expect(findViolations(names).map((entry) => entry.parts)).toEqual([['ad'], ['banner'], ['sponsored']]);
  });
});

describe('collectNames', () => {
  let root: string | undefined;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  function write(path: string, text: string) {
    const target = join(root!, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }

  it('reads file names and literals under src and file names under dist/web', () => {
    root = mkdtempSync(join(tmpdir(), 'check-names-'));
    write('src/server/app.ts', "app.get('/api/ads', list);\n");
    write('src/web/components/AdCard.tsx', '<div className="card">New ads</div>');
    write('src/web/banners/list.tsx', '<ul id="sponsor-list"></ul>');
    write('dist/web/index.html', '<div id="ads"></div>');
    write('dist/web/assets/promo-1a2b3c4d.js', '');

    const found = findViolations(collectNames(root, ['/api/ads']))
      .map((violation) => `${violation.file} ${violation.kind} ${violation.name}`)
      .sort();

    expect(found).toEqual([
      'dist/web/assets/promo-1a2b3c4d.js built file assets/promo-1a2b3c4d.js',
      'src/server/app.ts route /api/ads',
      'src/web/banners file banners',
      'src/web/banners/list.tsx id sponsor-list',
      'src/web/components/AdCard.tsx file AdCard.tsx',
    ]);
  });

  it('reads the file names and the names in the files of the landing page', () => {
    root = mkdtempSync(join(tmpdir(), 'check-names-'));
    write('landing/index.html', '<section id="promo"></section>');
    write('landing/styles.css', '.ads-grid { display: grid; }');
    write('landing/app.js', "node.classList.add('advert');");
    write('landing/img/banner-1.jpg', '');
    write('landing/img/c-store-1.jpg', '');

    const found = findViolations(collectNames(root, []))
      .map((violation) => `${violation.file} ${violation.kind} ${violation.name}`)
      .sort();

    expect(found).toEqual([
      'landing/app.js class advert',
      'landing/img/banner-1.jpg file banner-1.jpg',
      'landing/index.html id promo',
      'landing/styles.css class ads-grid',
    ]);
  });

  it('reads a project with no dist/web folder', () => {
    root = mkdtempSync(join(tmpdir(), 'check-names-'));
    write('src/web/main.tsx', '<main id="app"></main>');

    expect(collectNames(root, []).map((entry) => `${entry.kind} ${entry.name}`).sort()).toEqual([
      'file main.tsx',
      'file web',
      'id app',
    ]);
  });
});
