import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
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
  experimental: {
    serverSourceMaps: false,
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
