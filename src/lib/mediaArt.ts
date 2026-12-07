import type { MediaNowPlaying } from "../types";

const artCache = new Map<string, string | null>();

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
    .replace(/\((official\s*(music\s*)?video|official\s*audio|video\s*oficial|audio|lyrics?)\)/gi, "")
    .replace(/\[(official\s*(music\s*)?video|official\s*audio|audio|lyrics?)\]/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  const artist = media.artist.trim();
  if (artist && !cleanedTitle.toLowerCase().includes(artist.toLowerCase())) {
    return `${artist} ${cleanedTitle}`.trim();
  }
  return cleanedTitle || artist;
}

/**
 * Looks up a 300x300 HD album cover from iTunes Search API when SMTC
 * did not provide artwork and the active media is classified as music.
 * Results (including misses) are cached in memory per track.
 */
export async function lookupOnlineAlbumArt(media: MediaNowPlaying): Promise<string | null> {
  if (!media.has_session) return null;
  const key = `${media.app_brand}|${media.artist}|${media.title}`;
  if (artCache.has(key)) {
    return artCache.get(key) ?? null;
  }
  if (!isMusicMedia(media)) {
    artCache.set(key, null);
    return null;
  }

  const query = cleanMusicQuery(media);
  if (!query) {
    artCache.set(key, null);
    return null;
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 3500);
  try {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&limit=1`;
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      artCache.set(key, null);
      return null;
    }
    const data = (await res.json()) as { results?: Array<{ artworkUrl100?: string }> };
    const rawArt = data.results?.[0]?.artworkUrl100;
    const hdArt = rawArt ? rawArt.replace(/100x100bb/i, "300x300bb") : null;
    artCache.set(key, hdArt);
    return hdArt;
  } catch {
    artCache.set(key, null);
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}
