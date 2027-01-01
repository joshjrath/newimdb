/** Line icon from a path string (24×24 grid). Decorative: always aria-hidden. */
export function Icon({ d, size = 18, className }: { d: string; size?: number; className?: string }) {
  return (
    <svg className={`ico${className ? ` ${className}` : ""}`} viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
}
