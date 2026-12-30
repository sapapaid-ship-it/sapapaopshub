import type { NextConfig } from "next";

const SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-DNS-Prefetch-Control", value: "on" },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  {
    key: "Permissions-Policy",
    // Izinkan camera & geolocation hanya untuk origin sendiri (Absensi Selfie & Video Packing)
    value: "camera=(self), microphone=(), geolocation=(self), payment=()",
  },
  {
    key: "Content-Security-Policy",
    // Cegah clickjacking, pembajakan <base>, plugin berbahaya, dan exfiltrasi form ke domain asing
    value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self';",
  },
];

const nextConfig: NextConfig = {
  compress: true,
  poweredByHeader: false,
  serverExternalPackages: ["sharp"],
  experimental: {
    optimizePackageImports: ["lucide-react"],
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: SECURITY_HEADERS,
      },
    ];
  },
};

export default nextConfig;
