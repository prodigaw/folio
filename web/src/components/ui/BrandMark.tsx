import React, { useId } from 'react';

/**
 * Folio "Pulse Terminal" BrandMark (Scheme E).
 * Dark obsidian terminal tile with subtle horizontal grid lines,
 * glowing emerald equity pulse polyline with area wash, and live endpoint node.
 */
export const BrandMark: React.FC<{ size?: number; className?: string }> = ({ size = 28, className = '' }) => {
  const uid = useId().replace(/:/g, '');
  const points = '92,352 160,304 214,328 286,226 338,262 420,150';
  const areaPath = 'M92,352 L160,304 L214,328 L286,226 L338,262 L420,150 L420,512 L92,512 Z';

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center select-none ${className}`}
      style={{
        width: size,
        height: size,
        filter: 'drop-shadow(0 4px 10px rgba(4, 5, 7, 0.35))',
      }}
      aria-hidden="true"
    >
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width={size} height={size}>
        <defs>
          <linearGradient id={`folio-bg-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#11141c" />
            <stop offset="1" stopColor="#040507" />
          </linearGradient>
          <linearGradient id={`folio-ar-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#34d399" stopOpacity="0.38" />
            <stop offset="0.8" stopColor="#34d399" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={`folio-ln-${uid}`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="#10b981" />
            <stop offset="1" stopColor="#a7f3d0" />
          </linearGradient>
          <filter id={`folio-glow-${uid}`} x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="10" />
          </filter>
          <clipPath id={`folio-clip-${uid}`}>
            <rect width="512" height="512" rx="116" />
          </clipPath>
          <radialGradient id={`folio-hl-${uid}`} cx="0.22" cy="0.1" r="0.8">
            <stop offset="0" stopColor="#ffffff" stopOpacity="0.22" />
            <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
          </radialGradient>
        </defs>
        <g clipPath={`url(#folio-clip-${uid})`}>
          <rect width="512" height="512" fill={`url(#folio-bg-${uid})`} />
          <rect width="512" height="512" fill={`url(#folio-hl-${uid})`} />
          <line x1="0" y1="128" x2="512" y2="128" stroke="#ffffff" strokeOpacity="0.05" strokeWidth="3" />
          <line x1="0" y1="224" x2="512" y2="224" stroke="#ffffff" strokeOpacity="0.05" strokeWidth="3" />
          <line x1="0" y1="320" x2="512" y2="320" stroke="#ffffff" strokeOpacity="0.05" strokeWidth="3" />
          <line x1="0" y1="416" x2="512" y2="416" stroke="#ffffff" strokeOpacity="0.05" strokeWidth="3" />
          <path d={areaPath} fill={`url(#folio-ar-${uid})`} />
          <polyline
            points={points}
            fill="none"
            stroke="#34d399"
            strokeWidth="30"
            strokeLinecap="round"
            strokeLinejoin="round"
            filter={`url(#folio-glow-${uid})`}
            opacity="0.7"
          />
          <polyline
            points={points}
            fill="none"
            stroke={`url(#folio-ln-${uid})`}
            strokeWidth="26"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="420" cy="150" r="44" fill="#34d399" opacity="0.22" />
          <circle cx="420" cy="150" r="24" fill="#ecfdf5" />
        </g>
        <rect
          x="3"
          y="3"
          width="506"
          height="506"
          rx="113"
          fill="none"
          stroke="#ffffff"
          strokeOpacity="0.10"
          strokeWidth="6"
        />
      </svg>
    </span>
  );
};
