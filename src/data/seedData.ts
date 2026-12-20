import { NassauState } from '../types';

function makeCoverSvg(title: string, subtitle: string, c1: string, c2: string, glyph: string): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="580" viewBox="0 0 420 580">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${c1}"/>
      <stop offset="100%" stop-color="${c2}"/>
    </linearGradient>
    <radialGradient id="glow" cx="50%" cy="32%" r="55%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.24"/>
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="420" height="580" rx="24" fill="url(#g)"/>
  <rect width="420" height="580" rx="24" fill="url(#glow)"/>
  <circle cx="210" cy="215" r="88" fill="#ffffff" fill-opacity="0.11" stroke="#ffffff" stroke-opacity="0.22" stroke-width="2"/>
  <text x="210" y="232" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="54" font-weight="700" fill="#ffffff" fill-opacity="0.92">${esc(glyph)}</text>
  <rect x="28" y="420" width="364" height="126" rx="16" fill="#000000" fill-opacity="0.32"/>
  <text x="48" y="468" font-family="system-ui, -apple-system, sans-serif" font-size="27" font-weight="700" fill="#ffffff">${esc(title)}</text>
  <text x="48" y="505" font-family="system-ui, -apple-system, sans-serif" font-size="17" font-weight="500" fill="#ffffff" fill-opacity="0.78">${esc(subtitle)}</text>
</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function createInitialState(): NassauState {
  const now = Date.now();
  return {
    tabs: [
      { id: 'games', name: 'Games', icon: 'gamepad', kind: 'library' },
      { id: 'movies', name: 'Movies', icon: 'film', kind: 'library' },
      { id: 'shows', name: 'Shows', icon: 'tv', kind: 'library' },
      { id: 'music', name: 'Music', icon: 'music', kind: 'library' },
      { id: 'iptv', name: 'IPTV', icon: 'antenna', kind: 'iptv' },
    ],
    iptvSeeded: true,
    // Web sections are never seeded: users add one manually via
    // New Tab -> Section Type -> Web.
    webBookmarks: [],
    subsections: [
      {
        id: 'sub-dark-souls',
        tabId: 'games',
        name: 'Dark Souls Collection',
        description: 'FromSoftware titles across Steam & emulators',
        order: 0,
        createdAt: now - 50000,
      },
      {
        id: 'sub-retro-ps2',
        tabId: 'games',
        name: 'PS2 Classics',
        description: 'Emulated PlayStation 2 library',
        order: 1,
        createdAt: now - 40000,
      },
      {
        id: 'sub-harry-potter',
        tabId: 'movies',
        name: 'Harry Potter Movies',
        description: 'Wizarding World film series',
        order: 0,
        createdAt: now - 30000,
      },
      {
        id: 'sub-anime-series',
        tabId: 'shows',
        name: 'Weekend Binge',
        description: 'Favorite serialized shows',
        order: 0,
        createdAt: now - 20000,
      },
      {
        id: 'sub-ost-mix',
        tabId: 'music',
        name: 'Game Soundtracks',
        description: 'OST albums & ambient tracks',
        order: 0,
        createdAt: now - 10000,
      },
    ],
    items: [
      {
        id: 'item-ds1',
        tabId: 'games',
        subsectionId: 'sub-dark-souls',
        title: 'Dark Souls: Remastered',
        subtitle: 'Steam • Action RPG',
        sourceType: 'steam',
        coverImage: makeCoverSvg('Dark Souls', 'Remastered • Steam', '#3d2416', '#140c08', 'DS'),
        order: 0,
        createdAt: now - 50000,
      },
      {
        id: 'item-ds3',
        tabId: 'games',
        subsectionId: 'sub-dark-souls',
        title: 'Dark Souls III',
        subtitle: 'Steam • Action RPG',
        sourceType: 'steam',
        coverImage: makeCoverSvg('Dark Souls III', 'Steam • Action RPG', '#4b2a1c', '#1c1518', 'III'),
        order: 1,
        createdAt: now - 49000,
      },
      {
        id: 'item-elden',
        tabId: 'games',
        subsectionId: 'sub-dark-souls',
        title: 'Elden Ring',
        subtitle: 'Steam • Open World',
        sourceType: 'steam',
        coverImage: makeCoverSvg('Elden Ring', 'Steam • Tarnished', '#3b3719', '#121814', 'ER'),
        order: 2,
        createdAt: now - 48000,
      },
      {
        id: 'item-sotc',
        tabId: 'games',
        subsectionId: 'sub-retro-ps2',
        title: 'Shadow of the Colossus',
        subtitle: 'PCSX2 Emulator',
        sourceType: 'emulator',
        coverImage: makeCoverSvg('Shadow of the', 'Colossus • PCSX2', '#263845', '#0f161b', 'PS2'),
        order: 0,
        createdAt: now - 47000,
      },
      {
        id: 'item-hades',
        tabId: 'games',
        subsectionId: null,
        title: 'Hades',
        subtitle: 'Steam • Roguelike',
        sourceType: 'steam',
        coverImage: makeCoverSvg('Hades', 'Steam • Supergiant', '#6e1c24', '#1d0b10', 'H'),
        order: 0,
        createdAt: now - 46000,
      },
      {
        id: 'item-celeste',
        tabId: 'games',
        subsectionId: null,
        title: 'Celeste (Wine)',
        subtitle: '.exe • Platformer',
        sourceType: 'exe',
        coverImage: makeCoverSvg('Celeste', 'Windows .exe • Wine', '#39467a', '#1b1d36', 'EXE'),
        order: 1,
        createdAt: now - 45000,
      },
      {
        id: 'item-hp1',
        tabId: 'movies',
        subsectionId: 'sub-harry-potter',
        title: 'Sorcerer\'s Stone',
        subtitle: '2001 • Fantasy',
        sourceType: 'movie',
        coverImage: makeCoverSvg('Harry Potter I', 'Sorcerer\'s Stone', '#4a2f64', '#161026', 'HP1'),
        order: 0,
        createdAt: now - 35000,
      },
      {
        id: 'item-hp3',
        tabId: 'movies',
        subsectionId: 'sub-harry-potter',
        title: 'Prisoner of Azkaban',
        subtitle: '2004 • Fantasy',
        sourceType: 'movie',
        coverImage: makeCoverSvg('Harry Potter III', 'Prisoner of Azkaban', '#25395b', '#0d1524', 'HP3'),
        order: 1,
        createdAt: now - 34000,
      },
      {
        id: 'item-blade',
        tabId: 'movies',
        subsectionId: null,
        title: 'Blade Runner 2049',
        subtitle: '2017 • Sci-Fi',
        sourceType: 'movie',
        coverImage: makeCoverSvg('Blade Runner', '2049 • Local Video', '#8a3d1c', '#18131d', '2049'),
        order: 0,
        createdAt: now - 33000,
      },
      {
        id: 'item-arcane',
        tabId: 'shows',
        subsectionId: 'sub-anime-series',
        title: 'Arcane',
        subtitle: 'Season 1–2',
        sourceType: 'show',
        coverImage: makeCoverSvg('Arcane', 'Series • Animation', '#1b5066', '#2b132b', 'TV'),
        order: 0,
        createdAt: now - 25000,
      },
      {
        id: 'item-ost1',
        tabId: 'music',
        subsectionId: 'sub-ost-mix',
        title: 'Firelink Shrine Ambient',
        subtitle: 'Audio • WAV / MP3',
        sourceType: 'music',
        coverImage: makeCoverSvg('Firelink Shrine', 'OST • Ambient Mix', '#35493a', '#131915', '♪'),
        order: 0,
        createdAt: now - 15000,
      },
    ],
    recent: [
      {
        id: 'sub:sub-dark-souls',
        kind: 'subsection',
        tabId: 'games',
        subsectionId: 'sub-dark-souls',
        label: 'Dark Souls Collection',
        contextLabel: 'Games',
      },
      {
        id: 'sub:sub-harry-potter',
        kind: 'subsection',
        tabId: 'movies',
        subsectionId: 'sub-harry-potter',
        label: 'Harry Potter Movies',
        contextLabel: 'Movies',
      },
    ],
    activeTabId: 'games',
    activeSubsectionId: null,
    sortMode: 'custom',
    display: {
      baseMode: 'dark',
      visualStyle: 'ubuntu-default',
      accentColor: '#e95420',
      backgroundType: 'none',
      backgroundColor: '#1b1d24',
      backgroundPath: '',
      backgroundBlur: 12,
      backgroundDim: 35,
      cardOpacity: 78,
      cardSize: 'standard',
      showBadges: true,
      iconVariant: 'classic',
      autoFetchCovers: true,
      language: 'en',
      channelSnapshots: false,
      tvMode: false,
    },
    trim: {
      colorOption: 'ubuntu-orange',
      customColor: '#38bdf8',
      windowShadow: false,
      sidebarSpacer: true,
      buttonTrim: false,
    },
    audio: {
      enabled: false,
      volume: 0.45,
      loop: true,
      pauseOnLaunch: true,
      // Shuffle is opt-in: fresh profiles play the playlist in order.
      shuffle: false,
      tracks: [],
      currentTrackId: null,
    },
  };
}
