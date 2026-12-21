// Tests for electron/playerChannels.ts — run via npm test.
// Covers the favorites-first cycling order for the IPTV player.
import assert from 'node:assert';
import {
  channelMatchesTvLanguageForCycling,
  filterChannelsForTvCycling,
  nextCycledChannel,
  orderChannelsForCycling,
} from '../electron/playerChannels.ts';

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`ok - ${name}`); };

const ch = (id, order, favorite = false) => ({
  id,
  streamUrl: `http://example.test/${id}.m3u8`,
  order,
  favorite,
});

// Catalog-style list: country-grouped by order, favorites scattered.
const catalog = [
  ch('us-1', 0),
  ch('us-2', 1, true),
  ch('us-3', 2),
  ch('gb-1', 3),
  ch('gb-2', 4, true),
  ch('de-1', 5),
];
const url = (id) => `http://example.test/${id}.m3u8`;
const walk = (list, startId, delta, steps) => {
  const seen = [];
  let current = url(startId);
  for (let i = 0; i < steps; i += 1) {
    const next = nextCycledChannel(list, current, delta);
    seen.push(next.id);
    current = next.streamUrl;
  }
  return seen;
};

check('ordering puts favorites first, each group in list order', () => {
  assert.deepEqual(
    orderChannelsForCycling(catalog).map((c) => c.id),
    ['us-2', 'gb-2', 'us-1', 'us-3', 'gb-1', 'de-1']
  );
});

check('Right walks favorites first, then the rest of the list', () => {
  assert.deepEqual(walk(catalog, 'us-2', 1, 5), ['gb-2', 'us-1', 'us-3', 'gb-1', 'de-1']);
});

check('Right wraps from the last non-favorite to the first favorite', () => {
  assert.equal(nextCycledChannel(catalog, url('de-1'), 1).id, 'us-2');
});

check('Left mirrors the same combined list', () => {
  assert.deepEqual(walk(catalog, 'us-1', -1, 3), ['gb-2', 'us-2', 'de-1']);
  assert.equal(nextCycledChannel(catalog, url('us-2'), -1).id, 'de-1');
});

check('a current non-favorite continues into the rest, then wraps to favorites', () => {
  assert.deepEqual(walk(catalog, 'gb-1', 1, 3), ['de-1', 'us-2', 'gb-2']);
});

check('no favorites: plain list order, unchanged', () => {
  const plain = [ch('a', 0), ch('b', 1), ch('c', 2)];
  assert.deepEqual(walk(plain, 'a', 1, 3), ['b', 'c', 'a']);
  assert.deepEqual(walk(plain, 'a', -1, 2), ['c', 'b']);
});

check('current channel missing from the list starts at the first favorite', () => {
  assert.equal(nextCycledChannel(catalog, url('gone'), 1).id, 'us-2');
  assert.equal(nextCycledChannel(catalog, undefined, -1).id, 'us-2');
  const plain = [ch('a', 0), ch('b', 1)];
  assert.equal(nextCycledChannel(plain, url('gone'), 1).id, 'a');
});

check('empty list cycles to nothing', () => {
  assert.equal(nextCycledChannel([], url('a'), 1), null);
});

check('missing order fields sort as 0 without dropping channels', () => {
  const list = [{ id: 'x', streamUrl: url('x') }, ch('y', 5, true), ch('z', 1)];
  assert.deepEqual(orderChannelsForCycling(list).map((c) => c.id), ['y', 'x', 'z']);
});

check('TV cycling filter: language data, index, country fallback, favorites', () => {
  const de = { ...ch('de-x', 0), countryCode: 'DE', channelOrigin: 'catalog' };
  const dwEn = { ...ch('dw-en', 1), countryCode: 'DE', channelOrigin: 'catalog' };
  const us = { ...ch('us-x', 2), countryCode: 'US', channelOrigin: 'catalog' };
  const favDe = { ...ch('fav-de', 3, true), countryCode: 'DE', channelOrigin: 'catalog' };
  const userDe = { ...ch('user-de', 4), countryCode: 'DE', channelOrigin: 'user' };
  const tagged = { ...ch('tagged', 5), countryCode: 'DE', languages: ['en'], channelOrigin: 'catalog' };
  const index = new Set([url('dw-en')]);
  // Index loaded: catalog DE excluded unless indexed/tagged/favorite;
  // user channels fall back to country (DE not English → excluded).
  assert.equal(channelMatchesTvLanguageForCycling(de, 'en', index), false);
  assert.equal(channelMatchesTvLanguageForCycling(dwEn, 'en', index), true);
  assert.equal(channelMatchesTvLanguageForCycling(us, 'en', index), false);
  assert.equal(channelMatchesTvLanguageForCycling(favDe, 'en', index), true);
  assert.equal(channelMatchesTvLanguageForCycling(userDe, 'en', index), false);
  assert.equal(channelMatchesTvLanguageForCycling(tagged, 'en', index), true);
  // No index: country fallback decides (US in, DE out).
  assert.equal(channelMatchesTvLanguageForCycling(us, 'en', null), true);
  assert.equal(channelMatchesTvLanguageForCycling(de, 'en', null), false);
});

check('TV cycling filter keeps the playing channel and never dead-ends', () => {
  const list = [
    { ...ch('de-1', 0), countryCode: 'DE', channelOrigin: 'catalog' },
    { ...ch('us-1', 1), countryCode: 'US', channelOrigin: 'catalog' },
    { ...ch('gb-1', 2), countryCode: 'GB', channelOrigin: 'catalog' },
  ];
  const filtered = filterChannelsForTvCycling(list, url('de-1'), 'en', null);
  assert.deepEqual(filtered.map((c) => c.id), ['de-1', 'us-1', 'gb-1']);
  // Surfing from the kept channel lands on a filtered neighbor.
  assert.equal(nextCycledChannel(filtered, url('de-1'), 1).id, 'us-1');
  const none = filterChannelsForTvCycling([list[0]], url('de-1'), 'en', null);
  assert.deepEqual(none.map((c) => c.id), ['de-1']);
});

console.log(`\n${passed} playerchannels tests passed`);
