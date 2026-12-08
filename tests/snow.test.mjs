import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../static/snow.js', import.meta.url), 'utf8');
const key = 'holiday-snow-drift-v2';

function browser(storage = new Map(), { reduced = false, blocked = false, locks, clock = { now: 1800000000000 } } = {}) {
  const listeners = {};
  const rectangles = [];
  const callbacks = new Map();
  let frameId = 0;
  const context = {
    setTransform() {}, clearRect() { rectangles.length = 0; },
    fillRect(...rectangle) { rectangles.push(rectangle); }
  };
  const canvas = { style: {}, setAttribute() {}, getContext: () => context };
  const listen = (name, callback) => { listeners[name] = callback; };
  const document = { hidden: false, body: { appendChild() {} }, createElement: () => canvas, addEventListener: listen };
  const window = {
    innerWidth: 960, innerHeight: 600, devicePixelRatio: 1, navigator: { locks },
    matchMedia: () => ({ matches: reduced, addEventListener: listen }),
    addEventListener: listen,
    localStorage: {
      getItem(name) { if (blocked) throw new Error('blocked'); return storage.get(name) ?? null; },
      setItem(name, value) { if (blocked) throw new Error('blocked'); storage.set(name, value); }
    }
  };
  vm.runInNewContext(source, {
    window, document, Math: Object.assign(Object.create(Math), { random: () => 0.5 }),
    Date: class extends Date { static now() { return clock.now; } },
    requestAnimationFrame(callback) { callbacks.set(++frameId, callback); return frameId; },
    cancelAnimationFrame(id) { callbacks.delete(id); }
  });
  return {
    window, document, listeners, rectangles, callbacks,
    frame(time) {
      const current = [...callbacks.values()];
      callbacks.clear();
      current.forEach(callback => callback(time));
    },
    run() {
      for (let time = 1; time <= 40001; time += 40) {
        this.frame(time);
      }
    }
  };
}

const depths = storage => JSON.parse(storage.get(key)).depths;
const total = storage => depths(storage).reduce((sum, depth) => sum + depth, 0);

test('flakes accumulate, persist between sessions, and stay bounded', () => {
  const storage = new Map();
  browser(storage).run();
  assert.ok(total(storage) > 0);
  assert.ok(depths(storage).every(depth => depth >= 0 && depth <= 16));
  const next = browser(storage, { reduced: true });
  assert.ok(next.rectangles.length > 0);
  assert.equal(next.callbacks.size, 0);
  const before = total(storage);
  browser(storage).run();
  assert.ok(total(storage) > before);
});

test('existing tabs redraw saved snow, including in reduced-motion mode', () => {
  const storage = new Map();
  const other = browser(storage, { reduced: true });
  assert.equal(other.rectangles.length, 0);
  browser(storage).run();
  other.listeners.storage({ key });
  assert.ok(other.rectangles.length > 0);
  const depth = other.rectangles[0][3];
  other.window.innerWidth = 400;
  other.listeners.resize();
  assert.equal(other.rectangles[0][3], depth);
});

test('concurrent tabs serialize deposits without losing either contribution', async () => {
  const storage = new Map();
  let queue = Promise.resolve();
  const locks = { request(name, callback) { queue = queue.then(callback); return queue; } };
  const first = browser(storage, { locks });
  const second = browser(storage, { locks });
  first.run();
  second.run();
  await new Promise(resolve => setImmediate(resolve));
  const separate = new Map();
  browser(separate).run();
  assert.ok(Math.abs(total(storage) - 2 * total(separate)) < 0.00001);
});

test('corrupt or unavailable storage does not interrupt snowfall', () => {
  const storage = new Map([[key, '{invalid']]);
  browser(storage).run();
  assert.ok(total(storage) > 0);
  const blocked = browser(new Map(), { blocked: true });
  assert.doesNotThrow(() => blocked.run());
  assert.ok(blocked.rectangles.some(rectangle => rectangle[1] > 590));
});

test('hidden pages pause and restored pages resume snowfall', () => {
  const page = browser();
  assert.equal(page.callbacks.size, 1);
  page.document.hidden = true;
  page.listeners.visibilitychange();
  assert.equal(page.callbacks.size, 0);
  page.document.hidden = false;
  page.listeners.visibilitychange();
  assert.equal(page.callbacks.size, 1);
  page.listeners.pagehide();
  assert.equal(page.callbacks.size, 0);
  page.listeners.pageshow();
  assert.equal(page.callbacks.size, 1);
});

test('returning visitors do not restore the old permanent snowbank', () => {
  const storage = new Map([['holiday-snow-drift-v1', JSON.stringify({ version: 1, depths: Array(96).fill(40) })]]);
  const page = browser(storage, { reduced: true });
  assert.equal(page.rectangles.length, 0);
  assert.equal(page.callbacks.size, 0);
});

test('saved snow melts between visits and disappears after thirty minutes', () => {
  const clock = { now: 1800000000000 };
  const saved = updatedAt => new Map([[key, JSON.stringify({ version: 2, depths: Array(96).fill(8), updatedAt })]]);
  const recent = browser(saved(clock.now - 4 * 60 * 1000), { reduced: true, clock });
  assert.equal(recent.rectangles[0][3], 6);
  const expired = browser(saved(clock.now - 30 * 60 * 1000), { reduced: true, clock });
  assert.equal(expired.rectangles.length, 0);
});

test('visible snow also melts without a page reload', () => {
  const clock = { now: 1800000000000 };
  const storage = new Map([[key, JSON.stringify({ version: 2, depths: Array(96).fill(8), updatedAt: clock.now })]]);
  const page = browser(storage, { clock });
  assert.equal(page.rectangles[0][3], 8);
  clock.now += 2 * 60 * 1000;
  page.frame(1);
  assert.equal(page.rectangles[0][3], 7);
  clock.now += 30 * 60 * 1000;
  page.frame(41);
  assert.ok(page.rectangles.length > 0, 'falling flakes still render');
  assert.ok(page.rectangles.every(rectangle => rectangle[1] < 584), 'the bottom drift has melted away');
});

test('new deposits do not resurrect the unmelted snow from an older tab', () => {
  const clock = { now: 1800000000000 };
  const storage = new Map([[key, JSON.stringify({ version: 2, depths: Array(96).fill(4), updatedAt: clock.now })]]);
  const page = browser(storage, { clock });
  clock.now += 2 * 60 * 1000;
  page.run();
  const fresh = new Map();
  browser(fresh, { clock }).run();
  assert.ok(Math.abs(total(storage) - (3 * 96 + total(fresh))) < 0.00001);
});

test('invalid or future timestamps cannot restore a full layer', () => {
  const clock = { now: 1800000000000 };
  for (const updatedAt of [undefined, null, 0, 'yesterday', clock.now + 1]) {
    const storage = new Map([[key, JSON.stringify({ version: 2, depths: Array(96).fill(40), updatedAt })]]);
    assert.equal(browser(storage, { reduced: true, clock }).rectangles.length, 0);
  }
});
