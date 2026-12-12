export interface LyricLine {
  timeSec: number;
  text: string;
}

export interface LyricsResult {
  synced: boolean;
  lines: LyricLine[];
}

interface LrclibSearchItem {
  trackName?: string;
  name?: string;
  artistName?: string;
  instrumental?: boolean;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
}

const STORAGE_KEY = "aether-lyrics-cache-v1";
const MAX_CACHE_ENTRIES = 60;
const LYRICS_TIMEOUT_MS = 2500;

const lyricsCache = new Map<string, LyricsResult | null>();
const inFlightLyrics = new Map<string, Promise<LyricsResult | null>>();
let storageLoaded = false;

function isValidLyricsResult(val: unknown): val is LyricsResult {
  if (!val || typeof val !== "object") return false;
  const candidate = val as Partial<LyricsResult>;
  if (typeof candidate.synced !== "boolean" || !Array.isArray(candidate.lines)) {
    return false;
  }
  return candidate.lines.every(
    (line) =>
      line !== null &&
      typeof line === "object" &&
      typeof (line as LyricLine).timeSec === "number" &&
      Number.isFinite((line as LyricLine).timeSec) &&
      typeof (line as LyricLine).text === "string"
  );
}

function loadStorageCache() {
  if (storageLoaded) return;
  storageLoaded = true;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const entries = JSON.parse(raw) as Array<[string, unknown]>;
    if (!Array.isArray(entries)) return;
    for (const [k, v] of entries.slice(-MAX_CACHE_ENTRIES)) {
      if (typeof k === "string" && isValidLyricsResult(v) && v.lines.length > 0) {
        lyricsCache.set(k, v);
      }
    }
  } catch {
    // Ignore malformed or unavailable localStorage
  }
}

function saveStorageCache() {
  try {
    const persisted: Array<[string, LyricsResult]> = [];
    for (const [k, v] of lyricsCache.entries()) {
      if (v && v.lines.length > 0) {
        persisted.push([k, v]);
      }
    }
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(persisted.slice(-MAX_CACHE_ENTRIES))
    );
  } catch {
    // Ignore quota or storage errors
  }
}

function setCachedLyrics(key: string, value: LyricsResult | null) {
  if (lyricsCache.has(key)) {
    lyricsCache.delete(key);
  }
  lyricsCache.set(key, value);
  while (lyricsCache.size > MAX_CACHE_ENTRIES) {
    const oldest = lyricsCache.keys().next().value;
    if (oldest === undefined) break;
    lyricsCache.delete(oldest);
  }
  if (value && value.lines.length > 0) {
    saveStorageCache();
  }
}

function cleanLyricsQuery(title: string, artist: string): string {
  const cleanedTitle = title
    .split(/\s+\|\s+/)[0]
    .replace(
      /\([^)]*(official|video|audio|lyrics?|visualizer|4k|hd|hq|live|remaster(?:ed)?|mv|video\s*oficial|letra)[^)]*\)/gi,
      ""
    )
    .replace(
      /\[[^\]]*(official|video|audio|lyrics?|visualizer|4k|hd|hq|live|remaster(?:ed)?|mv|video\s*oficial|letra)[^\]]*\]/gi,
      ""
    )
    .replace(/\(\s*\)|\[\s*\]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  const cleanedArtist = artist
    .replace(/\s*-\s*topic$/i, "")
    .replace(/\bvevo$/i, "")
    .trim();

  if (
    cleanedArtist &&
    !cleanedArtist.toLowerCase().includes("youtube") &&
    !cleanedTitle.toLowerCase().includes(cleanedArtist.toLowerCase())
  ) {
    return `${cleanedArtist} ${cleanedTitle}`.trim();
  }
  return cleanedTitle || cleanedArtist;
}

const LRC_TIMESTAMP_GLOBAL = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
const LRC_METADATA_TAG = /^\[[a-zA-Z]+:[^\]]*\]$/;

function parseSyncedLrc(syncedLyrics: string): LyricLine[] {
  const parsed: LyricLine[] = [];
  const rawLines = syncedLyrics.split(/\r?\n/);

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed || LRC_METADATA_TAG.test(trimmed)) continue;

    const matches = Array.from(trimmed.matchAll(LRC_TIMESTAMP_GLOBAL));
    if (matches.length === 0) continue;

    const text = trimmed.replace(LRC_TIMESTAMP_GLOBAL, "").trim();
    if (!text) continue;

    for (const match of matches) {
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const fraction = match[3] ? Number(`0.${match[3]}`) : 0;
      const timeSec = minutes * 60 + seconds + fraction;
      if (Number.isFinite(timeSec) && timeSec >= 0) {
        parsed.push({ timeSec, text });
      }
    }
  }

  parsed.sort((a, b) => a.timeSec - b.timeSec);
  return parsed;
}

function pickBestTrack(items: LrclibSearchItem[], artist: string): LrclibSearchItem | null {
  if (items.length === 0) return null;
  const normArtist = artist
    .replace(/\s*-\s*topic$/i, "")
    .trim()
    .toLowerCase();

  const matchesArtist = (item: LrclibSearchItem): boolean => {
    if (!normArtist || normArtist.includes("youtube")) return false;
    const itemArtist = (item.artistName ?? "").toLowerCase();
    return (
      Boolean(itemArtist) &&
      (itemArtist.includes(normArtist) || normArtist.includes(itemArtist))
    );
  };

  const withSyncedAndArtist = items.find(
    (it) => Boolean(it.syncedLyrics?.trim()) && matchesArtist(it)
  );
  if (withSyncedAndArtist) return withSyncedAndArtist;

  const withSynced = items.find((it) => Boolean(it.syncedLyrics?.trim()));
  if (withSynced) return withSynced;

  const withPlainAndArtist = items.find(
    (it) => Boolean(it.plainLyrics?.trim()) && matchesArtist(it)
  );
  if (withPlainAndArtist) return withPlainAndArtist;

  return items.find((it) => Boolean(it.plainLyrics?.trim())) ?? null;
}

/**
 * Fetches synced (or fallback plain) lyrics from LRCLIB with a 2500ms timeout
 * and an LRU cache (in-memory + localStorage `aether-lyrics-cache-v1`, max 60).
 */
export async function fetchTrackLyrics(
  title: string,
  artist: string
): Promise<LyricsResult | null> {
  const cleanQuery = cleanLyricsQuery(title, artist);
  if (!cleanQuery) return null;

  loadStorageCache();

  const key = cleanQuery.toLowerCase();
  if (lyricsCache.has(key)) {
    const cached = lyricsCache.get(key) ?? null;
    lyricsCache.delete(key);
    lyricsCache.set(key, cached);
    return cached;
  }

  const existing = inFlightLyrics.get(key);
  if (existing) return existing;

  const request = (async (): Promise<LyricsResult | null> => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), LYRICS_TIMEOUT_MS);
    try {
      const url = `https://lrclib.net/api/search?q=${encodeURIComponent(cleanQuery)}`;
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) {
        setCachedLyrics(key, null);
        return null;
      }

      const data = (await res.json()) as unknown;
      if (!Array.isArray(data) || data.length === 0) {
        setCachedLyrics(key, null);
        return null;
      }

      const best = pickBestTrack(data as LrclibSearchItem[], artist);
      if (!best) {
        setCachedLyrics(key, null);
        return null;
      }

      if (best.syncedLyrics?.trim()) {
        const syncedLines = parseSyncedLrc(best.syncedLyrics);
        if (syncedLines.length > 0) {
          const result: LyricsResult = { synced: true, lines: syncedLines };
          setCachedLyrics(key, result);
          return result;
        }
      }

      if (best.plainLyrics?.trim()) {
        const plainLines = best.plainLyrics
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
        if (plainLines.length > 0) {
          const result: LyricsResult = {
            synced: false,
            lines: plainLines.map((t, i) => ({ timeSec: i * 4, text: t })),
          };
          setCachedLyrics(key, result);
          return result;
        }
      }

      setCachedLyrics(key, null);
      return null;
    } catch {
      setCachedLyrics(key, null);
      return null;
    } finally {
      window.clearTimeout(timer);
    }
  })().finally(() => {
    inFlightLyrics.delete(key);
  });

  inFlightLyrics.set(key, request);
  return request;
}

/**
 * Returns the active lyric line index for a given playback position in seconds,
 * or -1 when `lines` is empty.
 */
export function getActiveLyricIndex(lines: LyricLine[], positionSec: number): number {
  if (lines.length === 0) return -1;
  const target = Math.max(0, positionSec);
  if (target < lines[0].timeSec) return 0;

  let low = 0;
  let high = lines.length - 1;
  let active = 0;

  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lines[mid].timeSec <= target) {
      active = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return active;
}
