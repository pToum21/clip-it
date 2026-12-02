import Image from "next/image";

type SketchArtProps = {
  className?: string;
  piece?: "clapper" | "glyph" | "cloud";
  /** Visual role — sizes/opacity defaults differ by placement */
  tone?: "ghost" | "stamp" | "hero" | "backdrop";
  priority?: boolean;
};

const SRC = {
  clapper: "/brand/clipsey-clapper.png",
  glyph: "/brand/clipsey-glyph.png",
  cloud: "/brand/clipsey-cloud.png",
} as const;

const TONE = {
  ghost: "opacity-40 sm:opacity-50",
  stamp: "opacity-95",
  hero: "opacity-55 sm:opacity-65",
  backdrop: "opacity-45 sm:opacity-55",
} as const;

export function SketchArt({
  className = "",
  piece = "clapper",
  tone = "ghost",
  priority = false,
}: SketchArtProps) {
  // Dark-on-black Throwie PNGs need invert+multiply to read on paper UI.
  const inkLift =
    piece === "glyph" || piece === "cloud"
      ? "mix-blend-multiply [filter:invert(1)_contrast(1.55)_brightness(1.15)]"
      : "mix-blend-multiply";

  return (
    <Image
      src={SRC[piece]}
      alt=""
      aria-hidden
      width={1024}
      height={1024}
      priority={priority}
      className={`pointer-events-none select-none object-contain ${TONE[tone]} ${inkLift} ${className}`}
    />
  );
}

/** Full-bleed sketch layer that sits behind dashboard panels. */
export function SketchBackdrop() {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 overflow-hidden z-0"
    >
      <SketchArt
        piece="clapper"
        tone="backdrop"
        className="absolute -right-[8%] top-[12%] w-[min(52vw,420px)] rotate-[-18deg] float-tilt"
      />
      <SketchArt
        piece="glyph"
        tone="backdrop"
        className="absolute -left-[6%] bottom-[8%] w-[min(46vw,360px)] rotate-[22deg]"
      />
      <SketchArt
        piece="cloud"
        tone="backdrop"
        className="absolute right-[8%] bottom-[-4%] w-[min(58vw,480px)] cloud-drift"
      />
      <SketchArt
        piece="cloud"
        tone="ghost"
        className="absolute left-[18%] top-[-6%] w-[min(40vw,300px)] rotate-[-8deg] opacity-30 hidden md:block"
      />
    </div>
  );
}
