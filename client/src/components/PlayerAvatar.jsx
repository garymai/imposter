import React from 'react';

export const AVATARS = ['🦊', '🐱', '🐶', '🦁', '🐼', '🐨', '🦄', '🐸', '🐵', '🐙', '🦉', '🐯'];

export const AVATAR_LABELS = {
  '🦊': 'Fox',
  '🐱': 'Cat',
  '🐶': 'Dog',
  '🦁': 'Lion',
  '🐼': 'Panda',
  '🐨': 'Koala',
  '🦄': 'Unicorn',
  '🐸': 'Frog',
  '🐵': 'Monkey',
  '🐙': 'Octopus',
  '🦉': 'Owl',
  '🐯': 'Tiger'
};

export const AVATAR_HATS = [
  { id: null, label: 'None' },
  { id: 'crown', label: 'Crown' },
  { id: 'tophat', label: 'Top Hat' },
  { id: 'cap', label: 'Cap' },
  { id: 'party', label: 'Party Hat' },
  { id: 'cowboy', label: 'Cowboy' },
  { id: 'wizard', label: 'Wizard' },
  { id: 'grad', label: 'Grad Cap' },
  { id: 'santa', label: 'Santa' },
  { id: 'halo', label: 'Halo' },
  { id: 'horns', label: 'Horns' },
  { id: 'sunglasses', label: 'Shades' },
  { id: 'bow', label: 'Bow' },
  { id: 'headphones', label: 'Headphones' }
];

const ALLOWED_HAT_SET = new Set(AVATAR_HATS.filter((h) => h.id).map((h) => h.id));

export const DRAW_COLORS = [
  '#ffffff',
  '#0f172a',
  '#f43f5e',
  '#fb923c',
  '#facc15',
  '#4ade80',
  '#38bdf8',
  '#818cf8',
  '#e879f9',
  '#92400e'
];

export const MIN_DRAW_WIDTH = 1;
export const MAX_DRAW_WIDTH = 16;
export const DEFAULT_DRAW_WIDTH = 4;

export const AVATAR_CANVAS_SIZE = 128;
export const MAX_AVATAR_DRAWING_CHARS = 22000;

const AVATAR_DRAWING_DATA_URL_RE = /^data:image\/(webp|png);base64,([A-Za-z0-9+/]+=*)$/;

export function isValidAvatarDrawingDataUrl(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_AVATAR_DRAWING_CHARS) {
    return false;
  }
  const match = raw.match(AVATAR_DRAWING_DATA_URL_RE);
  if (!match) return false;
  const b64 = match[2];
  return b64.length > 0 && b64.length % 4 === 0;
}

export function normalizeAvatarCustom(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const hat = typeof raw.hat === 'string' && ALLOWED_HAT_SET.has(raw.hat) ? raw.hat : null;
  const drawing = isValidAvatarDrawingDataUrl(raw.drawing) ? raw.drawing : null;

  if (!hat && !drawing) return null;
  return { hat, drawing };
}

export function HatSvg({ hat }) {
  switch (hat) {
    case 'crown':
      return (
        <g>
          <path
            d="M22 30 L16 8 L36 20 L50 4 L64 20 L84 8 L78 30 Z"
            fill="#facc15"
            stroke="#a16207"
            strokeWidth="3"
            strokeLinejoin="round"
          />
          <rect x="20" y="26" width="60" height="8" rx="3" fill="#eab308" stroke="#a16207" strokeWidth="2.5" />
          <circle cx="50" cy="18" r="3.5" fill="#f43f5e" />
          <circle cx="30" cy="21" r="2.8" fill="#38bdf8" />
          <circle cx="70" cy="21" r="2.8" fill="#4ade80" />
        </g>
      );
    case 'tophat':
      return (
        <g>
          <rect x="28" y="-2" width="44" height="29" rx="4" fill="#1e293b" stroke="#020617" strokeWidth="3" />
          <rect x="28" y="19" width="44" height="6" fill="#e11d48" />
          <ellipse cx="50" cy="28" rx="34" ry="6" fill="#0f172a" stroke="#334155" strokeWidth="2.5" />
        </g>
      );
    case 'cap':
      return (
        <g>
          <path
            d="M20 28 C20 8, 80 8, 80 28 Z"
            fill="#2563eb"
            stroke="#1e3a8a"
            strokeWidth="3"
            strokeLinejoin="round"
          />
          <circle cx="50" cy="10" r="3.2" fill="#1d4ed8" stroke="#1e3a8a" strokeWidth="1.5" />
          <path
            d="M20 27 L88 29 C86 35, 62 35, 22 31 Z"
            fill="#1d4ed8"
            stroke="#1e3a8a"
            strokeWidth="2.5"
            strokeLinejoin="round"
          />
          <ellipse cx="50" cy="21" rx="8" ry="4" fill="#ffffff" opacity="0.9" />
        </g>
      );
    case 'party':
      return (
        <g>
          <polygon points="50,-8 25,30 75,30" fill="#ec4899" stroke="#9d174d" strokeWidth="2.5" strokeLinejoin="round" />
          <path d="M35 15 L65 15" stroke="#facc15" strokeWidth="4" />
          <path d="M30 23 L70 23" stroke="#38bdf8" strokeWidth="4" />
          <circle cx="50" cy="-9" r="6" fill="#facc15" stroke="#a16207" strokeWidth="2" />
        </g>
      );
    case 'cowboy':
      return (
        <g>
          <path
            d="M28 26 L33 6 C40 12, 60 12, 67 6 L72 26 Z"
            fill="#92400e"
            stroke="#451a03"
            strokeWidth="3"
            strokeLinejoin="round"
          />
          <rect x="29" y="20" width="42" height="5" fill="#d97706" />
          <path
            d="M6 26 C18 35, 82 35, 94 26 C88 21, 75 24, 50 24 C25 24, 12 21, 6 26 Z"
            fill="#b45309"
            stroke="#451a03"
            strokeWidth="2.8"
            strokeLinejoin="round"
          />
        </g>
      );
    case 'wizard':
      return (
        <g>
          <polygon points="50,-12 22,28 78,28" fill="#4f46e5" stroke="#312e81" strokeWidth="3" strokeLinejoin="round" />
          <ellipse cx="50" cy="29" rx="35" ry="6.5" fill="#4338ca" stroke="#312e81" strokeWidth="2.5" />
          <circle cx="44" cy="14" r="3" fill="#facc15" />
          <circle cx="59" cy="20" r="2.2" fill="#fde047" />
          <circle cx="52" cy="5" r="2" fill="#ffffff" />
        </g>
      );
    case 'grad':
      return (
        <g>
          <rect x="30" y="18" width="40" height="14" rx="3" fill="#1e293b" stroke="#020617" strokeWidth="2.5" />
          <polygon points="50,2 10,16 50,28 90,16" fill="#0f172a" stroke="#334155" strokeWidth="2.8" strokeLinejoin="round" />
          <path d="M50 15 L84 18 L84 35" fill="none" stroke="#facc15" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="84" cy="36" r="3.2" fill="#eab308" />
        </g>
      );
    case 'santa':
      return (
        <g>
          <path
            d="M20 26 C26 0, 62 -4, 80 14 L86 24 L74 22 C66 14, 52 18, 42 26 Z"
            fill="#e11d48"
            stroke="#9f1239"
            strokeWidth="2.8"
            strokeLinejoin="round"
          />
          <rect x="18" y="22" width="60" height="11" rx="5.5" fill="#f8fafc" stroke="#cbd5e1" strokeWidth="2" />
          <circle cx="84" cy="23" r="6.5" fill="#f8fafc" stroke="#cbd5e1" strokeWidth="2" />
        </g>
      );
    case 'halo':
      return (
        <g>
          <ellipse cx="50" cy="8" rx="30" ry="7.5" fill="none" stroke="#facc15" strokeWidth="7" opacity="0.4" />
          <ellipse cx="50" cy="8" rx="30" ry="7.5" fill="none" stroke="#fef08a" strokeWidth="4" />
        </g>
      );
    case 'horns':
      return (
        <g>
          <path
            d="M24 28 C14 14, 16 0, 26 -2 C25 10, 32 16, 36 26 Z"
            fill="#e11d48"
            stroke="#881337"
            strokeWidth="2.5"
            strokeLinejoin="round"
          />
          <path
            d="M76 28 C86 14, 84 0, 74 -2 C75 10, 68 16, 64 26 Z"
            fill="#e11d48"
            stroke="#881337"
            strokeWidth="2.5"
            strokeLinejoin="round"
          />
        </g>
      );
    case 'sunglasses':
      return (
        <g>
          <path d="M12 42 L20 42 M80 42 L88 42" stroke="#475569" strokeWidth="3.5" strokeLinecap="round" />
          <rect x="17" y="37" width="28" height="17" rx="5" fill="#0f172a" stroke="#64748b" strokeWidth="2.5" />
          <rect x="55" y="37" width="28" height="17" rx="5" fill="#0f172a" stroke="#64748b" strokeWidth="2.5" />
          <path d="M45 43 C48 40, 52 40, 55 43" fill="none" stroke="#334155" strokeWidth="3.5" strokeLinecap="round" />
          <path d="M22 41 L30 50 M27 41 L33 48 M60 41 L68 50 M65 41 L71 48" stroke="#94a3b8" strokeWidth="2" opacity="0.65" strokeLinecap="round" />
        </g>
      );
    case 'bow':
      return (
        <g transform="translate(64 18) rotate(14)">
          <path d="M0 0 L-16 -10 C-20 -2, -20 6, -16 12 Z" fill="#f472b6" stroke="#be185d" strokeWidth="2.5" strokeLinejoin="round" />
          <path d="M0 0 L16 -10 C20 -2, 20 6, 16 12 Z" fill="#f472b6" stroke="#be185d" strokeWidth="2.5" strokeLinejoin="round" />
          <circle cx="0" cy="1" r="5" fill="#ec4899" stroke="#be185d" strokeWidth="2" />
        </g>
      );
    case 'headphones':
      return (
        <g>
          <path
            d="M14 50 C14 14, 86 14, 86 50"
            fill="none"
            stroke="#38bdf8"
            strokeWidth="7"
            strokeLinecap="round"
          />
          <path
            d="M14 50 C14 14, 86 14, 86 50"
            fill="none"
            stroke="#0284c7"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          <rect x="6" y="40" width="13" height="26" rx="6" fill="#0f172a" stroke="#38bdf8" strokeWidth="3" />
          <rect x="81" y="40" width="13" height="26" rx="6" fill="#0f172a" stroke="#38bdf8" strokeWidth="3" />
        </g>
      );
    default:
      return null;
  }
}

const SIZE_CLASSES = {
  xs: 'w-6 h-6 text-base leading-none',
  sm: 'w-8 h-8 text-xl leading-none',
  md: 'w-10 h-10 text-2xl leading-none',
  lg: 'w-14 h-14 text-4xl leading-none',
  xl: 'w-16 h-16 text-5xl leading-none',
  '2xl': 'w-24 h-24 text-6xl leading-none'
};

export default function PlayerAvatar({
  avatar = '🦊',
  avatarCustom = null,
  size = 'md',
  className = ''
}) {
  const custom = normalizeAvatarCustom(avatarCustom);
  const sizeClass = SIZE_CLASSES[size] || SIZE_CLASSES.md;

  return (
    <span
      aria-hidden="true"
      className={`relative inline-flex items-center justify-center flex-shrink-0 select-none overflow-visible ${sizeClass} ${className}`}
    >
      <span className="leading-none">{avatar || '🦊'}</span>
      {custom?.hat && (
        <svg
          viewBox="0 0 100 100"
          aria-hidden="true"
          className="absolute inset-0 w-full h-full pointer-events-none overflow-visible"
        >
          <HatSvg hat={custom.hat} />
        </svg>
      )}
      {custom?.drawing && (
        <img
          src={custom.drawing}
          alt=""
          aria-hidden="true"
          draggable={false}
          decoding="async"
          className="absolute inset-0 w-full h-full pointer-events-none select-none object-contain"
        />
      )}
    </span>
  );
}
