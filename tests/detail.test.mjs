// Round-3 detail-page logic tests — run via npm test.
// Covers: playtime accumulation + monthly recap shape, progress
// transitions, summary truncation, bumper order/counter, A–Z
// jumps, media-rail order, Steam/ProtonDB parsing + cache
// validation, state validation of the new fields, MAME/CPS-2
// detection, and the Consolized built-in theme.
import assert from 'node:assert/strict';
import {
  accumulatePlaytime,
  appendPlaySession,
  applyProgress,
  azAvailableLetters,
  azJumpIndex,
  bumperCounter,
  bumperIndex,
  formatPlaytime,
  isFullDetail,
  isGamesTab,
  mediaRailCards,
  monthlyRecap,
  progressOf,
  steamAppIdOf,
  truncateSummary,
} from '../src/utils/detail.ts';
import {
  parseProtonDbSummary,
  parseSteamAppDetails,
  validateItemMetadata,
  validateProtonDbInfo,
} from '../electron/metadataParse.ts';
import { validateState } from '../electron/stateValidation.ts';
import {
  ACH_TTL,
  cacheFresh,
  findRaGameByHash,
  isAllowedAchievementIconUrl,
  mergeSteamAchievements,
  parseRaGameList,
  parseRaLeaderboardEntries,
  parseRaLeaderboards,
  parseRaProgress,
  parseSteamGlobal,
  parseSteamPlayer,
  parseSteamSchema,
  raConsoleCandidates,
  romHeaderSkip,
  validateAchievementData,
} from '../electron/achievementsParse.ts';
import { buildMameArgv, cps2SetName, mameSetName } from '../electron/resolvers.ts';
import { coverKindFor, resolveCoverFetchRequest } from '../electron/coverFetchPolicy.ts';
import { BUILTIN_THEMES, resolveTheme } from '../electron/themePacks.ts';

let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

/* --- Playtime --- */

check('playtime accumulates across sessions', () => {
  const a = accumulatePlaytime({ playtimeSeconds: 3600, lastPlayedAt: 100 }, 1800, 200);
  assert.equal(a.playtimeSeconds, 5400);
  assert.equal(a.lastPlayedAt, 200);
  const b = accumulatePlaytime(a, 60.9, 300);
  assert.equal(b.playtimeSeconds, 5460);
});

check('playtime rejects junk sessions', () => {
  assert.equal(accumulatePlaytime({}, -50, 0).playtimeSeconds, 0);
  assert.equal(accumulatePlaytime({ playtimeSeconds: 10 }, NaN, 0).playtimeSeconds, 10);
  assert.equal(formatPlaytime(3661), '1h 1m');
  assert.equal(formatPlaytime(0), '');
  assert.equal(formatPlaytime(45), '<1m');
});

check('play log appends and caps', () => {
  let log = appendPlaySession(undefined, { itemId: 'a', startedAt: 1, seconds: 10 });
  log = appendPlaySession(log, { itemId: 'b', startedAt: 2, seconds: 20 });
  assert.equal(log.length, 2);
  const big = Array.from({ length: 6000 }, (_, i) => ({ itemId: 'x', startedAt: i, seconds: 1 }));
  assert.equal(appendPlaySession(big, { itemId: 'y', startedAt: 9, seconds: 1 }).length, 5000);
});

check('monthly recap groups by item and month', () => {
  const jan = new Date(2026, 0, 15).getTime();
  const feb = new Date(2026, 1, 3).getTime();
  const recap = monthlyRecap(
    [
      { itemId: 'a', startedAt: jan, seconds: 3600 },
      { itemId: 'a', startedAt: jan + 1000, seconds: 1800 },
      { itemId: 'b', startedAt: jan, seconds: 600 },
      { itemId: 'a', startedAt: feb, seconds: 9999 },
    ],
    2026,
    1
  );
  assert.equal(recap.totalSeconds, 6000);
  assert.equal(recap.sessionCount, 3);
  assert.deepEqual(recap.byItem[0], { itemId: 'a', seconds: 5400 });
});

/* --- Progress (5b) --- */

check('progress defaults and transitions', () => {
  assert.equal(progressOf({}), 'not-started');
  assert.equal(progressOf({ progress: 'bogus' }), 'not-started');
  assert.deepEqual(applyProgress({}, 'in-progress'), { progress: 'in-progress' });
  assert.deepEqual(applyProgress({ progress: 'in-progress' }, 'completed'), {
    progress: 'completed',
  });
  assert.deepEqual(applyProgress({ progress: 'completed' }, 'not-started'), {
    progress: 'not-started',
  });
});

/* --- Summary (3b) --- */

check('summary truncates at a word boundary', () => {
  const long = 'word '.repeat(100).trim();
  const out = truncateSummary(long);
  assert.ok(out.length <= 281);
  assert.ok(out.endsWith('…'));
  assert.equal(truncateSummary('short text'), 'short text');
  assert.equal(truncateSummary(undefined), '');
});

/* --- Bumpers (6a) --- */

check('bumper flips wrap and counter formats', () => {
  assert.equal(bumperIndex(0, 1, 144), 1);
  assert.equal(bumperIndex(143, 1, 144), 0);
  assert.equal(bumperIndex(0, -1, 144), 143);
  assert.equal(bumperIndex(5, 1, 0), -1);
  assert.equal(bumperCounter(111, 144), '112/144');
  assert.equal(bumperCounter(0, 0), '');
});

/* --- A–Z (7b) --- */

check('az jump finds first title per letter, ignoring articles', () => {
  const titles = ['Celeste', 'The Elder Scrolls V: Skyrim', 'Hades', 'Zelda-like'];
  assert.equal(azJumpIndex(titles, 'E'), 1);
  assert.equal(azJumpIndex(titles, 'C'), 0);
  assert.equal(azJumpIndex(titles, 'Q'), -1);
  const letters = azAvailableLetters(titles);
  assert.ok(letters.has('E') && letters.has('H') && !letters.has('Q'));
});

/* --- Media rail (4) --- */

check('media rail order is Manual, Controls, Achievements, High Scores; empties hidden', () => {
  assert.deepEqual(
    mediaRailCards({ manualPath: '/x.pdf', controlsImagePath: '/c.png', hasAchievements: true, hasHighScores: true }),
    ['manual', 'controls', 'achievements', 'high-scores']
  );
  assert.deepEqual(mediaRailCards({ hasAchievements: true }), ['achievements']);
  assert.deepEqual(mediaRailCards({}), []);
});

/* --- Detail scope (2a) --- */

check('full vs light detail scope and games-tab detection', () => {
  assert.ok(isFullDetail({ sourceType: 'steam' }));
  assert.ok(isFullDetail({ sourceType: 'movie' }));
  assert.ok(!isFullDetail({ sourceType: 'music' }));
  assert.ok(!isFullDetail({ sourceType: 'channel' }));
  assert.ok(isGamesTab([{ sourceType: 'movie' }, { sourceType: 'emulator' }]));
  assert.ok(!isGamesTab([{ sourceType: 'movie' }]));
  assert.equal(steamAppIdOf({ targetPath: 'steam://rungameid/489830', id: 'x' }), '489830');
  assert.equal(steamAppIdOf({ targetPath: '/roms/a.sfc', id: 'x' }), null);
});

/* --- Steam metadata parsing --- */

const SKYRIM_PAYLOAD = {
  489830: {
    success: true,
    data: {
      name: 'The Elder Scrolls V: Skyrim Special Edition',
      short_description:
        'Winner of more than 200 Game of the Year Awards, Skyrim Special Edition brings the epic fantasy to life in stunning detail.',
      developers: ['Bethesda Game Studios'],
      genres: [
        { id: '1', description: 'Action' },
        { id: '25', description: 'Adventure' },
        { id: '3', description: 'RPG' },
      ],
      release_date: { coming_soon: false, date: '27 Oct, 2016' },
      metacritic: { score: 81 },
      header_image: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/489830/header.jpg',
      capsule_imagev5: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/489830/capsule_184x69.jpg',
      screenshots: [
        { id: 0, path_full: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/489830/ss_1.jpg' },
      ],
    },
  },
};

check('steam appdetails parses into detail metadata', () => {
  const meta = parseSteamAppDetails(SKYRIM_PAYLOAD, '489830');
  assert.ok(meta);
  assert.deepEqual(meta.genres, ['Action', 'Adventure', 'RPG']);
  assert.deepEqual(meta.developers, ['Bethesda Game Studios']);
  assert.equal(meta.releaseYear, 2016);
  assert.equal(meta.rating, '81');
  assert.ok(meta.fanartUrl.includes('ss_1.jpg'));
  assert.ok(meta.summary.includes('Game of the Year'));
  assert.equal(parseSteamAppDetails(SKYRIM_PAYLOAD, '999'), null);
  assert.equal(parseSteamAppDetails(null, '489830'), null);
  assert.equal(parseSteamAppDetails({ 1: { success: false } }, '1'), null);
});

check('metadata cache validation bounds and drops junk', () => {
  const ok = validateItemMetadata({
    summary: 'x'.repeat(2000),
    genres: ['RPG', 42, 'Action'],
    developers: ['Bethesda'],
    rating: 'Very Positive',
    releaseYear: 2016,
    fanartUrl: 'https://example.com/a.jpg',
    logoUrl: '/home/user/.config/nassau/cover-cache/abc123.jpg',
    source: 'steam',
    fetchedAt: 123,
    evil: 'drop me',
  });
  assert.equal(ok.summary.length, 600);
  assert.deepEqual(ok.genres, ['RPG', 'Action']);
  // B19: persisted metadata art is local-only; https is dropped.
  assert.equal(ok.fanartUrl, undefined);
  assert.equal(ok.logoUrl, '/home/user/.config/nassau/cover-cache/abc123.jpg');
  assert.equal(ok.evil, undefined);
  assert.equal(validateItemMetadata('nope'), null);
});

check('protondb parsing allowlists tiers', () => {
  assert.deepEqual(parseProtonDbSummary({ tier: 'gold', trendingTier: 'platinum' }, '489830'), {
    appId: '489830',
    tier: 'gold',
    trendingTier: 'platinum',
  });
  assert.equal(parseProtonDbSummary({ tier: 'borked' }, '1085660').tier, 'borked');
  assert.equal(parseProtonDbSummary({ tier: 'script' }, '1'), null);
  assert.equal(validateProtonDbInfo({ appId: 'x', tier: 'gold' }), null);
  assert.equal(validateProtonDbInfo({ appId: '489830', tier: 'GOLD', fetchedAt: 5 }).tier, 'gold');
});

/* --- State validation of round-3 fields --- */

function baseState(itemExtra) {
  return {
    tabs: [{ id: 'tab-games', name: 'Games', icon: 'gamepad' }],
    subsections: [],
    items: [
      {
        id: 'item-1',
        tabId: 'tab-games',
        subsectionId: null,
        title: 'Skyrim',
        sourceType: 'steam',
        targetPath: 'steam://rungameid/489830',
        order: 0,
        createdAt: 1,
        ...itemExtra,
      },
    ],
    recent: [],
    activeTabId: 'tab-games',
    activeSubsectionId: null,
    sortMode: 'custom',
    display: {},
    trim: {},
    audio: {},
  };
}

check('state validation keeps bounded detail fields', () => {
  const out = validateState(
    baseState({
      progress: 'in-progress',
      playtimeSeconds: 999999999999,
      lastPlayedAt: 42,
      manualPath: '/home/user/manuals/skyrim.pdf',
      controlsImagePath: '/home/user/controls.png',
      setHealth: 'DAT verify: 42/42 files OK',
      missingBios: 'qsound.zip',
      missingEmulatorId: 'mame',
      metadata: { summary: 'A summary', source: 'steam', fetchedAt: 7 },
      protondb: { appId: '489830', tier: 'gold', fetchedAt: 7 },
    })
  );
  const item = out.items[0];
  assert.equal(item.progress, 'in-progress');
  assert.ok(item.playtimeSeconds <= 100 * 365 * 24 * 3600);
  assert.equal(item.manualPath, '/home/user/manuals/skyrim.pdf');
  assert.equal(item.metadata.summary, 'A summary');
  assert.equal(item.protondb.tier, 'gold');
});

check('state validation drops crafted detail fields', () => {
  const out = validateState(
    baseState({
      progress: 'hidden',
      manualPath: '/etc/passwd',
      controlsImagePath: '/home/user/run.sh',
      missingEmulatorId: 'mame; rm -rf /',
      metadata: { fanartUrl: 'file:///etc/passwd', source: 'steam', fetchedAt: 1 },
      protondb: { appId: '489830', tier: 'pwned' },
    })
  );
  const item = out.items[0];
  assert.equal(item.progress, undefined);
  assert.equal(item.manualPath, undefined);
  assert.equal(item.controlsImagePath, undefined);
  assert.equal(item.missingEmulatorId, undefined);
  assert.equal(item.metadata.fanartUrl, undefined);
  assert.equal(item.protondb, undefined);
});

check('state validation bounds play log and detail settings', () => {
  const state = baseState({});
  state.playLog = [
    { itemId: 'item-1', startedAt: 10, seconds: 60 },
    { itemId: 'ghost', startedAt: 10, seconds: 60 },
    { itemId: 'item-1', startedAt: -5, seconds: 999999999 },
  ];
  state.detailSettings = {
    raUsername: 'player_one',
    steamId: '76561198000000000',
    raApiKey: 'abc123XYZ456',
    steamApiKey: 'bad key with spaces',
    raApiKeyEnc: 'enc:v1:QUJDRA==',
    steamApiKeyEnc: 'enc:v1:not base64!',
    raKeySet: true,
    steamKeySet: 'yes',
  };
  state.display = { screensaverDelayMin: 9999 };
  const out = validateState(state);
  assert.equal(out.playLog.length, 2);
  assert.ok(out.playLog[1].seconds <= 7 * 24 * 3600);
  assert.equal(out.detailSettings.raUsername, 'player_one');
  assert.equal(out.detailSettings.steamId, '76561198000000000');
  assert.equal(out.detailSettings.raApiKey, 'abc123XYZ456');
  assert.equal(out.detailSettings.steamApiKey, undefined);
  assert.equal(out.detailSettings.raApiKeyEnc, 'enc:v1:QUJDRA==');
  assert.equal(out.detailSettings.steamApiKeyEnc, undefined);
  assert.equal(out.detailSettings.raKeySet, true);
  assert.equal(out.detailSettings.steamKeySet, undefined);
  assert.equal(out.display.screensaverDelayMin, 120);
});

/* --- Achievements: RA + Steam fixture parsing --- */

const RA_HASH = '0123456789abcdef0123456789abcdef';

check('ra game list parses and hash matching is exact', () => {
  const list = parseRaGameList([
    { ID: 355, Title: 'Chrono Trigger', Hashes: [RA_HASH.toUpperCase(), 'not-a-hash'] },
    { ID: 'bad', Title: 'Skip me', Hashes: [] },
    null,
  ]);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].hashes, [RA_HASH]);
  assert.equal(findRaGameByHash(list, RA_HASH.toUpperCase())?.id, 355);
  assert.equal(findRaGameByHash(list, 'f'.repeat(32)), null);
  assert.equal(findRaGameByHash(list, 'short'), null);
});

check('ra progress parses unlocks, badges, and points', () => {
  const data = parseRaProgress(
    {
      Title: 'Chrono Trigger',
      Achievements: {
        101: {
          ID: 101,
          Title: 'Millennial Fair',
          Description: 'Win the drinking contest',
          Points: 5,
          BadgeName: '12345',
          DateEarned: '2026-12-08 20:11:00',
        },
        102: {
          ID: 102,
          Title: 'The Fated Hour',
          Description: 'Defeat Lavos',
          Points: 50,
          BadgeName: '67890',
        },
      },
    },
    123
  );
  assert.ok(data);
  assert.equal(data.provider, 'ra');
  assert.equal(data.status, 'ok');
  assert.equal(data.total, 2);
  assert.equal(data.unlocked, 1);
  assert.equal(data.rows[0].unlocked, true);
  assert.equal(data.rows[0].iconUrl, 'https://media.retroachievements.org/Badge/12345.png');
  assert.equal(data.rows[1].iconUrl, 'https://media.retroachievements.org/Badge/67890_lock.png');
  assert.equal(parseRaProgress({ message: 'Unauthenticated.' }, 1), null);
});

check('ra leaderboards parse into high-score rows', () => {
  assert.deepEqual(parseRaLeaderboards({ Results: [{ ID: 9, Title: 'Fastest Lavos' }, { ID: 0 }] }), [
    { id: 9, title: 'Fastest Lavos' },
  ]);
  assert.deepEqual(
    parseRaLeaderboardEntries({
      Results: [
        { Rank: 1, User: 'SpeedRunner99', FormattedScore: '2:41:07', Score: 9667 },
        { User: '', Score: 12 },
      ],
    }),
    [
      { rank: 1, name: 'SpeedRunner99', score: '2:41:07' },
      { rank: 2, name: '—', score: '12' },
    ]
  );
});

check('ra console candidates and rom header rules stay bounded', () => {
  assert.deepEqual(raConsoleCandidates('/roms/chrono.sfc'), { consoles: [3], disc: false });
  assert.deepEqual(raConsoleCandidates('/roms/game.iso'), { consoles: [], disc: true });
  assert.deepEqual(raConsoleCandidates('/roms/sfa3.zip'), { consoles: [27], disc: false });
  assert.deepEqual(raConsoleCandidates('/roms/game.gba', 'gb'), { consoles: [5, 4, 6], disc: false });
  assert.equal(romHeaderSkip('.nes', 1000, true), 16);
  assert.equal(romHeaderSkip('.nes', 1000, false), 0);
  assert.equal(romHeaderSkip('.sfc', 1536, false), 512);
  assert.equal(romHeaderSkip('.sfc', 2048, false), 0);
});

check('steam achievements merge schema, player progress, and global percentages', () => {
  const schema = parseSteamSchema({
    game: {
      availableGameStats: {
        achievements: [
          {
            name: 'NEW_ACHIEVEMENT_1_0',
            displayName: 'Unbound',
            description: 'Complete "Unbound"',
            icon: 'https://shared.fastly.steamstatic.com/unbound.jpg',
            icongray: 'https://cdn.example.com/unbound-gray.jpg',
            hidden: 0,
          },
          {
            name: 'NEW_ACHIEVEMENT_50_0',
            displayName: 'Legend',
            description: 'Defeat a Legendary Dragon',
            icon: 'http://insecure.example.com/legend.jpg',
            hidden: 1,
          },
        ],
      },
    },
  });
  const player = parseSteamPlayer({
    playerstats: {
      success: true,
      achievements: [
        { apiname: 'NEW_ACHIEVEMENT_1_0', achieved: 1, unlocktime: 1765400000 },
        { apiname: 'NEW_ACHIEVEMENT_50_0', achieved: 0, unlocktime: 0 },
      ],
    },
  });
  const global = parseSteamGlobal({
    achievementpercentages: {
      achievements: [
        { name: 'NEW_ACHIEVEMENT_1_0', percent: '72.25' },
        { name: 'NEW_ACHIEVEMENT_50_0', percent: '3.04' },
      ],
    },
  });
  const merged = mergeSteamAchievements(schema, player, global, 456);
  assert.equal(merged.status, 'ok');
  assert.equal(merged.total, 2);
  assert.equal(merged.unlocked, 1);
  assert.equal(merged.rows[0].title, 'Unbound');
  assert.equal(merged.rows[0].globalPercent, 72.3);
  assert.equal(merged.rows[1].desc, '');
  assert.equal(merged.rows[1].iconUrl, undefined);
});

check('steam private and no-achievement profiles map to plain states', () => {
  assert.deepEqual(
    parseSteamPlayer({ playerstats: { success: false, error: 'Profile is not public' } }),
    { status: 'private' }
  );
  assert.deepEqual(
    parseSteamPlayer({ playerstats: { success: false, error: 'Requested app has no stats' } }),
    { status: 'no-achievements' }
  );
  assert.deepEqual(parseSteamPlayer({ nope: true }), { status: 'error' });
  const merged = mergeSteamAchievements([], { status: 'private' }, new Map(), 1);
  assert.equal(merged.status, 'private');
  assert.equal(merged.rows.length, 0);
});

check('achievement cache TTL and validation bound crafted payloads', () => {
  assert.equal(cacheFresh(1000, ACH_TTL.progressMs, 1000 + ACH_TTL.progressMs - 1), true);
  assert.equal(cacheFresh(1000, ACH_TTL.progressMs, 1000 + ACH_TTL.progressMs), false);
  assert.equal(cacheFresh(0, ACH_TTL.schemaMs, 1000), false);
  const clean = validateAchievementData({
    provider: 'steam',
    status: 'ok',
    source: 'fixture',
    total: 999999,
    unlocked: 999999,
    fetchedAt: 99,
    raGameId: 123,
    rows: [
      {
        id: 'A',
        title: 'Alpha',
        desc: 'First',
        iconUrl: 'http://insecure.example.com/a.png',
        unlocked: true,
        globalPercent: 250,
        points: -5,
        evil: 'drop',
      },
      { id: '', title: 'No id' },
    ],
    leaderboards: [{ title: 'Board', rows: [{ rank: 0, name: 'Player', score: '10' }] }],
  });
  assert.ok(clean);
  assert.equal(clean.source, 'fixture');
  assert.equal(clean.total, 500);
  assert.equal(clean.rows.length, 1);
  assert.equal(clean.rows[0].iconUrl, undefined);
  assert.equal(clean.rows[0].globalPercent, 100);
  assert.equal(clean.rows[0].points, 0);
  assert.equal(clean.rows[0].evil, undefined);
  assert.equal(clean.leaderboards[0].rows[0].rank, 1);
  assert.equal(validateAchievementData({ provider: 'steam', status: 'pwned' }), null);
});

check('state validation keeps bounded achievement cache and ra game id', () => {
  const out = validateState(
    baseState({
      raGameId: 355,
      achievementCache: {
        provider: 'ra',
        status: 'ok',
        source: 'fixture',
        gameTitle: 'Chrono Trigger',
        total: 1,
        unlocked: 1,
        fetchedAt: 77,
        rows: [{ id: '101', title: 'Millennial Fair', desc: 'Win', unlocked: true, points: 5 }],
        leaderboards: [],
      },
    })
  );
  assert.equal(out.items[0].raGameId, 355);
  assert.equal(out.items[0].achievementCache.source, 'fixture');
  assert.equal(out.items[0].achievementCache.rows[0].title, 'Millennial Fair');
  const crafted = validateState(baseState({ raGameId: 999999999, achievementCache: { provider: 'ra', status: 'ok', rows: 'nope' } }));
  assert.equal(crafted.items[0].raGameId, undefined);
  assert.deepEqual(crafted.items[0].achievementCache.rows, []);
});

/* --- MAME / CPS-2 --- */

check('cps2 set detection by set name', () => {
  assert.equal(cps2SetName('/roms/cps2/sfa3.zip'), 'sfa3');
  assert.equal(cps2SetName('/roms/SFA3.ZIP'), 'sfa3');
  assert.equal(cps2SetName('/roms/snes-game.zip'), null);
  assert.equal(mameSetName('/roms/mvc.zip'), 'mvc');
});

check('mame launch argv is mame <set>', () => {
  assert.deepEqual(buildMameArgv(['mame'], '/roms/sfa3.zip'), ['mame', 'sfa3']);
  // Option-injection set names are refused, never passed as tokens (B6).
  assert.equal(buildMameArgv(['mame'], '/roms/-record.zip'), null);
  assert.equal(buildMameArgv(['mame'], '/roms/-rompath.zip'), null);
  assert.equal(buildMameArgv(['mame'], '/roms/my game.zip'), null);
  assert.equal(buildMameArgv(['mame'], '/roms/1944.zip')?.[1], '1944');
  assert.deepEqual(buildMameArgv(['flatpak', 'run', 'org.mamedev.MAME'], '/roms/mvc.zip', true), [
    'flatpak',
    'run',
    'org.mamedev.MAME',
    'mvc',
    '-nowindow',
  ]);
});

/* --- Consolized theme --- */

check('consolized builtin theme: top rail, portrait, focused backdrop', () => {
  const theme = BUILTIN_THEMES.find((t) => t.id === 'consolized');
  assert.ok(theme);
  assert.equal(theme.tokens.rail.position, 'top');
  assert.equal(theme.tokens.card.artAspect, '3/4');
  assert.equal(theme.tokens.backdrop, 'focused');
  assert.equal(resolveTheme(BUILTIN_THEMES, 'consolized').id, 'consolized');
  assert.equal(resolveTheme(BUILTIN_THEMES, 'nope').id, 'default');
});

/* --- B7: fetch-cover authorization --- */

const coverState = (display) => ({
  tabs: [
    { id: 'games', name: 'Games' },
    { id: 'films', name: 'Movies' },
  ],
  items: [
    { id: 'item-1', tabId: 'games', title: 'Skyrim', sourceType: 'steam' },
    { id: 'item-2', tabId: 'films', title: 'Dune', sourceType: 'movie' },
  ],
  display,
});

check('coverKindFor derives kind from tab then source type', () => {
  assert.equal(coverKindFor('games', 'Games', 'steam'), 'game');
  assert.equal(coverKindFor('films', 'Movies', 'file'), 'movie');
  assert.equal(coverKindFor('x', 'TV Shows', 'file'), 'show');
  assert.equal(coverKindFor('x', 'Music', 'file'), 'music');
  assert.equal(coverKindFor('x', 'Stuff', 'movie'), 'movie');
  assert.equal(coverKindFor(null, null, null), 'game');
});

check('automatic cover fetch is itemId-bound and consent-gated in main', () => {
  const consented = coverState({ coverFetchConsent: true });
  assert.deepEqual(resolveCoverFetchRequest(consented, { itemId: 'item-1' }), {
    title: 'Skyrim',
    kind: 'game',
    force: false,
  });
  assert.deepEqual(resolveCoverFetchRequest(consented, { itemId: 'item-2' }), {
    title: 'Dune',
    kind: 'movie',
    force: false,
  });
  // Renderer-supplied title/kind are ignored on the automatic path.
  assert.deepEqual(
    resolveCoverFetchRequest(consented, { itemId: 'item-1', title: 'Arbitrary', kind: 'music' }),
    { title: 'Skyrim', kind: 'game', force: false }
  );
  // No consent / consent declined / auto-fetch off: refused.
  assert.equal(resolveCoverFetchRequest(coverState({}), { itemId: 'item-1' }), null);
  assert.equal(
    resolveCoverFetchRequest(coverState({ coverFetchConsent: false }), { itemId: 'item-1' }),
    null
  );
  assert.equal(
    resolveCoverFetchRequest(
      coverState({ coverFetchConsent: true, autoFetchCovers: false }),
      { itemId: 'item-1' }
    ),
    null
  );
  // Unknown item / title-only payloads: refused.
  assert.equal(resolveCoverFetchRequest(consented, { itemId: 'ghost' }), null);
  assert.equal(resolveCoverFetchRequest(consented, { title: 'Skyrim' }), null);
  assert.equal(resolveCoverFetchRequest(null, { itemId: 'item-1' }), null);
  assert.equal(resolveCoverFetchRequest(consented, 'Skyrim'), null);
});

check('manual cover fetch requires explicit force and a real title', () => {
  const noConsent = coverState({});
  assert.deepEqual(
    resolveCoverFetchRequest(noConsent, { force: true, title: 'Unsaved Game', kind: 'game' }),
    { title: 'Unsaved Game', kind: 'game', force: true }
  );
  // Junk kind falls back to game; junk title is refused.
  assert.equal(
    resolveCoverFetchRequest(noConsent, { force: true, title: 'Dune', kind: 'evil' }).kind,
    'game'
  );
  assert.equal(resolveCoverFetchRequest(noConsent, { force: true, title: 'x' }), null);
  assert.equal(resolveCoverFetchRequest(noConsent, { force: true }), null);
  assert.equal(resolveCoverFetchRequest(noConsent, { force: 'yes', title: 'Dune' }), null);
});

/* --- B19: achievement icons local-only + provider hosts --- */

check('achievement icon URLs are restricted to provider CDNs', () => {
  assert.equal(
    isAllowedAchievementIconUrl('https://media.retroachievements.org/Badge/1.png'),
    true
  );
  assert.equal(
    isAllowedAchievementIconUrl('https://shared.fastly.steamstatic.com/a.jpg'),
    true
  );
  assert.equal(isAllowedAchievementIconUrl('https://cdn.example.com/a.jpg'), false);
  assert.equal(
    isAllowedAchievementIconUrl('https://steamstatic.com.evil.example/a.jpg'),
    false
  );
  assert.equal(
    isAllowedAchievementIconUrl('http://media.retroachievements.org/Badge/1.png'),
    false
  );
  assert.equal(isAllowedAchievementIconUrl('not a url'), false);
  // Schema parse drops non-provider icons at fetch time.
  const schema = parseSteamSchema({
    game: {
      availableGameStats: {
        achievements: [
          {
            name: 'A',
            displayName: 'A',
            icon: 'https://shared.fastly.steamstatic.com/a.jpg',
            icongray: 'https://cdn.example.com/a-gray.jpg',
            hidden: 0,
          },
        ],
      },
    },
  });
  assert.equal(schema[0].icon, 'https://shared.fastly.steamstatic.com/a.jpg');
  assert.equal(schema[0].iconGray, undefined);
});

check('persisted achievement icons are local paths only', () => {
  const clean = validateAchievementData({
    provider: 'ra',
    status: 'ok',
    source: 'live',
    total: 2,
    unlocked: 1,
    fetchedAt: 5,
    rows: [
      {
        id: '1',
        title: 'Remote',
        desc: '',
        iconUrl: 'https://media.retroachievements.org/Badge/1.png',
        unlocked: true,
      },
      {
        id: '2',
        title: 'Cached',
        desc: '',
        iconUrl: '/home/user/.config/nassau/cover-cache/def456.png',
        unlocked: false,
      },
    ],
    leaderboards: [],
  });
  assert.equal(clean.rows[0].iconUrl, undefined);
  assert.equal(clean.rows[1].iconUrl, '/home/user/.config/nassau/cover-cache/def456.png');
});

/* --- A15: desktop color hex validation --- */

check('state validation hex-validates desktop colors', () => {
  const good = validateState({
    ...baseState({}),
    display: { accentColor: 'chroma', backgroundColor: '#102420' },
    trim: { customColor: '#38BDF8' },
  });
  assert.equal(good.display.accentColor, 'chroma');
  assert.equal(good.display.backgroundColor, '#102420');
  assert.equal(good.trim.customColor, '#38BDF8');
  const out = validateState({
    ...baseState({}),
    display: {
      accentColor: 'red; background: url(https://evil.example/x)',
      backgroundColor: 'rgb(1,2,3)',
    },
    trim: { customColor: '#fff' },
  });
  assert.equal(out.display.accentColor, '#e95420');
  assert.equal(out.display.backgroundColor, '#1a1a1a');
  assert.equal(out.trim.customColor, '#e95420');
  const hex = validateState({
    ...baseState({}),
    display: { accentColor: '#8b5cf6' },
    trim: { customColor: '#38bdf8' },
  });
  assert.equal(hex.display.accentColor, '#8b5cf6');
  assert.equal(hex.trim.customColor, '#38bdf8');
});

console.log(`\n${passed} detail checks passed`);
