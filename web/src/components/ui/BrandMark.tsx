import React, { useId } from 'react';

/**
 * Folio "Swiss Grid" BrandMark (Scheme E).
 * High-contrast porcelain tile with modular geometric F + electric indigo + emerald tick.
 */
export const BrandMark: React.FC<{ size?: number; className?: string }> = ({ size = 28, className = '' }) => {
  const uid = useId().replace(/:/g, '');
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center select-none ${className}`}
      style={{
        width: size,
        height: size,
        filter: 'drop-shadow(0 4px 10px rgba(11, 13, 20, 0.22))',
      }}
      aria-hidden="true"
    >
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width={size} height={size}>
        <defs>
          <linearGradient id={`folio-bg-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="100%" stopColor="#e8ecf4" />
          </linearGradient>
          <linearGradient id={`folio-acc-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#6f61ff" />
            <stop offset="100%" stopColor="#4a3cf0" />
          </linearGradient>
        </defs>
        <rect width="512" height="512" rx="124" fill={`url(#folio-bg-${uid})`} />
        <rect
          x="8"
          y="8"
          width="496"
          height="496"
          rx="116"
          fill="none"
          stroke="rgba(11,13,20,0.12)"
          strokeWidth="12"
        />
        <rect x="136" y="122" width="76" height="268" rx="22" fill="#0d1018" />
        <rect x="234" y="122" width="146" height="72" rx="22" fill={`url(#folio-acc-${uid})`} />
        <rect x="234" y="216" width="108" height="68" rx="20" fill="#0d1018" />
        <rect x="234" y="316" width="44" height="74" rx="14" fill="#cbd3e3" />
        <rect x="294" y="340" width="44" height="50" rx="14" fill="#cbd3e3" />
        <rect x="354" y="302" width="26" height="88" rx="13" fill="#10b981" />
      </svg>
    </span>
  );
};
