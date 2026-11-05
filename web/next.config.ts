import type { NextConfig } from "next";

const AUDIO_URL = process.env.AUDIO_SERVICE_URL ?? "http://127.0.0.1:8000";

const config: NextConfig = {
  // Same origin for the browser, so the audio service needs no CORS setup.
  async rewrites() {
    return [{ source: "/audio/:path*", destination: `${AUDIO_URL}/:path*` }];
  },
};

export default config;
