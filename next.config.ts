import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingIncludes: {
    "/api/talk": ["./src/data/**/*"],
  },
};

export default nextConfig;