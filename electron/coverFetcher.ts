import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { app, net } from 'electron';

function getCoverCacheDir(): string {
  const dir = path.join(app.getPath('userData'), 'cover-cache');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await net.fetch(url, {
      headers: { 'User-Agent': 'Foldex/0.1.0' },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function downloadToCache(imageUrl: string, key: string): Promise<string | null> {
  try {
    const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
    const extMatch = /\.(jpg|jpeg|png|webp)(\?|$)/i.exec(imageUrl);
    const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : '.jpg';
    const dest = path.join(getCoverCacheDir(), `${hash}${ext}`);

    if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
      return dest;
    }

    const res = await net.fetch(imageUrl, {
      headers: { 'User-Agent': 'Foldex/0.1.0' },
    });
    if (!res.ok) return null;

    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 512) return null;
    fs.writeFileSync(dest, buf);
    return dest;
  } catch {
    return null;
  }
}

function normalizeTitle(value: string): string {
  return value
    .toLowerCase()
    .replace(/[™®©]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function pickBestMatch<T>(query: string, candidates: T[], nameOf: (c: T) => string): T | null {
  if (candidates.length === 0) return null;
  const q = normalizeTitle(query);
  const exact = candidates.find((c) => normalizeTitle(nameOf(c)) === q);
  if (exact) return exact;
  const starts = candidates.find((c) => normalizeTitle(nameOf(c)).startsWith(q));
  if (starts) return starts;
  const contains = candidates.find((c) => normalizeTitle(nameOf(c)).includes(q));
  return contains ?? candidates[0];
}

async function fetchGameCover(query: string): Promise<string | null> {
  const url = `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(
    query
  )}&l=english&cc=US`;
  const data = await fetchJson<{
    items?: { id: number; name: string; tiny_image?: string }[];
  }>(url);

  const first = pickBestMatch(query, data?.items ?? [], (i) => i.name);
  if (!first) return null;

  const portraitUrl = `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${first.id}/library_600x900.jpg`;
  const cachedPortrait = await downloadToCache(portraitUrl, `steam-${first.id}-600x900`);
  if (cachedPortrait) return cachedPortrait;

  if (first.tiny_image) {
    return downloadToCache(first.tiny_image, `steam-${first.id}-tiny`);
  }
  return null;
}

async function fetchItunesCover(
  query: string,
  media: 'movie' | 'tvShow' | 'music'
): Promise<string | null> {
  // The iTunes media=movie search returns no results; search unfiltered
  // for movies and keep only feature-movie entries.
  const url =
    media === 'movie'
      ? `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&limit=10`
      : `https://itunes.apple.com/search?term=${encodeURIComponent(
          query
        )}&media=${media}&limit=5`;
  const data = await fetchJson<{
    results?: {
      artworkUrl100?: string;
      trackName?: string;
      collectionName?: string;
      kind?: string;
    }[];
  }>(url);

  const candidates = (data?.results ?? []).filter(
    (r) => r.artworkUrl100 && (media !== 'movie' || r.kind === 'feature-movie')
  );
  const best = pickBestMatch(query, candidates, (r) => r.trackName ?? r.collectionName ?? '');
  const art = best?.artworkUrl100;
  if (!art) return null;

  const hiRes = art.replace(/100x100bb/i, '600x600bb');
  return downloadToCache(hiRes, `itunes-${media}-${query.toLowerCase()}`);
}

async function fetchWikipediaCover(
  query: string,
  hint: 'film' | 'video game'
): Promise<string | null> {
  const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&format=json&generator=search&gsrsearch=${encodeURIComponent(
    `${query} ${hint}`
  )}&gsrlimit=5&prop=info`;
  const search = await fetchJson<{
    query?: { pages?: Record<string, { title?: string; index?: number }> };
  }>(searchUrl);

  const titles = Object.values(search?.query?.pages ?? {})
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .map((p) => p.title)
    .filter((t): t is string => Boolean(t))
    .filter((t) => !/\((soundtrack|video game|franchise|novel|book|album)\)/i.test(t));
  if (titles.length === 0) return null;

  const hinted = titles.find((t) => t.toLowerCase().endsWith(`(${hint})`));
  const pageTitle = hinted ?? pickBestMatch(query, titles, (t) => t) ?? titles[0];

  const summary = await fetchJson<{
    thumbnail?: { source?: string };
    originalimage?: { source?: string };
  }>(
    `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
      pageTitle.replace(/ /g, '_')
    )}`
  );
  const imageUrl = summary?.originalimage?.source ?? summary?.thumbnail?.source;
  if (!imageUrl) return null;

  return downloadToCache(imageUrl.split('?')[0], `wiki-${hint}-${normalizeTitle(query)}`);
}

export async function fetchCoverArt(
  title: string,
  sourceType: string
): Promise<{ ok: boolean; coverPath?: string }> {
  const cleanTitle = title
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleanTitle.length < 2) {
    return { ok: false };
  }

  let coverPath: string | null = null;
  if (sourceType === 'movie') {
    coverPath =
      (await fetchItunesCover(cleanTitle, 'movie')) ??
      (await fetchWikipediaCover(cleanTitle, 'film'));
  } else if (sourceType === 'show') {
    coverPath = await fetchItunesCover(cleanTitle, 'tvShow');
  } else if (sourceType === 'music') {
    coverPath = await fetchItunesCover(cleanTitle, 'music');
  } else {
    coverPath =
      (await fetchGameCover(cleanTitle)) ??
      (await fetchWikipediaCover(cleanTitle, 'video game'));
  }

  if (coverPath) {
    return { ok: true, coverPath };
  }
  return { ok: false };
}
