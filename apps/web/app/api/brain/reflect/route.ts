import { reflectAllBrandBriefs, refreshPostSuggestions } from "@clipsey/agent";
import { NextResponse } from "next/server";
import { workerFetch, workerUrl } from "@/lib/worker";

export const maxDuration = 120;

/** Run brand reflection + post suggestions (prefer Railway worker). */
export async function POST() {
  try {
    if (workerUrl()) {
      const res = await workerFetch("/brain/reflect", { method: "POST", body: "{}" });
      const data = await res.json();
      if (!res.ok) {
        return NextResponse.json(
          { error: data.error ?? "Worker brain reflect failed" },
          { status: 502 },
        );
      }
      return NextResponse.json(data);
    }

    const brands = await reflectAllBrandBriefs();
    const suggestions = await refreshPostSuggestions();
    return NextResponse.json({ ok: true, brands, suggestions });
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Brain reflect failed" },
      { status: 500 },
    );
  }
}
