import type { NextConfig } from 'next';

const apiUrl = process.env.API_URL ?? 'http://localhost:4000';

const nextConfig: NextConfig = {
  // The browser only talks to the Next.js origin; /api/* is proxied to the Fastify API,
  // so the session cookie is first-party and no CORS is needed.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiUrl}/api/:path*` }];
  },
  poweredByHeader: false,
  // The repo must not contain generated .md files, so turn off Next's AGENTS.md writer.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default nextConfig;
