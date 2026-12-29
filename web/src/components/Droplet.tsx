export function Droplet({ className }: { className?: string }) {
  return (
    <svg className={className ?? 'dn-drop'} viewBox="354 297.48 316 450.54" fill="currentColor" aria-hidden="true">
      <path d="M 494.75 307.36 A 20 20 0 0 1 529.25 307.36 L 648.24 510 A 158 158 0 1 1 375.76 510 Z" />
    </svg>
  );
}

export function OutboundArrow() {
  return (
    <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" strokeLinejoin="miter" aria-hidden="true">
      <path d="M2.25 9.75 9.5 2.5" />
      <path d="M4.25 2.25H9.75V7.75" />
    </svg>
  );
}
