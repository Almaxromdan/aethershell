import type { MediaNowPlaying } from "../types";

const STORAGE_KEY = "aether-media-art-cache-v1";
const MAX_CACHE_ENTRIES = 150;
const LOOKUP_TIMEOUT_MS = 1800;

const artCache = new Map<string, string | null>();
let storageLoaded = false;

function loadStorageCache() {
  if (storageLoaded) return;
  storageLoaded = true;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const entries = JSON.parse(raw) as Array<[string, string]>;
    if (!Array.isArray(entries)) return;
    for (const [k, v] of entries.slice(-MAX_CACHE_ENTRIES)) {
      if (typeof k === "string" && typeof v === "string" && v.startsWith("http")) {
        artCache.set(k, v);
      }
    }
  } catch {
    // Ignore malformed or unavailable localStorage
  }
}

function saveStorageCache() {
  try {
    const persisted: Array<[string, string]> = [];
    for (const [k, v] of artCache.entries()) {
      if (typeof v === "string" && v.startsWith("http")) {
        persisted.push([k, v]);
      }
    }
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(persisted.slice(-MAX_CACHE_ENTRIES))
    );
  } catch {
    // Ignore storage quota errors
  }
}

function setCachedArt(key: string, value: string | null) {
  if (artCache.has(key)) {
    artCache.delete(key);
  }
  artCache.set(key, value);
  while (artCache.size > MAX_CACHE_ENTRIES) {
    const oldest = artCache.keys().next().value;
    if (oldest === undefined) break;
    artCache.delete(oldest);
  }
  if (value) {
    saveStorageCache();
  }
}

const MUSIC_SOURCE_KEYWORDS = [
  "youtube music",
  "spotify",
  "apple music",
  "tidal",
  "deezer",
  "soundcloud",
  "music",
];

const MUSIC_TITLE_PATTERN =
  /(\s[-–—]\s|\((official\s*(music\s*)?video|official\s*audio|video\s*oficial|audio|lyrics?)\)|\[(official\s*(music\s*)?video|official\s*audio|audio|lyrics?)\]|\b(feat\.|ft\.|remix|mv)\b)/i;

/**
 * Classifies whether the active media session is likely a music track
 * (eligible for online album art lookup) vs. a normal video.
 */
export function isMusicMedia(media: MediaNowPlaying): boolean {
  if (!media.has_session) return false;
  if (media.app_brand === "spotify" || media.app_brand === "applemusic") {
    return true;
  }
  const source = `${media.source_app} ${media.source_label}`.toLowerCase();
  if (MUSIC_SOURCE_KEYWORDS.some((kw) => source.includes(kw))) {
    return true;
  }
  return MUSIC_TITLE_PATTERN.test(media.title);
}

function cleanMusicQuery(media: MediaNowPlaying): string {
  const cleanedTitle = media.title
    .split(/\s+\|\s+/)[0]
    .replace(/\([^)]*(official|video|audio|lyrics|lyric|visualizer|4k|hd|hq|live|remaster|mv)[^)]*\)/gi, "")
    .replace(/\[[^\]]*(official|video|audio|lyrics|lyric|visualizer|4k|hd|hq|live|remaster|mv)[^\]]*\]/gi, "")
    .replace(/\(\s*\)|\[\s*\]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  const artist = media.artist.trim();
  if (
    artist &&
    !artist.toLowerCase().includes("youtube") &&
    !cleanedTitle.toLowerCase().includes(artist.toLowerCase())
  ) {
    return `${artist} ${cleanedTitle}`.trim();
  }
  return cleanedTitle || artist;
}

async function fetchItunesCover(query: string, signal: AbortSignal): Promise<string> {
  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&limit=1&media=music`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error("itunes_http");
  const data = (await res.json()) as { results?: Array<{ artworkUrl100?: string }> };
  const rawArt = data.results?.[0]?.artworkUrl100;
  if (!rawArt) throw new Error("itunes_empty");
  return rawArt.replace(/100x100bb/i, "300x300bb");
}

async function fetchDeezerCover(query: string, signal: AbortSignal): Promise<string> {
  const url = `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=1`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error("deezer_http");
  const data = (await res.json()) as {
    data?: Array<{ album?: { cover_medium?: string; cover_big?: string } }>;
  };
  const cover = data.data?.[0]?.album?.cover_medium || data.data?.[0]?.album?.cover_big;
  if (!cover) throw new Error("deezer_empty");
  return cover;
}

/**
 * Looks up a crisp album cover by racing iTunes Search API and Deezer API
 * in parallel when SMTC did not provide artwork and the active media is music.
 * Results are cached in-memory and persisted in localStorage (LRU 150 entries).
 */
export async function lookupOnlineAlbumArt(media: MediaNowPlaying): Promise<string | null> {
  if (!media.has_session) return null;
  loadStorageCache();

  const key = `${media.app_brand}|${media.artist}|${media.title}`;
  if (artCache.has(key)) {
    const cached = artCache.get(key) ?? null;
    // Refresh LRU position
    artCache.delete(key);
    artCache.set(key, cached);
    return cached;
  }
  if (!isMusicMedia(media)) {
    setCachedArt(key, null);
    return null;
  }

  const query = cleanMusicQuery(media);
  if (!query) {
    setCachedArt(key, null);
    return null;
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
  try {
    const winner = await Promise.any([
      fetchDeezerCover(query, controller.signal),
      fetchItunesCover(query, controller.signal),
    ]);
    controller.abort();
    setCachedArt(key, winner);
    return winner;
  } catch {
    setCachedArt(key, null);
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}
