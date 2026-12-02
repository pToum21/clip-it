export function BrandMark({ className = "" }: { className?: string }) {
  return (
    <div
      className={`inline-flex items-center bg-ink px-3 py-2 text-paper font-display text-xl tracking-[0.18em] ${className}`}
    >
      CLIPSEY
    </div>
  );
}
