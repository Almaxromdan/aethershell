import React from "react";
import { Music } from "lucide-react";

interface AppLogoBadgeProps {
  brand: string;
  size?: number;
  variant?: "badge" | "cover";
}

const BRAND_META: Record<
  string,
  { bg: string; fg: string; glow: string; title: string }
> = {
  youtube: {
    bg: "linear-gradient(135deg, #ff1a47, #cc0022)",
    fg: "#ffffff",
    glow: "rgba(255, 0, 51, 0.36)",
    title: "YouTube",
  },
  spotify: {
    bg: "linear-gradient(135deg, #1ed760, #158e3f)",
    fg: "#07110a",
    glow: "rgba(29, 185, 84, 0.36)",
    title: "Spotify",
  },
  brave: {
    bg: "linear-gradient(135deg, #ff6b35, #e63900)",
    fg: "#ffffff",
    glow: "rgba(251, 84, 43, 0.34)",
    title: "Brave",
  },
  chrome: {
    bg: "linear-gradient(135deg, #3b82f6, #1d4ed8)",
    fg: "#ffffff",
    glow: "rgba(59, 130, 246, 0.34)",
    title: "Google Chrome",
  },
  edge: {
    bg: "linear-gradient(135deg, #0ea5e9, #0369a1)",
    fg: "#ffffff",
    glow: "rgba(14, 165, 233, 0.34)",
    title: "Microsoft Edge",
  },
  opera: {
    bg: "linear-gradient(135deg, #ff2a43, #b91c1c)",
    fg: "#ffffff",
    glow: "rgba(255, 27, 45, 0.34)",
    title: "Opera",
  },
  firefox: {
    bg: "linear-gradient(135deg, #ff9500, #ea3800)",
    fg: "#ffffff",
    glow: "rgba(255, 113, 57, 0.34)",
    title: "Firefox",
  },
  vlc: {
    bg: "linear-gradient(135deg, #ff9f1c, #e65100)",
    fg: "#09090b",
    glow: "rgba(255, 136, 0, 0.34)",
    title: "VLC",
  },
  applemusic: {
    bg: "linear-gradient(135deg, #ff3b5c, #d6002f)",
    fg: "#ffffff",
    glow: "rgba(250, 36, 60, 0.36)",
    title: "Apple Music",
  },
  discord: {
    bg: "linear-gradient(135deg, #6875f5, #4752c4)",
    fg: "#ffffff",
    glow: "rgba(88, 101, 242, 0.36)",
    title: "Discord",
  },
  music: {
    bg: "linear-gradient(135deg, #3f3f46, #18181b)",
    fg: "#f4f4f5",
    glow: "rgba(228, 228, 231, 0.24)",
    title: "Multimedia",
  },
};

export function getBrandGlowColor(brand: string): string {
  return (BRAND_META[brand] ?? BRAND_META.music).glow;
}

export const AppLogoBadge: React.FC<AppLogoBadgeProps> = ({
  brand,
  size = 24,
  variant = "badge",
}) => {
  const meta = BRAND_META[brand] ?? BRAND_META.music;
  const iconSize = Math.round(size * (variant === "cover" ? 0.58 : 0.56));
  const isCover = variant === "cover";

  return (
    <span
      className={isCover ? "app-brand-cover" : "app-brand-badge"}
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
          <rect x="2" y="5" width="20" height="14" rx="4.5" fill="currentColor" fillOpacity="0.2" />
          <path d="M9.5 8.2v7.6l6.8-3.8-6.8-3.8z" />
        </svg>
      )}
      {brand === "spotify" && (
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
          <path d="M5 9.2c4.5-1.5 9.5-1.2 14 .8" />
          <path d="M6.5 13.2c3.6-1.1 7.6-.8 11 .7" />
          <path d="M8 17c2.8-.8 5.8-.6 8.2.5" />
        </svg>
      )}
      {brand === "chrome" && (
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="12" cy="12" r="9.2" />
          <circle cx="12" cy="12" r="3.6" fill="currentColor" />
          <path d="M12 8.4h8.6M8.8 13.9 4.5 6.5M15.2 13.9l-4.3 7.4" strokeLinecap="round" />
        </svg>
      )}
      {brand === "brave" && (
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 2.5 4.8 6l1.5 9.6L12 21.5l5.7-5.9L19.2 6 12 2.5zm0 3.2 4.1 2-1 6.4L12 17.5 8.9 14.1l-1-6.4 4.1-2z" />
          <path d="M10.2 10.2 12 9l1.8 1.2-.5 2.4-1.3.9-1.3-.9-.5-2.4z" />
        </svg>
      )}
      {brand === "edge" && (
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
          <path d="M20 12.5a8 8 0 1 0-14.8 4.2" />
          <path d="M5.2 16.7C7 19.3 10.2 20.5 13.5 19.8c3.6-.7 5.8-3.8 5.2-6.8-.5-2.5-2.8-4.2-5.4-4-2.3.2-4 2-4 4.2 0 1.8 1.4 3.2 3.2 3.2" />
        </svg>
      )}
      {brand === "opera" && (
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8">
          <ellipse cx="12" cy="12" rx="7.2" ry="8.8" />
          <ellipse cx="12" cy="12" rx="3.4" ry="5.5" strokeWidth="2" />
        </svg>
      )}
      {brand === "firefox" && (
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M19.5 12.5a7.5 7.5 0 1 1-11-6.6c-.8 1.8-.3 3.7 1.3 4.6.4-1.6 1.7-2.7 3.3-3-.7 1.5-.2 3.2 1.2 4.1 1.4.9 3.1.5 4.1-.7.7.5 1.1 1 1.1 1.6z" />
          <circle cx="12.5" cy="13.5" r="2.6" fill="currentColor" fillOpacity="0.25" />
        </svg>
      )}
      {brand === "vlc" && (
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
          <path d="M12 3.5 7.2 18.5h9.6L12 3.5z" fill="currentColor" fillOpacity="0.22" />
          <path d="M8.8 13.5h6.4M10 9.5h4" strokeLinecap="round" />
          <path d="M4.5 19.5h15" strokeLinecap="round" strokeWidth="2.4" />
        </svg>
      )}
      {brand === "applemusic" && (
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="currentColor">
          <path d="M9.5 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zm10-2a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z" />
          <path d="M8.5 17V6.6l11-2.1v10.5h-1.8V6.8l-7.4 1.4V17H8.5z" />
        </svg>
      )}
      {brand === "discord" && (
        <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="currentColor">
          <path d="M19.3 6.3a15.3 15.3 0 0 0-3.8-1.2l-.4.9a13.7 13.7 0 0 1 3.2 1.3c-3.9-1.8-8.7-1.8-12.6 0a13.7 13.7 0 0 1 3.2-1.3l-.4-.9a15.3 15.3 0 0 0-3.8 1.2C2.3 10 1.6 13.6 2 17.1a15.6 15.6 0 0 0 4.6 2.3l1-1.6a10 10 0 0 1-1.6-.8l.4-.3c3.4 1.6 7.8 1.6 11.2 0l.4.3a10 10 0 0 1-1.6.8l1 1.6a15.6 15.6 0 0 0 4.6-2.3c.5-4.1-.8-7.7-2.7-10.8zM9.2 14.9c-.9 0-1.6-.8-1.6-1.8s.7-1.8 1.6-1.8c.9 0 1.6.8 1.6 1.8s-.7 1.8-1.6 1.8zm5.6 0c-.9 0-1.6-.8-1.6-1.8s.7-1.8 1.6-1.8c.9 0 1.6.8 1.6 1.8s-.7 1.8-1.6 1.8z" />
        </svg>
      )}
      {(!BRAND_META[brand] || brand === "music") && <Music size={iconSize} />}
    </span>
  );
};
