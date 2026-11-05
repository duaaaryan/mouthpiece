import path from "node:path";
import { defineConfig } from "@playwright/test";

const FAKE_MIC = path.resolve(__dirname, "e2e/fake-mic.wav");

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  reporter: "line",
  use: {
    baseURL: "http://localhost:3000",
    viewport: { width: 1280, height: 900 },
    permissions: ["microphone"],
    launchOptions: {
      args: [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        `--use-file-for-fake-audio-capture=${FAKE_MIC}`,
        "--autoplay-policy=no-user-gesture-required",
      ],
    },
  },
  // Reuses servers from `make dev`, otherwise starts both.
  webServer: [
    {
      command: "../audio/.venv/bin/uvicorn mouthpiece_audio.service:app --port 8000 --app-dir ../audio",
      url: "http://127.0.0.1:8000/health",
      reuseExistingServer: true,
      timeout: 60_000,
    },
    { command: "pnpm start", url: "http://localhost:3000", reuseExistingServer: true, timeout: 60_000 },
  ],
});
