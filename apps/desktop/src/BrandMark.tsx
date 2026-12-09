import { useId, type ReactElement } from "react";

export interface BrandMarkProps {
  size?: number;
  className?: string;
  label?: string;
}

export function BrandMark({ size = 22, className, label }: BrandMarkProps): ReactElement {
  const uid = useId().replace(/:/g, "");
  const bgId = `bm-bg-${uid}`;
  const bloomId = `bm-bloom-${uid}`;
  const rimId = `bm-rim-${uid}`;
  const pearlBrightId = `bm-pb-${uid}`;
  const pearlMidId = `bm-pm-${uid}`;
  const cyanBrightId = `bm-cb-${uid}`;
  const cyanDeepId = `bm-cd-${uid}`;
  const clipId = `bm-clip-${uid}`;

  const a11yProps = label
    ? ({ role: "img" as const, "aria-label": label })
    : ({ "aria-hidden": true as const });

  const crispDetail = size >= 32;

  return (
    <svg
      data-testid="brand-mark"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      width={size}
      height={size}
      className={className}
      {...a11yProps}
    >
      <defs>
        <linearGradient id={bgId} x1="4" y1="2" x2="60" y2="62" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#221f5e" />
          <stop offset="48%" stopColor="#111735" />
          <stop offset="100%" stopColor="#070b18" />
        </linearGradient>
        <radialGradient id={bloomId} cx="38%" cy="22%" r="65%">
          <stop offset="0%" stopColor="#6366f1" stopOpacity="0.34" />
          <stop offset="100%" stopColor="#070b18" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={rimId} x1="32" y1="2" x2="32" y2="62" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.34" />
          <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.16" />
        </linearGradient>
        <linearGradient id={pearlBrightId} x1="14" y1="16" x2="32" y2="50" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="100%" stopColor="#cbd5e1" />
        </linearGradient>
        <linearGradient id={pearlMidId} x1="20" y1="16" x2="32" y2="44" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#e2e8f0" />
          <stop offset="100%" stopColor="#94a3b8" />
        </linearGradient>
        <linearGradient id={cyanBrightId} x1="39" y1="16" x2="32" y2="44" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#a5f3fc" />
          <stop offset="100%" stopColor="#0891b2" />
        </linearGradient>
        <linearGradient id={cyanDeepId} x1="50" y1="16" x2="32" y2="50" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38bdf8" />
          <stop offset="100%" stopColor="#1d4ed8" />
        </linearGradient>
        <clipPath id={clipId}>
          <rect x="2" y="2" width="60" height="60" rx="15" />
        </clipPath>
      </defs>

      <g clipPath={`url(#${clipId})`}>
        <rect x="2" y="2" width="60" height="60" fill={`url(#${bgId})`} />
        <rect x="2" y="2" width="60" height="60" fill={`url(#${bloomId})`} />
        {crispDetail && (
          <g stroke="#94a3b8" strokeOpacity="0.11" strokeWidth="0.75" fill="none">
            <line x1="16" y1="2" x2="16" y2="62" />
            <line x1="32" y1="2" x2="32" y2="62" />
            <line x1="48" y1="2" x2="48" y2="62" />
            <line x1="2" y1="16" x2="62" y2="16" />
            <line x1="2" y1="32" x2="62" y2="32" />
            <line x1="2" y1="48" x2="62" y2="48" />
            <circle cx="32" cy="31" r="17" stroke="#38bdf8" strokeOpacity="0.16" strokeDasharray="2.5 2.5" />
          </g>
        )}
        <rect x="2.75" y="2.75" width="58.5" height="58.5" rx="14.25" fill="none" stroke={`url(#${rimId})`} strokeWidth="1.5" />
      </g>

      <polygon points="14,16 19.5,16 32,42 32,50" fill={`url(#${pearlBrightId})`} />
      <polygon points="19.5,16 25,16 32,35 32,42" fill={`url(#${pearlMidId})`} />
      <polygon points="39,16 44.5,16 32,42 32,35" fill={`url(#${cyanBrightId})`} />
      <polygon points="44.5,16 50,16 32,50 32,42" fill={`url(#${cyanDeepId})`} />
    </svg>
  );
}
