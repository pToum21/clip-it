import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: [
    "@clipsey/shared",
    "@clipsey/db",
    "@clipsey/media",
    "@clipsey/agent",
    "@clipsey/platforms",
  ],
  serverExternalPackages: ["postgres"],
};

export default nextConfig;
