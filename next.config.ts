import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Server-only secrets must never be inlined into client bundles (K11).
  // Nothing here uses NEXT_PUBLIC_ on purpose.
};

export default nextConfig;
