import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Server-only secrets must never be inlined into client bundles (K11). Nothing here uses NEXT_PUBLIC_.
  // Demo mode rebuilds the demo schema from the SQL migrations at runtime.
  outputFileTracingIncludes: { "/api/demo/run": ["./db/migrations/*.sql"] },
};

export default nextConfig;
