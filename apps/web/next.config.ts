import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  async rewrites() {
    const apiBase = (process.env.CRM_API_URL ?? "http://127.0.0.1:4000").replace(/\/+$/, "");
    return [
      {
        source: "/api/v2/:path*",
        destination: `${apiBase}/api/v2/:path*`,
      },
      {
        source: "/api/docs",
        destination: `${apiBase}/api/docs`,
      },
      {
        source: "/api/docs/:path*",
        destination: `${apiBase}/api/docs/:path*`,
      },
      {
        source: "/api/openapi.json",
        destination: `${apiBase}/api/openapi.json`,
      },
    ];
  },
  async redirects() {
    return [
      {
        source: "/documentation/:path*",
        destination: "https://q-app-docs.vercel.app",
        permanent: false,
      },
    ];
  },
  output: "standalone",
  productionBrowserSourceMaps: false,
  typescript: {
    ignoreBuildErrors: process.env.SKIP_TYPECHECK === "1",
  },
  experimental: {
    serverSourceMaps: false,
    turbopackFileSystemCacheForBuild: process.env.DISABLE_TURBOPACK_FS_CACHE !== "1",
    serverActions: {
      // Accommodate MAX_ATTACHMENT_BYTES (25 MB) plus multipart/form-data overhead.
      bodySizeLimit: "28mb",
    },
  },
  outputFileTracingRoot: process.env.LOCAL_TURBOPACK_ROOT
    ? path.resolve(process.env.LOCAL_TURBOPACK_ROOT)
    : path.join(__dirname, "../../"),
  // Local checkouts may share installed dependencies with a sibling worktree.
  ...(process.env.LOCAL_TURBOPACK_ROOT
    ? { turbopack: { root: path.resolve(process.env.LOCAL_TURBOPACK_ROOT) } }
    : {}),
  serverExternalPackages: ["postgres", "nodemailer"],
  allowedDevOrigins: [
    'localhost',
    ...(process.env.LOCAL_DEV_ORIGINS ?? '').split(',').map(host => host.trim()).filter(Boolean),
    ...[process.env.APP_URL, process.env.BETTER_AUTH_URL].flatMap((url) => {
      if (!url) return [];
      try { return [new URL(url).hostname]; } catch { return []; }
    }),
  ],
};

export default nextConfig;
