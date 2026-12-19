// Logic tests for src/utils/m3u.ts — run: ./node_modules/.bin/esbuild tests/m3u.test.mjs --bundle --platform=node --format=esm --outfile=/tmp/m3u-test.bundle.mjs && node /tmp/m3u-test.bundle.mjs
import assert from 'node:assert';
import {
  parseM3u,
  groupChannelsByCountry,
  filterNewChannels,
  snapshotKeyForUrl,
  countryGroupRank,
  nameFromStreamUrl,
  defaultCountryForLanguage,
  ALL_COUNTRIES,
} from '../src/utils/m3u.ts';

let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

const sample = `#EXTM3U x-tvg-url="https://example.com/epg.xml"
#EXTINF:-1 tvg-id="ABCNews.us" tvg-logo="https://img.example/abc.png" group-title="News",ABC News
https://streams.example/abc/index.m3u8
#EXTINF:-1 tvg-id="DWEnglish.de" tvg-logo="https://img.example/dw.png" group-title="News",DW English
https://streams.example/dw/index.m3u8
#EXTINF:-1 tvg-id="France24.fr" group-title="News",France 24, English
https://streams.example/f24/index.m3u8
#EXTINF:-1 tvg-country="JP" tvg-logo="https://img.example/nhk.png" group-title="General",NHK World
https://streams.example/nhk/index.m3u8
#EXTINF:-1 group-title="Misc",Mystery Channel
https://streams.example/mystery/index.m3u8
#EXTINF:-1 tvg-id="Broken.us",Broken Entry Without URL
#EXTINF:-1 tvg-id="ZDF.de" group-title="General",ZDF
https://streams.example/zdf/index.m3u8
#EXTINF:-1 tvg-id="Arte.de" group-title="Culture",Arte
https://streams.example/arte/index.m3u8
not-a-url-line
`;

check('parseM3u parses entries with attrs', () => {
  const channels = parseM3u(sample);
  assert.equal(channels.length, 7);
  const abc = channels.find((c) => c.name === 'ABC News');
  assert.equal(abc.countryCode, 'US');
  assert.equal(abc.countryName, 'United States');
  assert.equal(abc.logoUrl, 'https://img.example/abc.png');
  assert.equal(abc.category, 'News');
});

check('parseM3u handles commas in names and tvg-country', () => {
  const channels = parseM3u(sample);
  const f24 = channels.find((c) => c.streamUrl.includes('f24'));
  assert.equal(f24.name, 'France 24, English');
  assert.equal(f24.countryCode, 'FR');
  const nhk = channels.find((c) => c.name === 'NHK World');
  assert.equal(nhk.countryCode, 'JP');
  assert.equal(nhk.countryName, 'Japan');
});

check('parseM3u keeps unknown-country channels', () => {
  const channels = parseM3u(sample);
  const mystery = channels.find((c) => c.name === 'Mystery Channel');
  assert.equal(mystery.countryCode, undefined);
});

check('country ordering: US, EU alphabetical, rest, unknown last', () => {
  const channels = parseM3u(sample).map((c) => ({ title: c.name, countryCode: c.countryCode, countryName: c.countryName }));
  const groups = groupChannelsByCountry(channels);
  assert.deepEqual(groups.map((g) => g.code), ['US', 'FR', 'DE', 'JP', 'ZZ']);
  assert.deepEqual(groups.map((g) => g.name), ['United States', 'France', 'Germany', 'Japan', 'International']);
});

check('channels alphabetical within a country', () => {
  const channels = parseM3u(sample).map((c) => ({ title: c.name, countryCode: c.countryCode, countryName: c.countryName }));
  const de = groupChannelsByCountry(channels).find((g) => g.code === 'DE');
  assert.deepEqual(de.channels.map((c) => c.title), ['Arte', 'DW English', 'ZDF']);
});

check('countryGroupRank values', () => {
  assert.equal(countryGroupRank('US'), 0);
  assert.equal(countryGroupRank('DE'), 1);
  assert.equal(countryGroupRank('FR'), 1);
  assert.equal(countryGroupRank('JP'), 2);
  assert.equal(countryGroupRank('GB'), 2);
  assert.equal(countryGroupRank(undefined), 3);
});

check('filterNewChannels dedupes against existing and within incoming', () => {
  const incoming = parseM3u(sample);
  const existing = new Set(['https://streams.example/abc/index.m3u8']);
  const fresh = filterNewChannels(incoming, existing);
  assert.equal(fresh.length, 6);
  assert.ok(!fresh.some((c) => c.streamUrl.includes('/abc/')));
  const withDup = [...incoming, incoming[0]];
  assert.equal(filterNewChannels(withDup, new Set()).length, 7);
});

check('add-defaults twice yields no duplicates (second run adds 0)', () => {
  const catalog = parseM3u(sample);
  const first = filterNewChannels(catalog, new Set());
  const existing = new Set(first.map((c) => c.streamUrl));
  const second = filterNewChannels(catalog, existing);
  assert.equal(second.length, 0);
});

check('snapshotKeyForUrl is stable, hex, URL-sensitive', () => {
  const a = snapshotKeyForUrl('https://streams.example/abc/index.m3u8');
  const b = snapshotKeyForUrl('https://streams.example/abc/index.m3u8');
  const c = snapshotKeyForUrl('https://streams.example/dw/index.m3u8');
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^[a-f0-9]{32}$/);
});

check('nameFromStreamUrl derives a readable name', () => {
  assert.equal(nameFromStreamUrl('https://cdn.example.com/live/news-hd.m3u8'), 'cdn.example.com — news hd');
  assert.equal(nameFromStreamUrl('not a url'), 'Channel');
});

check('defaultCountryForLanguage maps language to home country', () => {
  const codes = ['US', 'ES', 'DE', 'FR', 'JP', 'SA', 'ZZ'];
  assert.equal(defaultCountryForLanguage('en', codes), 'US');
  assert.equal(defaultCountryForLanguage('es', codes), 'ES');
  assert.equal(defaultCountryForLanguage('de', codes), 'DE');
  assert.equal(defaultCountryForLanguage('ja', codes), 'JP');
  assert.equal(defaultCountryForLanguage('ar', codes), 'SA');
});

check('defaultCountryForLanguage falls back to All countries', () => {
  assert.equal(defaultCountryForLanguage('ko', ['US', 'DE']), ALL_COUNTRIES);
  assert.equal(defaultCountryForLanguage('en', []), ALL_COUNTRIES);
  assert.equal(defaultCountryForLanguage('xx', ['US']), 'US');
});

check('favorites sort first within their country group, then by title', () => {
  const list = [
    { title: 'Alpha', countryCode: 'US', countryName: 'United States' },
    { title: 'Zulu Fav', countryCode: 'US', countryName: 'United States', favorite: true },
    { title: 'Beta', countryCode: 'US', countryName: 'United States' },
    { title: 'Mid Fav', countryCode: 'US', countryName: 'United States', favorite: true },
    { title: 'Gamma', countryCode: 'DE', countryName: 'Germany' },
    { title: 'Yankee Fav', countryCode: 'DE', countryName: 'Germany', favorite: true },
  ];
  const groups = groupChannelsByCountry(list);
  const us = groups.find((g) => g.code === 'US');
  assert.deepEqual(us.channels.map((c) => c.title), ['Mid Fav', 'Zulu Fav', 'Alpha', 'Beta']);
  const de = groups.find((g) => g.code === 'DE');
  assert.deepEqual(de.channels.map((c) => c.title), ['Yankee Fav', 'Gamma']);
});

check('favorites stay first after a search-style filter', () => {
  const list = [
    { title: 'News One', countryCode: 'US', countryName: 'United States' },
    { title: 'News Fav', countryCode: 'US', countryName: 'United States', favorite: true },
    { title: 'Sports', countryCode: 'US', countryName: 'United States' },
  ];
  const filtered = list.filter((c) => c.title.toLowerCase().includes('news'));
  const groups = groupChannelsByCountry(filtered);
  assert.deepEqual(groups[0].channels.map((c) => c.title), ['News Fav', 'News One']);
});

console.log(`\n${passed} checks passed`);
