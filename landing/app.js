// The landing page's script: it picks the data set, draws the sketch of the
// app and the small demos from it, and plays them.
//
// The words of a store (names, ad texts, product names, addresses) are put in
// as text and never as markup, and no link is built from them. The markup of
// every piece is a <template> in index.html. This file only fills the pieces
// in, so the names an ad blocker reads are all in that file and in styles.css.

(function () {
  'use strict';

  var doc = document;
  var reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  var DAY_MS = 24 * 60 * 60 * 1000;

  // ----- Small helpers

  function byId(id) {
    return doc.getElementById(id);
  }

  function part(root, name) {
    return root.querySelector('[data-part="' + name + '"]');
  }

  function copyOf(id) {
    return byId(id).content.firstElementChild.cloneNode(true);
  }

  function write(node, text) {
    if (node) node.textContent = text === null || text === undefined ? '' : String(text);
  }

  function empty(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  // A picture path of a data set: a file in its img folder and nothing else.
  var PICTURE_PATH = /^img\/[A-Za-z0-9._-]+$/;

  /** Fills the picture of a piece, or marks the piece as having none. */
  function picture(root, base, path, alt, lazy) {
    var shot = part(root, 'shot');
    var image = part(root, 'image');
    if (!image) return;
    if (typeof path !== 'string' || !PICTURE_PATH.test(path)) {
      if (shot) shot.classList.add('is-bare');
      image.remove();
      return;
    }
    if (shot) shot.classList.remove('is-bare');
    image.alt = alt || '';
    if (lazy) image.loading = 'lazy';
    image.src = base + path;
  }

  // ----- How things are written. The page is in English, so the formats are fixed.

  var longDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  var shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  var dayDate = new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
  var digestDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  var wholeNumber = new Intl.NumberFormat('en-US');
  var compactNumber = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

  function timeOf(day) {
    var at = Date.parse(day + 'T00:00:00Z');
    return Number.isNaN(at) ? null : at;
  }

  function daysBetween(from, to) {
    var start = timeOf(from);
    var end = timeOf(to);
    return start === null || end === null ? 0 : Math.max(0, Math.round((end - start) / DAY_MS));
  }

  function countOf(count, one, many) {
    return wholeNumber.format(count) + ' ' + (count === 1 ? one : many || one + 's');
  }

  function spanOf(days) {
    return days < 1 ? 'less than a day' : countOf(days, 'day');
  }

  function short(day) {
    var at = timeOf(day);
    return at === null ? '' : shortDate.format(at);
  }

  function long(day) {
    var at = timeOf(day);
    return at === null ? '' : longDate.format(at);
  }

  function money(amount, currency) {
    var value = Number(amount);
    if (amount === null || amount === undefined || amount === '' || !Number.isFinite(value)) return '';
    var digits = Number.isInteger(value) ? 0 : 2;
    try {
      return new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: currency,
        currencyDisplay: 'narrowSymbol',
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      }).format(value);
    } catch (error) {
      return value.toFixed(digits) + (currency ? ' ' + currency : '');
    }
  }

  /** The price today, with the price the store lists it at when that one is higher. */
  function priceLine(product) {
    var now = money(product.price, product.currency);
    if (now === '') return 'No price';
    var listed = Number(product.compareAt);
    if (product.compareAt === null || product.compareAt === undefined || !(listed > Number(product.price))) return now;
    return now + ', listed at ' + money(product.compareAt, product.currency);
  }

  function stockLabel(product) {
    return product.available ? 'In stock' : 'Sold out';
  }

  function variantsLine(product) {
    if (!product.variants) return '';
    if (product.variants === 1) return '1 variant';
    return wholeNumber.format(product.inStock) + ' of ' + countOf(product.variants, 'variant') + ' in stock';
  }

  // The names the app gives the formats of the Ad Library.
  var FORMAT_NAMES = { IMAGE: 'Image', VIDEO: 'Video', CAROUSEL: 'Carousel', DCO: 'Dynamic', DPA: 'Catalog' };

  function sentenceCase(text) {
    var plain = String(text).toLowerCase().replace(/_/g, ' ');
    return plain.charAt(0).toUpperCase() + plain.slice(1);
  }

  function formatName(format) {
    if (!format) return 'Ad';
    return FORMAT_NAMES[String(format).toUpperCase()] || sentenceCase(format);
  }

  var regionNames = null;
  try {
    regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
  } catch (error) {
    regionNames = null;
  }

  function countryName(code) {
    if (!code || code === 'ALL') return 'All countries';
    try {
      return (regionNames && regionNames.of(code)) || code;
    } catch (error) {
      return code;
    }
  }

  /** What names an ad: its title, or else the start of its text. */
  function labelOf(creative) {
    var title = String(creative.title || '').trim();
    if (title !== '') return title;
    var text = String(creative.text || '').trim();
    if (text === '') return 'An ad with no text';
    return text.length > 80 ? text.slice(0, 77).trimEnd() + '...' : text;
  }

  function versionsOf(creative) {
    return creative.versions > 1 ? countOf(creative.versions, 'version') : '';
  }

  function joined(parts) {
    return parts
      .filter(function (one) {
        return one !== '' && one !== null && one !== undefined;
      })
      .join(' · ');
  }

  // ----- The data set, with what the page reads from it more than once

  function prepare(data) {
    var base = data.kind === 'real' ? 'real/' : '';
    var stores = (data.stores || []).map(function (store) {
      var creatives = store.creatives || [];
      var products = store.products || [];
      var shown = creatives.filter(function (creative) {
        return typeof creative.image === 'string' && PICTURE_PATH.test(creative.image);
      });
      var events = [];
      shown.forEach(function (creative) {
        if (creative.started) events.push({ kind: 'started', day: creative.started, creative: creative });
        if (creative.stopped) events.push({ kind: 'stopped', day: creative.stopped, creative: creative });
      });
      // The newest day first, and on one day a stop above a start.
      events.sort(function (a, b) {
        if (a.day !== b.day) return a.day < b.day ? 1 : -1;
        return a.kind === b.kind ? 0 : a.kind === 'stopped' ? -1 : 1;
      });
      return {
        source: store,
        name: store.name,
        creatives: creatives,
        products: products,
        shown: shown,
        live: shown.filter(function (creative) {
          return creative.live;
        }),
        events: events,
        face: shown.length > 0 ? shown[0].image : null,
        productAt: function (address) {
          return (
            products.find(function (product) {
              return product.url === address;
            }) || null
          );
        },
        leadingTo: function (product) {
          return creatives.filter(function (creative) {
            return (creative.products || []).indexOf(product.url) !== -1;
          });
        },
      };
    });
    return { kind: data.kind, readOn: data.readOn, base: base, stores: stores, search: data.search || null };
  }

  // ----- Something that plays by itself, and can be held or stopped

  var STOPPED = {};

  function makeRunner() {
    var holds = {};
    var runner = {
      stopped: false,
      hold: function (reason, on) {
        holds[reason] = on;
      },
      held: function () {
        return Object.keys(holds).some(function (reason) {
          return holds[reason];
        });
      },
      /** Waits that long, not counting the time it is held. Fails once it is stopped. */
      wait: function (ms) {
        return new Promise(function (resolve, reject) {
          var left = ms;
          var last = performance.now();
          (function tick() {
            if (runner.stopped) return reject(STOPPED);
            var now = performance.now();
            if (!runner.held()) left -= now - last;
            last = now;
            if (left <= 0) return resolve();
            setTimeout(tick, Math.min(Math.max(left, 16), 90));
          })();
        });
      },
    };
    return runner;
  }

  /** Runs `turn` again and again until the runner is stopped. */
  function repeat(runner, turn, onStop) {
    (function again() {
      Promise.resolve()
        .then(function () {
          return runner.wait(0);
        })
        .then(function () {
          return turn(runner);
        })
        .then(again, function (reason) {
          if (reason !== STOPPED) throw reason;
          if (onStop) onStop();
        });
    })();
  }

  async function typeInto(runner, node, text, ms) {
    var letters = Array.from(text);
    for (var i = 1; i <= letters.length; i++) {
      node.textContent = letters.slice(0, i).join('');
      await runner.wait(ms);
    }
  }

  async function countUp(runner, node, target, ms) {
    var steps = Math.max(1, Math.round(ms / 40));
    for (var step = 1; step <= steps; step++) {
      var eased = 1 - Math.pow(1 - step / steps, 3);
      write(node, wholeNumber.format(Math.round(target * eased)));
      await runner.wait(40);
    }
    write(node, wholeNumber.format(target));
  }

  // ----- The sketch of the app

  function buildSketch(data, motion) {
    var root = byId('sketch');
    var page = byId('sketch-page');
    var panel = byId('sketch-panel');
    var sheet = byId('sketch-sheet');
    var scrim = byId('sketch-scrim');
    var storeList = byId('sketch-stores');
    var tabList = byId('sketch-tabs');
    var tabLine = byId('sketch-tab-line');
    var pointer = byId('sketch-pointer');
    var playButton = byId('sketch-play');
    var tabs = Array.prototype.slice.call(tabList.querySelectorAll('[role="tab"]'));
    var state = { store: 0, view: 'timeline', sheet: null, opener: null };
    var storeButtons = [];

    function current() {
      return data.stores[state.store];
    }

    /** Marks what a list holds as arriving one after another. */
    function arriving(list, animate) {
      list.classList.remove('arrive');
      if (!animate) return;
      Array.prototype.forEach.call(list.children, function (child, index) {
        child.style.setProperty('--i', String(Math.min(index, 9)));
      });
      // Reading the width starts the animation again for a list that had it before.
      void list.offsetWidth;
      list.classList.add('arrive');
    }

    function note(text) {
      var piece = copyOf('tpl-note');
      write(piece, text);
      return piece;
    }

    function stateBadge(node, creative) {
      write(node, creative.live ? 'Live' : 'Stopped');
      node.classList.toggle('is-live', !!creative.live);
    }

    function stockBadge(node, product) {
      write(node, stockLabel(product));
      node.classList.toggle('is-live', !!product.available);
      node.classList.toggle('is-out', !product.available);
    }

    // The header and the list of stores

    function drawStores() {
      empty(storeList);
      storeButtons = data.stores.map(function (store, index) {
        var button = copyOf('tpl-store');
        picture(button, data.base, store.face, '', false);
        write(part(button, 'name'), store.name);
        write(part(button, 'count'), wholeNumber.format(store.source.liveCreatives || 0));
        button.setAttribute('aria-label', store.name + ', ' + countOf(store.source.liveCreatives || 0, 'live ad'));
        button.dataset.store = String(index);
        button.addEventListener('click', function () {
          showStore(index, false);
        });
        storeList.appendChild(button);
        return button;
      });
      write(byId('sketch-store-count'), String(data.stores.length));
    }

    function fact(label, value, more) {
      var piece = copyOf('tpl-fact');
      write(part(piece, 'label'), label);
      write(part(piece, 'value'), value);
      write(part(piece, 'more'), more || '');
      return piece;
    }

    function drawHead() {
      var store = current().source;
      write(byId('sketch-name'), store.name);
      byId('sketch-verified').hidden = !store.verified;
      write(byId('sketch-sub'), joined([store.domain, countryName(store.country)]));
      var facts = byId('sketch-facts');
      empty(facts);
      if (typeof store.likes === 'number') facts.appendChild(fact('Page likes', compactNumber.format(store.likes)));
      if (store.instagram || typeof store.followers === 'number') {
        facts.appendChild(
          fact(
            'Instagram',
            store.instagram ? '@' + store.instagram : '',
            typeof store.followers === 'number' ? compactNumber.format(store.followers) + ' followers' : '',
          ),
        );
      }
      if (store.category) facts.appendChild(fact('Category', store.category));
      write(part(byId('tab-live'), 'count'), wholeNumber.format(store.liveCreatives || 0));
      write(part(byId('tab-products'), 'count'), String(current().products.length));
      storeButtons.forEach(function (button, index) {
        button.setAttribute('aria-pressed', index === state.store ? 'true' : 'false');
      });
    }

    function placeTabLine() {
      var tab = byId('tab-' + state.view);
      if (!tab) return;
      tabLine.style.setProperty('--x', tab.offsetLeft + 'px');
      tabLine.style.setProperty('--w', tab.offsetWidth + 'px');
    }

    // The three views

    function entryOf(event) {
      var creative = event.creative;
      var entry = copyOf('tpl-entry');
      var stopped = event.kind === 'stopped';
      entry.classList.toggle('is-stopped', stopped);
      picture(entry, data.base, creative.image, labelOf(creative), false);
      write(
        part(entry, 'what'),
        (stopped ? 'Ad stopped' : 'Ad started') + (creative.versions > 1 ? ', ' + versionsOf(creative) : ''),
      );
      write(part(entry, 'title'), labelOf(creative));
      var ran = creative.stopped
        ? 'Ran ' +
          spanOf(daysBetween(creative.started, creative.stopped)) +
          (stopped ? ', from ' + short(creative.started) : ', until ' + short(creative.stopped))
        : 'Running ' + spanOf(daysBetween(creative.started, data.readOn));
      write(part(entry, 'meta'), joined([ran, formatName(creative.format)]));
      entry.addEventListener('click', function () {
        openSheet('creative', creative, entry, true);
      });
      return entry;
    }

    function drawTimeline(animate) {
      var store = current();
      var holder = copyOf('tpl-days');
      var day = null;
      var list = null;
      store.events.forEach(function (event) {
        if (event.day !== day) {
          day = event.day;
          var group = copyOf('tpl-day');
          var at = timeOf(event.day);
          write(part(group, 'date'), at === null ? '' : dayDate.format(at));
          list = part(group, 'list');
          holder.appendChild(group);
        }
        list.appendChild(entryOf(event));
      });
      if (store.events.length === 0) holder.appendChild(note('No ad of this store is in this set.'));
      panel.appendChild(holder);
      arriving(holder, animate);
    }

    function cardOf(store, creative) {
      var card = copyOf('tpl-card');
      picture(card, data.base, creative.image, labelOf(creative), false);
      write(part(card, 'format'), formatName(creative.format));
      write(part(card, 'title'), labelOf(creative));
      stateBadge(part(card, 'state'), creative);
      write(part(card, 'text'), creative.text || '');
      write(part(card, 'meta'), joined(['Since ' + short(creative.started), versionsOf(creative)]));
      var product = (creative.products || [])
        .map(function (address) {
          return store.productAt(address);
        })
        .find(Boolean);
      write(
        part(card, 'leads'),
        product ? joined([product.name, priceLine(product), stockLabel(product)]) : creative.leadsTo || '',
      );
      card.addEventListener('click', function () {
        openSheet('creative', creative, card, true);
      });
      return card;
    }

    function drawLive(animate) {
      var store = current();
      var total = store.source.liveCreatives || 0;
      var counted = store.live.reduce(function (sum, creative) {
        return sum + Math.max(1, creative.versions || 1);
      }, 0);
      panel.appendChild(
        note(
          store.live.length === 0
            ? 'No live ad of this store is in this set.'
            : counted >= total
              ? countOf(total, 'live ad') + ' on ' + countOf(store.live.length, 'card') + '. Versions of one ad share a card.'
              : countOf(store.live.length, 'card') +
                ' of ' +
                countOf(total, 'live ad') +
                ' shown here. Versions of one ad share a card.',
        ),
      );
      var grid = copyOf('tpl-grid');
      store.live.forEach(function (creative) {
        grid.appendChild(cardOf(store, creative));
      });
      panel.appendChild(grid);
      arriving(grid, animate);
    }

    function rowOf(store, product) {
      var row = copyOf('tpl-product');
      picture(row, data.base, product.image, product.name, false);
      write(part(row, 'name'), product.name);
      write(part(row, 'type'), product.type || '');
      write(part(row, 'price'), priceLine(product));
      stockBadge(part(row, 'stock'), product);
      write(part(row, 'variants'), variantsLine(product));
      var leading = store.leadingTo(product).length;
      write(part(row, 'count'), leading === 1 ? '1 ad leads here' : wholeNumber.format(leading) + ' ads lead here');
      row.addEventListener('click', function () {
        openSheet('product', product, row, true);
      });
      return row;
    }

    function drawProducts(animate) {
      var store = current();
      if (store.products.length === 0) {
        panel.appendChild(
          note(
            store.source.shopify === false
              ? store.source.domain + ' is not on Shopify, so the app shows its ads without prices.'
              : 'No product of this store is in this set.',
          ),
        );
        return;
      }
      panel.appendChild(note('The products its ads lead to, with the price and the stock the store shows today.'));
      var list = copyOf('tpl-list');
      store.products.forEach(function (product) {
        list.appendChild(rowOf(store, product));
      });
      panel.appendChild(list);
      arriving(list, animate);
    }

    function drawView(animate) {
      empty(panel);
      panel.scrollTop = 0;
      if (state.view === 'live') drawLive(animate);
      else if (state.view === 'products') drawProducts(animate);
      else drawTimeline(animate);
    }

    function showView(view, quiet) {
      closeSheet(false);
      state.view = view;
      root.dataset.view = view;
      tabs.forEach(function (tab) {
        var on = tab.dataset.view === view;
        tab.setAttribute('aria-selected', on ? 'true' : 'false');
        tab.tabIndex = on ? 0 : -1;
      });
      panel.setAttribute('aria-labelledby', 'tab-' + view);
      placeTabLine();
      drawView(motion && !quiet);
    }

    function showStore(index, quiet) {
      closeSheet(false);
      state.store = index;
      state.view = 'timeline';
      root.dataset.store = String(index);
      drawHead();
      showView('timeline', quiet);
    }

    // The details of one ad or one product

    function sheetFact(label, value) {
      var piece = copyOf('tpl-sheet-fact');
      write(part(piece, 'label'), label);
      write(part(piece, 'value'), value);
      return piece;
    }

    function creativeSheet(store, creative) {
      var piece = copyOf('tpl-creative-sheet');
      picture(piece, data.base, creative.image, labelOf(creative), false);
      write(part(piece, 'title'), labelOf(creative));
      stateBadge(part(piece, 'state'), creative);
      write(part(piece, 'format'), formatName(creative.format));
      write(part(piece, 'versions'), versionsOf(creative));
      write(part(piece, 'cta'), creative.cta || '');
      write(part(piece, 'text'), creative.text || '');
      var facts = part(piece, 'facts');
      facts.appendChild(sheetFact('Started', long(creative.started)));
      if (creative.stopped) facts.appendChild(sheetFact('Stopped', long(creative.stopped)));
      facts.appendChild(
        sheetFact(
          creative.stopped ? 'Ran for' : 'Running for',
          spanOf(daysBetween(creative.started, creative.stopped || data.readOn)),
        ),
      );
      if ((creative.platforms || []).length > 0) {
        facts.appendChild(sheetFact('Shown on', creative.platforms.map(sentenceCase).join(', ')));
      }
      if (creative.leadsTo) facts.appendChild(sheetFact('Leads to', creative.leadsTo));
      var links = part(piece, 'products');
      (creative.products || []).forEach(function (address) {
        var product = store.productAt(address);
        if (!product) return;
        var link = copyOf('tpl-sheet-link');
        picture(link, data.base, product.image, product.name, false);
        write(part(link, 'title'), product.name);
        write(part(link, 'meta'), priceLine(product));
        stockBadge(part(link, 'state'), product);
        link.addEventListener('click', function () {
          openSheet('product', product, state.opener, true);
        });
        links.appendChild(link);
      });
      return piece;
    }

    function productSheet(store, product) {
      var piece = copyOf('tpl-product-sheet');
      picture(piece, data.base, product.image, product.name, false);
      write(part(piece, 'title'), product.name);
      write(part(piece, 'sub'), joined([product.type, product.url]));
      var facts = part(piece, 'facts');
      facts.appendChild(sheetFact('Price today', priceLine(product)));
      facts.appendChild(sheetFact('Stock', stockLabel(product)));
      if (product.variants) facts.appendChild(sheetFact('Variants', variantsLine(product)));
      var leading = store.leadingTo(product);
      write(
        part(piece, 'label'),
        leading.length === 0 ? 'No ad in this set leads here.' : 'Ads that lead here',
      );
      var links = part(piece, 'creatives');
      leading.forEach(function (creative) {
        var link = copyOf('tpl-sheet-link');
        picture(link, data.base, creative.image, labelOf(creative), false);
        write(part(link, 'title'), labelOf(creative));
        write(
          part(link, 'meta'),
          joined([
            formatName(creative.format),
            versionsOf(creative),
            creative.stopped
              ? 'ran ' + short(creative.started) + ' to ' + short(creative.stopped)
              : 'since ' + short(creative.started),
          ]),
        );
        stateBadge(part(link, 'state'), creative);
        link.addEventListener('click', function () {
          openSheet('creative', creative, state.opener, true);
        });
        links.appendChild(link);
      });
      return piece;
    }

    function openSheet(kind, item, opener, byUser) {
      var store = current();
      empty(sheet);
      var piece = kind === 'product' ? productSheet(store, item) : creativeSheet(store, item);
      sheet.appendChild(piece);
      sheet.setAttribute('aria-label', kind === 'product' ? 'Product details' : 'Ad details');
      sheet.hidden = false;
      scrim.hidden = false;
      sheet.scrollTop = 0;
      state.sheet = kind;
      state.opener = opener || null;
      root.dataset.sheet = kind;
      var close = part(piece, 'close');
      close.addEventListener('click', function () {
        closeSheet(true);
      });
      // The sketch never takes the focus while it plays by itself.
      if (byUser) close.focus();
    }

    function closeSheet(byUser) {
      if (state.sheet === null) return;
      var opener = state.opener;
      state.sheet = null;
      state.opener = null;
      sheet.hidden = true;
      scrim.hidden = true;
      empty(sheet);
      delete root.dataset.sheet;
      if (byUser && opener && doc.contains(opener)) opener.focus();
    }

    tabs.forEach(function (tab, index) {
      tab.addEventListener('click', function () {
        showView(tab.dataset.view, false);
      });
      tab.addEventListener('keydown', function (event) {
        var step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        if (step === 0) return;
        event.preventDefault();
        var next = tabs[(index + step + tabs.length) % tabs.length];
        showView(next.dataset.view, false);
        next.focus();
      });
    });
    scrim.addEventListener('click', function () {
      closeSheet(true);
    });
    root.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && state.sheet !== null) closeSheet(true);
    });
    window.addEventListener('resize', placeTabLine);
    if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(placeTabLine);

    drawStores();
    showStore(0, true);

    // Playing by itself: a pointer goes from one control to the next and presses it.

    var runner = null;

    function setPlaying(on) {
      root.dataset.playing = on ? 'true' : 'false';
      playButton.setAttribute('aria-label', on ? 'Pause the sketch' : 'Play the sketch');
    }

    async function moveTo(run, target) {
      if (!target || !doc.contains(target)) return;
      var frame = root.getBoundingClientRect();
      var box = target.getBoundingClientRect();
      var x = box.left - frame.left + Math.min(box.width * 0.5, 70) - 4;
      var y = box.top - frame.top + Math.min(box.height * 0.6, 90) - 2;
      pointer.style.setProperty('--x', Math.round(x) + 'px');
      pointer.style.setProperty('--y', Math.round(y) + 'px');
      pointer.classList.add('is-shown');
      await run.wait(900);
    }

    async function press(run, target, action) {
      if (!target || !doc.contains(target)) return;
      pointer.classList.add('is-clicking');
      target.classList.add('is-pressed');
      await run.wait(170);
      action();
      target.classList.remove('is-pressed');
      await run.wait(330);
      pointer.classList.remove('is-clicking');
    }

    async function visit(run, kind) {
      var target = panel.querySelector(kind === 'product' ? '.pr-row' : '.cr-card:nth-child(2), .cr-card');
      if (!target) return;
      await moveTo(run, target);
      await press(run, target, function () {
        var store = current();
        if (kind === 'product') {
          // The first product that an ad of the set leads to.
          var product =
            store.products.find(function (one) {
              return store.leadingTo(one).length > 0;
            }) || store.products[0];
          openSheet('product', product, null, false);
        } else {
          openSheet('creative', store.live[Math.min(1, store.live.length - 1)], null, false);
        }
      });
      await run.wait(3600);
      var close = sheet.querySelector('[data-part="close"]');
      await moveTo(run, close);
      await press(run, close, function () {
        closeSheet(false);
      });
    }

    async function turn(run) {
      await run.wait(1600);
      for (var index = 0; index < data.stores.length; index++) {
        if (index !== state.store || state.view !== 'timeline') {
          await moveTo(run, storeButtons[index]);
          await press(run, storeButtons[index], function () {
            showStore(index, false);
          });
        }
        await run.wait(3200);
        await moveTo(run, byId('tab-live'));
        await press(run, byId('tab-live'), function () {
          showView('live', false);
        });
        await run.wait(2600);
        if (index % 2 === 0 && current().live.length > 0) await visit(run, 'creative');
        await moveTo(run, byId('tab-products'));
        await press(run, byId('tab-products'), function () {
          showView('products', false);
        });
        await run.wait(2600);
        if (index % 2 === 1 && current().products.length > 0) await visit(run, 'product');
        await run.wait(600);
      }
    }

    function stop() {
      if (runner) runner.stopped = true;
      runner = null;
      setPlaying(false);
      pointer.classList.remove('is-shown', 'is-clicking');
    }

    function start() {
      stop();
      var run = makeRunner();
      runner = run;
      run.hold('hidden', doc.hidden);
      run.hold('away', !inView);
      setPlaying(true);
      repeat(run, turn);
    }

    var inView = true;
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(
        function (entries) {
          inView = entries[entries.length - 1].isIntersecting;
          if (runner) runner.hold('away', !inView);
        },
        { threshold: 0.2 },
      ).observe(root);
    }
    doc.addEventListener('visibilitychange', function () {
      if (runner) runner.hold('hidden', doc.hidden);
    });
    // While a mouse is over the sketch it waits, so nothing moves under the visitor's own pointer.
    root.addEventListener('pointerenter', function (event) {
      if (event.pointerType !== 'mouse' || !runner) return;
      runner.hold('hover', true);
      pointer.classList.remove('is-shown');
    });
    root.addEventListener('pointerleave', function () {
      if (runner) runner.hold('hover', false);
    });

    // A click or a key inside the sketch ends the playing for good. Only the button starts it again.
    function byVisitor(event) {
      if (!event.isTrusted || playButton.contains(event.target)) return;
      stop();
    }
    root.addEventListener('pointerdown', byVisitor, true);
    root.addEventListener('keydown', byVisitor, true);
    root.addEventListener('focusin', byVisitor, true);
    playButton.addEventListener('click', function () {
      if (runner) stop();
      else start();
    });

    setPlaying(false);
    return {
      start: function () {
        playButton.hidden = false;
        start();
      },
      stop: function () {
        stop();
        playButton.hidden = true;
      },
    };
  }

  // ----- The small demos. Each one draws its last state first, and `play` is one run up to that state.

  function reveal(nodes, on) {
    nodes.forEach(function (node) {
      node.classList.toggle('is-waiting', !on);
    });
  }

  var demoMakers = {
    // Three stores side by side. Their starts and stops arrive by date.
    lanes: function (root, data) {
      var lanes = data.stores.slice(0, 3).map(function (store) {
        var lane = copyOf('tpl-lane');
        picture(lane, data.base, store.face, '', true);
        write(part(lane, 'name'), store.name);
        write(part(lane, 'count'), wholeNumber.format(store.source.liveCreatives || 0) + ' live');
        var box = part(lane, 'rows');
        var rows = store.events.slice(0, 6).map(function (event) {
          var row = copyOf('tpl-lane-row');
          var stopped = event.kind === 'stopped';
          row.classList.toggle('is-stopped', stopped);
          picture(row, data.base, event.creative.image, labelOf(event.creative), true);
          write(part(row, 'what'), (stopped ? 'Stopped ' : 'Started ') + short(event.day));
          write(part(row, 'title'), labelOf(event.creative));
          return row;
        });
        root.appendChild(lane);
        return { box: box, rows: rows };
      });

      function rest() {
        lanes.forEach(function (lane) {
          empty(lane.box);
          lane.box.style.transform = '';
          lane.rows.forEach(function (row) {
            row.classList.remove('is-waiting');
            lane.box.appendChild(row);
          });
        });
      }

      function slideIn(lane, row) {
        row.classList.add('is-waiting');
        lane.box.insertBefore(row, lane.box.firstChild);
        var height = row.offsetHeight;
        lane.box.classList.add('is-set');
        lane.box.style.transform = 'translateY(' + -height + 'px)';
        void lane.box.offsetHeight;
        lane.box.classList.remove('is-set');
        lane.box.style.transform = '';
        row.classList.remove('is-waiting');
      }

      rest();
      return {
        rest: rest,
        play: async function (run) {
          lanes.forEach(function (lane) {
            reveal(lane.rows, false);
          });
          await run.wait(420);
          lanes.forEach(function (lane) {
            empty(lane.box);
          });
          var most = Math.max.apply(
            null,
            lanes.map(function (lane) {
              return lane.rows.length;
            }),
          );
          // The oldest entry of each store first, so the newest ends on top.
          for (var step = 0; step < most; step++) {
            for (var index = 0; index < lanes.length; index++) {
              var lane = lanes[index];
              var row = lane.rows[lane.rows.length - 1 - step];
              if (!row) continue;
              slideIn(lane, row);
              await run.wait(300);
            }
            await run.wait(380);
          }
          await run.wait(5200);
        },
      };
    },

    // One ad and the products it leads to, with their prices and stock.
    join: function (root, data) {
      var swap = part(root, 'swap');
      var box = part(root, 'products');
      var joins = [];
      // An ad with a picture first, then one whose product the store lists at a higher price, then one with more products.
      function score(join) {
        var listed = join.products.some(function (product) {
          return Number(product.compareAt) > Number(product.price);
        });
        return (join.creative.image ? 4 : 0) + (listed ? 2 : 0) + Math.min(join.products.length, 2) / 2;
      }
      data.stores.forEach(function (store) {
        var own = [];
        store.creatives.forEach(function (creative) {
          var products = (creative.products || []).map(store.productAt).filter(Boolean);
          if (products.length > 0) own.push({ store: store, creative: creative, products: products.slice(0, 2) });
        });
        // An ad with a picture goes before one without, and one with more products before one with fewer.
        own.sort(function (a, b) {
          return score(b) - score(a);
        });
        if (own.length > 0) joins.push(own[0]);
      });
      joins.sort(function (a, b) {
        return score(b) - score(a);
      });
      if (joins.length === 0) {
        root.hidden = true;
        return null;
      }
      var rows = [];

      function show(join) {
        var creative = join.creative;
        var fresh = copyOf('tpl-join-shot');
        var shot = part(root, 'shot');
        shot.parentNode.replaceChild(fresh, shot);
        picture(root, data.base, creative.image, labelOf(creative), true);
        write(
          part(root, 'kicker'),
          joined([
            join.store.name,
            formatName(creative.format) + ' ad',
            creative.stopped
              ? 'ran ' + short(creative.started) + ' to ' + short(creative.stopped)
              : 'live since ' + short(creative.started),
          ]),
        );
        write(part(root, 'title'), labelOf(creative));
        write(part(root, 'text'), creative.text || '');
        empty(box);
        rows = join.products.map(function (product) {
          var row = copyOf('tpl-join-product');
          picture(row, data.base, product.image, product.name, true);
          write(part(row, 'name'), product.name);
          write(part(row, 'price'), priceLine(product));
          var badge = part(row, 'stock');
          write(badge, stockLabel(product));
          badge.classList.toggle('is-live', !!product.available);
          badge.classList.toggle('is-out', !product.available);
          box.appendChild(row);
          return row;
        });
      }

      function rest() {
        swap.classList.remove('is-waiting');
        show(joins[0]);
      }

      rest();
      return {
        rest: rest,
        play: async function (run) {
          for (var index = 0; index < joins.length; index++) {
            swap.classList.add('is-waiting');
            await run.wait(380);
            show(joins[index]);
            reveal(rows, false);
            swap.classList.remove('is-waiting');
            await run.wait(700);
            for (var at = 0; at < rows.length; at++) {
              reveal([rows[at]], true);
              await run.wait(420);
            }
            await run.wait(4200);
          }
          swap.classList.add('is-waiting');
          await run.wait(380);
          rest();
        },
      };
    },

    // The versions of one ad fold into one card with their count.
    versions: function (root, data) {
      var fan = part(root, 'fan');
      var fold = root.querySelector('.m-fold');
      var picks = [];
      data.stores.forEach(function (store) {
        var best = store.shown
          .filter(function (creative) {
            return creative.versions > 1;
          })
          .sort(function (a, b) {
            return b.versions - a.versions;
          })[0];
        if (best) picks.push({ store: store, creative: best });
      });
      picks.sort(function (a, b) {
        return b.creative.versions - a.creative.versions;
      });
      picks = picks.slice(0, 3);
      if (picks.length === 0) {
        root.hidden = true;
        return null;
      }

      function show(pick, folded) {
        var shown = Math.min(pick.creative.versions, 12);
        empty(fan);
        fan.style.setProperty('--n', String(shown));
        fan.style.setProperty('--step', Math.min(42, Math.floor(210 / Math.max(1, shown - 1))) + 'px');
        for (var index = 0; index < shown; index++) {
          var card = copyOf('tpl-version');
          card.style.setProperty('--i', String(index));
          card.style.zIndex = String(shown - index);
          var image = part(card, 'image');
          image.alt = labelOf(pick.creative);
          image.src = data.base + pick.creative.image;
          fan.appendChild(card);
        }
        fan.classList.toggle('is-folded', folded);
        write(part(root, 'count'), countOf(pick.creative.versions, 'version'));
        write(part(root, 'title'), joined([pick.store.name, labelOf(pick.creative)]));
      }

      function rest() {
        fan.classList.remove('is-waiting');
        fold.classList.remove('is-waiting');
        show(picks[0], true);
      }

      rest();
      return {
        rest: rest,
        play: async function (run) {
          for (var index = 0; index < picks.length; index++) {
            fan.classList.add('is-waiting');
            fold.classList.add('is-waiting');
            await run.wait(420);
            show(picks[index], false);
            fan.classList.remove('is-waiting');
            await run.wait(2200);
            fan.classList.add('is-folded');
            await run.wait(900);
            fold.classList.remove('is-waiting');
            await run.wait(3800);
          }
          fan.classList.add('is-waiting');
          fold.classList.add('is-waiting');
          await run.wait(420);
          rest();
        },
      };
    },

    // What the Ad Library says about the page behind the ads, one store after another.
    page: function (root, data) {
      var swap = part(root, 'swap');
      var box = part(root, 'facts');
      var counted = [];

      function fact(label, value, more, number) {
        var piece = copyOf('tpl-page-fact');
        write(part(piece, 'label'), label);
        write(part(piece, 'value'), value);
        write(part(piece, 'more'), more || '');
        if (typeof number === 'number') counted.push({ node: part(piece, 'value'), number: number });
        box.appendChild(piece);
      }

      function show(store) {
        var source = store.source;
        var fresh = copyOf('tpl-page-shot');
        var shot = part(root, 'shot');
        shot.parentNode.replaceChild(fresh, shot);
        picture(root, data.base, store.face, '', true);
        write(part(root, 'name'), source.name);
        part(root, 'verified').hidden = !source.verified;
        empty(box);
        counted = [];
        if (typeof source.likes === 'number') fact('Page likes', compactNumber.format(source.likes), '', source.likes);
        if (typeof source.followers === 'number') {
          fact(
            'Instagram',
            compactNumber.format(source.followers),
            source.instagram ? '@' + source.instagram : 'followers',
            source.followers,
          );
        }
        if (source.category) fact('Category', source.category, '');
        if (Array.isArray(source.managedFrom) && source.managedFrom.length > 0) {
          fact(
            'Managed from',
            source.managedFrom
              .slice(0, 2)
              .map(function (entry) {
                return countryName(entry.country) + ' (' + wholeNumber.format(entry.people) + ')';
              })
              .join(', '),
            '',
          );
        } else if (typeof source.liveCreatives === 'number') {
          fact('Ads running', wholeNumber.format(source.liveCreatives), '', null);
        }
      }

      function rest() {
        swap.classList.remove('is-waiting');
        show(data.stores[0]);
      }

      rest();
      return {
        rest: rest,
        play: async function (run) {
          for (var index = 0; index < data.stores.length; index++) {
            swap.classList.add('is-waiting');
            await run.wait(380);
            show(data.stores[index]);
            swap.classList.remove('is-waiting');
            var steps = 16;
            for (var step = 1; step <= steps; step++) {
              var eased = 1 - Math.pow(1 - step / steps, 3);
              counted.forEach(function (one) {
                write(one.node, compactNumber.format(Math.round(one.number * eased)));
              });
              await run.wait(45);
            }
            await run.wait(3600);
          }
          swap.classList.add('is-waiting');
          await run.wait(380);
          rest();
        },
      };
    },

    // A keyword is typed, and the advertisers behind the matching ads appear.
    search: function (root, data) {
      var search = data.search;
      if (!search || !Array.isArray(search.groups) || search.groups.length === 0) {
        root.hidden = true;
        return null;
      }
      var query = part(root, 'query');
      var summary = part(root, 'summary');
      var box = part(root, 'groups');
      var rows = search.groups.slice(0, 3).map(function (group, index) {
        var row = copyOf('tpl-search-row');
        row.classList.toggle('is-on', index === 0);
        write(part(row, 'name'), group.name);
        write(part(row, 'meta'), joined([countOf(group.found, 'ad'), 'since ' + short(group.since)]));
        box.appendChild(row);
        return row;
      });
      var others = (search.advertisers || 0) - search.groups.length;
      if (others > 0) {
        var more = copyOf('tpl-search-row');
        more.classList.add('is-more');
        write(part(more, 'name'), 'and ' + countOf(others, 'more advertiser'));
        write(part(more, 'meta'), '');
        box.appendChild(more);
        rows.push(more);
      }
      write(
        summary,
        joined([countOf(search.advertisers || search.groups.length, 'advertiser'), countOf(search.listed || 0, 'ad') + ' listed']),
      );

      function rest() {
        write(query, search.query);
        reveal(rows.concat([summary]), true);
      }

      rest();
      return {
        rest: rest,
        play: async function (run) {
          reveal(rows.concat([summary]), false);
          await run.wait(350);
          write(query, '');
          await run.wait(700);
          await typeInto(run, query, search.query, 75);
          await run.wait(500);
          reveal([summary], true);
          for (var index = 0; index < rows.length; index++) {
            await run.wait(260);
            reveal([rows[index]], true);
          }
          await run.wait(5200);
        },
      };
    },

    // The digest writes itself from the starts and stops of the last seven days.
    digest: function (root, data) {
      var box = part(root, 'lines');
      var channel = part(root, 'channel');
      var end = timeOf(data.readOn) || Date.now();
      var from = new Date(end - 7 * DAY_MS).toISOString().slice(0, 10);
      var pieces = [];
      data.stores.forEach(function (store) {
        if (pieces.length >= 6) return;
        var recent = store.events.filter(function (event) {
          return event.day > from && event.day <= data.readOn;
        });
        var stops = recent.filter(function (event) {
          return event.kind === 'stopped';
        });
        var starts = recent.filter(function (event) {
          return event.kind === 'started';
        });
        // Two lines that read the same say nothing more, so a label shows once.
        var seen = {};
        var unique = function (event) {
          var label = labelOf(event.creative);
          if (seen[label]) return false;
          seen[label] = true;
          return true;
        };
        stops = stops.filter(unique);
        starts = starts.filter(unique);
        var picked = stops.slice(0, 1).concat(starts.slice(0, 2 - Math.min(1, stops.length)));
        if (picked.length === 0) return;
        picked.sort(function (a, b) {
          return a.day < b.day ? -1 : a.day > b.day ? 1 : 0;
        });
        var name = copyOf('tpl-digest-store');
        write(name, store.name);
        box.appendChild(name);
        pieces.push(name);
        picked.forEach(function (event) {
          var line = copyOf('tpl-digest-line');
          var ran = daysBetween(event.creative.started, event.day);
          write(
            part(line, 'lead'),
            event.kind === 'stopped'
              ? 'Ad stopped after ' + (ran < 1 ? 'less than a day' : countOf(ran, 'day')) + ': '
              : 'New ad: ',
          );
          write(part(line, 'label'), labelOf(event.creative));
          box.appendChild(line);
          pieces.push(line);
        });
      });
      if (pieces.length === 0) {
        root.hidden = true;
        return null;
      }
      write(part(root, 'heading'), 'Weekly digest');
      write(part(root, 'period'), 'From ' + digestDate.format(end - 7 * DAY_MS) + ' to ' + digestDate.format(end));
      var turns = 0;

      function rest() {
        write(channel, 'Slack');
        reveal(pieces, true);
      }

      rest();
      return {
        rest: rest,
        play: async function (run) {
          reveal(pieces, false);
          channel.classList.add('is-waiting');
          await run.wait(450);
          turns += 1;
          write(channel, turns % 2 === 1 ? 'Email' : 'Slack');
          channel.classList.remove('is-waiting');
          await run.wait(500);
          for (var index = 0; index < pieces.length; index++) {
            reveal([pieces[index]], true);
            await run.wait(360);
          }
          await run.wait(5000);
        },
      };
    },

    // A question to an agent, and the answer it reads from the app.
    agent: function (root, data) {
      var question = part(root, 'question');
      var tool = part(root, 'tool');
      var answer = part(root, 'answer');
      var talks = [];

      // A product that is sold out while an ad that leads to it still runs.
      data.stores.some(function (store) {
        return store.products.some(function (product) {
          if (product.available) return false;
          var running = store.leadingTo(product).filter(function (creative) {
            return creative.live;
          })[0];
          if (!running) return false;
          talks.push({
            question: 'Is anything ' + store.name + ' advertises sold out?',
            answer:
              'Yes. ' +
              product.name +
              ' is sold out. The ad "' +
              labelOf(running) +
              '" still leads to it' +
              (running.versions > 1 ? ', in ' + versionsOf(running) : '') +
              ', running since ' +
              short(running.started) +
              '.',
          });
          return true;
        });
      });
      var first = data.stores[0] && data.stores[0].source;
      if (first && typeof first.likes === 'number') {
        talks.push({
          question: 'Who is behind the ads of ' + first.name + '?',
          answer:
            'A page with ' +
            compactNumber.format(first.likes) +
            ' likes' +
            (first.verified ? ', which Meta has verified.' : ', which is not verified.') +
            (first.instagram && typeof first.followers === 'number'
              ? ' Its Instagram account @' + first.instagram + ' has ' + compactNumber.format(first.followers) + ' followers.'
              : '') +
            (first.category ? ' Its category is ' + first.category + '.' : ''),
        });
      }
      if (talks.length === 0) {
        root.hidden = true;
        return null;
      }
      write(tool, 'get_competitor · no credits');

      function rest() {
        write(question, talks[0].question);
        write(answer, talks[0].answer);
        reveal([tool, answer], true);
      }

      rest();
      return {
        rest: rest,
        play: async function (run) {
          for (var index = 0; index < talks.length; index++) {
            reveal([tool, answer], false);
            await run.wait(350);
            write(question, '');
            write(answer, '');
            await run.wait(500);
            await typeInto(run, question, talks[index].question, 30);
            await run.wait(450);
            reveal([tool], true);
            await run.wait(800);
            reveal([answer], true);
            var words = talks[index].answer.split(' ');
            for (var at = 1; at <= words.length; at++) {
              write(answer, words.slice(0, at).join(' '));
              await run.wait(55);
            }
            await run.wait(5200);
          }
          reveal([tool, answer], false);
          await run.wait(350);
          rest();
        },
      };
    },

    // What a store costs, before it is added. The numbers are in the page, from the README's example.
    estimate: function (root) {
      var rows = Array.prototype.slice.call(root.querySelectorAll('.m-sum, .m-sum-note'));
      var numbers = rows.map(function (row) {
        return Array.prototype.map.call(row.querySelectorAll('[data-count]'), function (node) {
          return { node: node, target: Number(node.dataset.count) };
        });
      });

      function rest() {
        reveal(rows, true);
        numbers.forEach(function (own) {
          own.forEach(function (one) {
            write(one.node, wholeNumber.format(one.target));
          });
        });
      }

      rest();
      return {
        rest: rest,
        play: async function (run) {
          reveal(rows, false);
          await run.wait(500);
          for (var index = 0; index < rows.length; index++) {
            numbers[index].forEach(function (one) {
              write(one.node, '0');
            });
            reveal([rows[index]], true);
            await Promise.all(
              numbers[index].map(function (one) {
                return countUp(run, one.node, one.target, 620);
              }),
            );
            await run.wait(380);
          }
          await run.wait(5600);
        },
      };
    },
  };

  function buildDemos(data) {
    var toggle = byId('demos-toggle');
    var demos = [];
    Array.prototype.forEach.call(doc.querySelectorAll('[data-demo]'), function (root) {
      var make = demoMakers[root.dataset.demo];
      var demo = make ? make(root, data) : null;
      if (demo) demos.push({ root: root, demo: demo, runner: null, seen: false });
    });
    var paused = false;

    function begin(entry) {
      if (entry.runner) return;
      var run = makeRunner();
      entry.runner = run;
      run.hold('paused', paused);
      run.hold('hidden', doc.hidden);
      repeat(run, entry.demo.play, entry.demo.rest);
    }

    return {
      start: function () {
        toggle.hidden = false;
        var watch =
          'IntersectionObserver' in window
            ? new IntersectionObserver(
                function (entries) {
                  entries.forEach(function (seen) {
                    var entry = demos.find(function (one) {
                      return one.root === seen.target;
                    });
                    if (!entry || !entry.started) return;
                    if (seen.isIntersecting) begin(entry);
                    if (entry.runner) entry.runner.hold('away', !seen.isIntersecting);
                  });
                },
                { threshold: 0.35 },
              )
            : null;
        demos.forEach(function (entry) {
          entry.started = true;
          if (watch) watch.observe(entry.root);
          else begin(entry);
        });
        doc.addEventListener('visibilitychange', function () {
          demos.forEach(function (entry) {
            if (entry.runner) entry.runner.hold('hidden', doc.hidden);
          });
        });
        toggle.addEventListener('click', function () {
          paused = !paused;
          toggle.setAttribute('aria-pressed', paused ? 'true' : 'false');
          write(toggle, paused ? 'Play the demos' : 'Pause the demos');
          demos.forEach(function (entry) {
            if (entry.runner) entry.runner.hold('paused', paused);
          });
        });
      },
      stop: function () {
        toggle.hidden = true;
        demos.forEach(function (entry) {
          entry.started = false;
          if (entry.runner) entry.runner.stopped = true;
          else entry.demo.rest();
          entry.runner = null;
        });
      },
    };
  }

  // ----- The copy button of the quick start

  function wireCopy() {
    var button = byId('copy-start');
    var code = byId('start-code');
    if (!button || !code) return;

    function copied() {
      write(button, button.dataset.done);
      setTimeout(function () {
        write(button, button.dataset.label);
      }, 1600);
    }

    function copyBySelection() {
      var range = doc.createRange();
      range.selectNodeContents(code);
      var selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      try {
        if (doc.execCommand('copy')) copied();
      } catch (error) {
        // The text stays selected, so the visitor can copy it by hand.
      }
    }

    button.addEventListener('click', function () {
      var text = code.textContent;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(copied, copyBySelection);
      } else {
        copyBySelection();
      }
    });
  }

  // ----- Which data set, and the start of everything

  /**
   * Hands over the real set when real/data.js is there, and the default set
   * when it is not. The file is asked for with an <object> first: a missing
   * file then gives an error event and nothing in the console, which a script
   * tag would not manage.
   */
  function chooseData(done) {
    var sets = window.landingData || {};
    var wanted = new URLSearchParams(window.location.search).get('set');
    if (wanted === 'sample') return done(sets.sample);
    if (sets.real) return done(sets.real);

    var probe = doc.createElement('object');
    var settled = false;
    var timer = null;

    function settle(found) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      probe.remove();
      if (!found) return done(sets.sample);
      var script = doc.createElement('script');
      script.onload = function () {
        done((window.landingData && window.landingData.real) || sets.sample);
      };
      script.onerror = function () {
        done(sets.sample);
      };
      script.src = 'real/data.js';
      doc.head.appendChild(script);
    }

    probe.className = 'probe';
    probe.setAttribute('aria-hidden', 'true');
    probe.tabIndex = -1;
    probe.onload = function () {
      settle(true);
    };
    probe.onerror = function () {
      settle(false);
    };
    timer = setTimeout(function () {
      settle(false);
    }, 900);
    probe.data = 'real/data.js';
    doc.body.appendChild(probe);
  }

  function begin(raw) {
    if (!raw || !Array.isArray(raw.stores) || raw.stores.length === 0) return;
    var data = prepare(raw);
    var real = data.kind === 'real';
    doc.documentElement.dataset.set = real ? 'real' : 'sample';
    write(byId('data-note'), real ? 'Real stores, as read on ' + long(data.readOn) : 'Sample data: the stores are invented');
    var footer = byId('footer-note');
    if (real) {
      write(
        footer,
        'The stores in the sketch and the demos are real. Their names, ad texts and pictures are theirs and are shown as data. The stores have no tie to this project.',
      );
      footer.hidden = false;
    }

    var motion = !reducedMotion.matches;
    var sketch = buildSketch(data, motion);
    var demos = buildDemos(data);
    if (motion) {
      sketch.start();
      demos.start();
    }
    // A visitor who turns reduced motion on while the page is open gets the still page at once.
    var onChange = function () {
      if (!reducedMotion.matches) return;
      sketch.stop();
      demos.stop();
    };
    if (reducedMotion.addEventListener) reducedMotion.addEventListener('change', onChange);
    doc.documentElement.dataset.ready = 'true';
  }

  wireCopy();
  chooseData(begin);
})();
