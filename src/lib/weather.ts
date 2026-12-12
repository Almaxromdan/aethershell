export interface WeatherSnapshot {
  tempC: number;
  label: string;
  kind: "sun" | "cloud" | "rain" | "storm" | "snow";
  city: string;
}

interface ApproxLocation {
  lat: number;
  lon: number;
  city: string;
}

interface PersistedWeatherCache {
  timestamp: number;
  timeZone: string;
  snapshot: WeatherSnapshot;
}

interface OpenMeteoResponse {
  current?: {
    temperature_2m?: number;
    weather_code?: number;
  };
}

const STORAGE_KEY = "aether-weather-cache-v1";
const CACHE_TTL_MS = 20 * 60 * 1000;
const WEATHER_TIMEOUT_MS = 2500;

const TIMEZONE_LOCATIONS: Record<string, ApproxLocation> = {
  "America/Mexico_City": { lat: 19.43, lon: -99.13, city: "CDMX" },
  "America/Monterrey": { lat: 25.69, lon: -100.32, city: "Monterrey" },
  "America/Cancun": { lat: 21.16, lon: -86.85, city: "Cancún" },
  "America/Tijuana": { lat: 32.51, lon: -117.04, city: "Tijuana" },
  "America/Chihuahua": { lat: 28.63, lon: -106.09, city: "Chihuahua" },
  "America/Hermosillo": { lat: 29.07, lon: -110.96, city: "Hermosillo" },
  "America/Mazatlan": { lat: 23.25, lon: -106.41, city: "Mazatlán" },
  "America/Merida": { lat: 20.97, lon: -89.62, city: "Mérida" },
  "America/Matamoros": { lat: 25.87, lon: -97.5, city: "Matamoros" },
  "America/Ciudad_Juarez": { lat: 31.69, lon: -106.42, city: "Juárez" },
  "America/Bogota": { lat: 4.71, lon: -74.07, city: "Bogotá" },
  "America/Lima": { lat: -12.05, lon: -77.04, city: "Lima" },
  "America/Santiago": { lat: -33.45, lon: -70.67, city: "Santiago" },
  "America/Argentina/Buenos_Aires": { lat: -34.6, lon: -58.38, city: "Buenos Aires" },
  "America/Buenos_Aires": { lat: -34.6, lon: -58.38, city: "Buenos Aires" },
  "Europe/Madrid": { lat: 40.42, lon: -3.7, city: "Madrid" },
  "America/New_York": { lat: 40.71, lon: -74.01, city: "New York" },
  "America/Chicago": { lat: 41.88, lon: -87.63, city: "Chicago" },
  "America/Los_Angeles": { lat: 34.05, lon: -118.24, city: "Los Angeles" },
};

const FALLBACK_LOCATION: ApproxLocation = {
  lat: 19.43,
  lon: -99.13,
  city: "Local",
};

let memoryCache: PersistedWeatherCache | null = null;
let inFlightWeather: Promise<WeatherSnapshot | null> | null = null;

function resolveLocationFromTimeZone(): { timeZone: string; location: ApproxLocation } {
  try {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const location = TIMEZONE_LOCATIONS[timeZone] ?? FALLBACK_LOCATION;
    return { timeZone, location };
  } catch {
    return { timeZone: "UTC", location: FALLBACK_LOCATION };
  }
}

function isValidKind(kind: unknown): kind is WeatherSnapshot["kind"] {
  return (
    kind === "sun" ||
    kind === "cloud" ||
    kind === "rain" ||
    kind === "storm" ||
    kind === "snow"
  );
}

function readCachedWeather(timeZone: string): WeatherSnapshot | null {
  const now = Date.now();
  if (
    memoryCache &&
    memoryCache.timeZone === timeZone &&
    now - memoryCache.timestamp < CACHE_TTL_MS
  ) {
    return memoryCache.snapshot;
  }

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedWeatherCache>;
    if (
      typeof parsed.timestamp !== "number" ||
      typeof parsed.timeZone !== "string" ||
      parsed.timeZone !== timeZone ||
      now - parsed.timestamp >= CACHE_TTL_MS ||
      !parsed.snapshot ||
      typeof parsed.snapshot.tempC !== "number" ||
      !Number.isFinite(parsed.snapshot.tempC) ||
      typeof parsed.snapshot.label !== "string" ||
      !isValidKind(parsed.snapshot.kind) ||
      typeof parsed.snapshot.city !== "string"
    ) {
      return null;
    }
    const valid: PersistedWeatherCache = {
      timestamp: parsed.timestamp,
      timeZone: parsed.timeZone,
      snapshot: parsed.snapshot,
    };
    memoryCache = valid;
    return valid.snapshot;
  } catch {
    return null;
  }
}

function writeCachedWeather(timeZone: string, snapshot: WeatherSnapshot) {
  const entry: PersistedWeatherCache = {
    timestamp: Date.now(),
    timeZone,
    snapshot,
  };
  memoryCache = entry;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entry));
  } catch {
    // Ignore localStorage quota or availability errors
  }
}

function mapWmoWeatherCode(code: number): {
  label: string;
  kind: WeatherSnapshot["kind"];
} {
  if (code >= 95) {
    return { label: "Tormenta", kind: "storm" };
  }
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
    return { label: "Nieve", kind: "snow" };
  }
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) {
    return { label: "Lluvia", kind: "rain" };
  }
  if ((code >= 2 && code <= 3) || code === 45 || code === 48) {
    return { label: "Nublado", kind: "cloud" };
  }
  return { label: "Despejado", kind: "sun" };
}

/**
 * Fetches minimalist local weather using Open-Meteo based purely on system
 * timezone (never triggering browser geolocation prompts). Cached for 20 minutes
 * in `localStorage` (`aether-weather-cache-v1`).
 */
export async function fetchLocalWeather(): Promise<WeatherSnapshot | null> {
  const { timeZone, location } = resolveLocationFromTimeZone();
  const cached = readCachedWeather(timeZone);
  if (cached) return cached;

  if (inFlightWeather) return inFlightWeather;

  inFlightWeather = (async (): Promise<WeatherSnapshot | null> => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), WEATHER_TIMEOUT_MS);
    try {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${location.lat}&longitude=${location.lon}&current=temperature_2m,weather_code&timezone=auto`;
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) return null;

      const data = (await res.json()) as OpenMeteoResponse;
      const tempRaw = data.current?.temperature_2m;
      const codeRaw = data.current?.weather_code;
      if (typeof tempRaw !== "number" || !Number.isFinite(tempRaw)) {
        return null;
      }

      const { label, kind } = mapWmoWeatherCode(
        typeof codeRaw === "number" && Number.isFinite(codeRaw) ? codeRaw : 0
      );

      const snapshot: WeatherSnapshot = {
        tempC: Math.round(tempRaw),
        label,
        kind,
        city: location.city,
      };
      writeCachedWeather(timeZone, snapshot);
      return snapshot;
    } catch {
      return null;
    } finally {
      window.clearTimeout(timer);
    }
  })().finally(() => {
    inFlightWeather = null;
  });

  return inFlightWeather;
}
