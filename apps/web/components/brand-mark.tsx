import Image from "next/image";
import Link from "next/link";

export function BrandMark({
  className = "",
  priority = false,
  href = "/",
}: {
  className?: string;
  priority?: boolean;
  /** Set to null to render without a link (e.g. decorative). */
  href?: string | null;
}) {
  const mark = (
    <Image
      src="/brand/clipsey-logo.png"
      alt="CLIPSEY"
      width={720}
      height={180}
      priority={priority}
      className={`h-8 w-auto sm:h-9 block select-none ${className}`}
    />
  );

  if (!href) return mark;

  return (
    <Link href={href} aria-label="CLIPSEY home" className="inline-block shrink-0">
      {mark}
    </Link>
  );
}
