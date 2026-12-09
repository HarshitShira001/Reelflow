import type { NextConfig } from "next";
import path from "path";

const nextConfig: NextConfig = {
  outputFileTracingRoot: path.join(__dirname, "../"),

  // Gzip/Brotli all responses
  compress: true,

  experimental: {
    agentUpgrade: "security",
  },
};

export default nextConfig;
