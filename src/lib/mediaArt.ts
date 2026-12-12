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

const MAX_GLOW_CACHE_ENTRIES = 150;
const GLOW_LOAD_TIMEOUT_MS = 3000;
const glowCache = new Map<string, string | null>();
const glowInFlight = new Map<string, Promise<string | null>>();

function setCachedGlow(url: string, value: string | null) {
  if (glowCache.has(url)) {
    glowCache.delete(url);
  }
  glowCache.set(url, value);
  while (glowCache.size > MAX_GLOW_CACHE_ENTRIES) {
    const oldest = glowCache.keys().next().value;
    if (oldest === undefined) break;
    glowCache.delete(oldest);
  }
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) {
    return [0, 0, l];
  }
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) {
    h = (gn - bn) / d + (gn < bn ? 6 : 0);
  } else if (max === gn) {
    h = (bn - rn) / d + 2;
  } else {
    h = (rn - gn) / d + 4;
  }
  return [h / 6, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number): number => {
    let tn = t;
    if (tn < 0) tn += 1;
    if (tn > 1) tn -= 1;
    if (tn < 1 / 6) return p + (q - p) * 6 * tn;
    if (tn < 1 / 2) return q;
    if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

/**
 * Extracts a vibrant dominant glow color ("rgba(R, G, B, 0.55)") from an album
 * cover URL using an offscreen 16x16 canvas with saturation weighting.
 * Returns null on load error, CORS taint, or purely monochrome/extreme covers.
 */
export async function extractDominantGlowColor(imageUrl: string): Promise<string | null> {
  const trimmed = imageUrl.trim();
  if (!trimmed) return null;

  if (glowCache.has(trimmed)) {
    const cached = glowCache.get(trimmed) ?? null;
    glowCache.delete(trimmed);
    glowCache.set(trimmed, cached);
    return cached;
  }

  const pending = glowInFlight.get(trimmed);
  if (pending) return pending;

  const task = new Promise<string | null>((resolve) => {
    let settled = false;
    const finish = (result: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      setCachedGlow(trimmed, result);
      resolve(result);
    };

    const img = new Image();
    img.crossOrigin = "anonymous";

    const timer = window.setTimeout(() => finish(null), GLOW_LOAD_TIMEOUT_MS);

    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 16;
        canvas.height = 16;
        const ctx = canvas.getContext("2d", { willReadFrequently: true }) ?? canvas.getContext("2d");
        if (!ctx) {
          finish(null);
          return;
        }
        ctx.drawImage(img, 0, 0, 16, 16);
        const { data } = ctx.getImageData(0, 0, 16, 16);

        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        let totalWeight = 0;

        for (let i = 0; i < data.length; i += 4) {
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const a = data[i + 3];
          if (a < 128) continue;

          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          const avg = (r + g + b) / 3;

          // Ignore near-black (<25) and near-white (>235)
          if (max < 25 || avg < 25 || min > 235 || avg > 235) continue;

          const sat = max === 0 ? 0 : (max - min) / max;
          const weight = 0.12 + sat * sat * 2.88;

          sumR += r * weight;
          sumG += g * weight;
          sumB += b * weight;
          totalWeight += weight;
        }

        if (totalWeight <= 0) {
          finish(null);
          return;
        }

        const avgR = sumR / totalWeight;
        const avgG = sumG / totalWeight;
        const avgB = sumB / totalWeight;

        const [h, s, l] = rgbToHsl(avgR, avgG, avgB);
        const boostedS = s > 0.04 ? Math.min(1, s * 1.25 + 0.08) : s;
        const clampedL = Math.min(0.66, Math.max(0.44, l));
        const [outR, outG, outB] = hslToRgb(h, boostedS, clampedL);

        finish(`rgba(${outR}, ${outG}, ${outB}, 0.55)`);
      } catch {
        // SecurityError on CORS-tainted canvas or unsupported context
        finish(null);
      }
    };

    img.onerror = () => finish(null);
    img.src = trimmed;
  }).finally(() => {
    glowInFlight.delete(trimmed);
  });

  glowInFlight.set(trimmed, task);
  return task;
}
