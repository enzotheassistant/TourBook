import type { SelectHTMLAttributes } from 'react';

type FlatSelectProps = SelectHTMLAttributes<HTMLSelectElement> & {
  /** Classes for the outer box (width, flex). */
  wrapperClassName?: string;
  /** Slimmer version for lists (team rows, access levels). */
  compact?: boolean;
  /** Grey text, e.g. for "No access". */
  muted?: boolean;
};

/**
 * A dropdown with TourBook's own flat look: dark box, thin border, small grey
 * arrow. Without this, Safari on Mac and iPhone draws its own glossy button.
 */
export function FlatSelect({ wrapperClassName = '', compact = false, muted = false, className = '', children, ...selectProps }: FlatSelectProps) {
  const sizing = compact ? 'h-9 pl-3 pr-8 sm:h-10' : 'h-11 pl-4 pr-10';
  return (
    <span className={`relative block ${wrapperClassName}`}>
      <select
        {...selectProps}
        className={`w-full appearance-none rounded-[10px] border border-white/10 bg-black/20 ${sizing} text-sm ${muted ? 'text-zinc-400' : 'text-zinc-100'} outline-none transition hover:border-white/20 focus:border-accent/40 disabled:cursor-not-allowed disabled:opacity-60 ${className}`}
      >
        {children}
      </select>
      <span className={`pointer-events-none absolute inset-y-0 flex items-center text-zinc-400 ${compact ? 'right-2.5' : 'right-4'}`}>
        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className="h-4 w-4">
          <path d="M5 7.5L10 12.5L15 7.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    </span>
  );
}
