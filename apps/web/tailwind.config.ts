import type { Config } from "tailwindcss";

export default {
  content: [
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        ink: "#0a0a0a",
        paper: "#f2f0ea",
        ash: "#bdbdb3",
        mist: "#e8e6de",
        signal: "#111111",
        // Stamp/blood secondary — flat zine red, not neon
        mark: "#c1121f",
        "mark-deep": "#8a0d16",
      },
      fontFamily: {
        display: ["var(--font-display)", "monospace"],
        mono: ["var(--font-mono)", "ui-monospace", "monospace"],
      },
      boxShadow: {
        stamp: "4px 4px 0 0 #0a0a0a",
        mark: "4px 4px 0 0 #c1121f",
      },
    },
  },
  plugins: [],
} satisfies Config;
