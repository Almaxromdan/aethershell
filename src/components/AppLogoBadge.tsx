import React from "react";
import { Music } from "lucide-react";

interface AppLogoBadgeProps {
  brand: string;
  size?: number;
}

const BRAND_COLORS: Record<string, { bg: string; fg: string; title: string }> = {
  youtube: { bg: "#ff0033", fg: "#ffffff", title: "YouTube" },
  spotify: { bg: "#1db954", fg: "#09090b", title: "Spotify" },
  brave: { bg: "#fb542b", fg: "#ffffff", title: "Brave" },
  chrome: { bg: "#27272a", fg: "#ffffff", title: "Google Chrome" },
  edge: { bg: "#18181b", fg: "#ffffff", title: "Microsoft Edge" },
  opera: { bg: "#ff1b2d", fg: "#ffffff", title: "Opera" },
  firefox: { bg: "#ff7139", fg: "#ffffff", title: "Firefox" },
  vlc: { bg: "#ff8800", fg: "#09090b", title: "VLC" },
  applemusic: { bg: "#fa243c", fg: "#ffffff", title: "Apple Music" },
  discord: { bg: "#5865f2", fg: "#ffffff", title: "Discord" },
  music: { bg: "#27272a", fg: "#f4f4f5", title: "Multimedia" },
};

export const AppLogoBadge: React.FC<AppLogoBadgeProps> = ({ brand, size = 24 }) => {
  const meta = BRAND_COLORS[brand] ?? BRAND_COLORS.music;
  const iconSize = Math.round(size * 0.56);

  return (
    <span
      className="app-brand-badge"
      title={meta.title}
      style={{
        width: size,
        height: size,
        background: meta.bg,
        color: meta.fg,
      }}
    >
      {brand === "youtube" && (
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="currentColor">
          <path d="M8 5.5v13l11-6.5-11-6.5z" />
        </svg>
      )}
      {brand === "spotify" && (
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
          <path d="M5 9.5c4.5-1.5 9.5-1.2 14 .8" />
          <path d="M6.5 13.5c3.6-1.1 7.6-.8 11 .7" />
          <path d="M8 17.2c2.8-.8 5.8-.6 8.2.5" />
        </svg>
      )}
      {brand === "chrome" && (
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
          <circle cx="12" cy="12" r="9" />
          <circle cx="12" cy="12" r="3.5" fill="currentColor" />
          <path d="M12 8.5h8.2M8.9 13.8 4.8 6.7M15.1 13.8l-4.1 7.1" />
        </svg>
      )}
      {(brand === "brave" || brand === "edge" || brand === "opera" || brand === "firefox" || brand === "vlc" || brand === "applemusic" || brand === "discord") && (
        <span style={{ fontSize: Math.max(9, Math.round(size * 0.44)), fontWeight: 800, lineHeight: 1 }}>
          {meta.title.slice(0, 1)}
        </span>
      )}
      {brand === "music" && <Music size={iconSize} />}
    </span>
  );
};
