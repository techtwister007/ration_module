import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      registerType: "autoUpdate",
      injectRegister: false,
      includeAssets: ["favicon.svg", "apple-touch-icon.png"],
      injectManifest: {
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
        globIgnores: ["**/inter-{cyrillic,greek,vietnamese}*"],
      },
      manifest: {
        name: "ClipKaro — AI clips from long videos",
        short_name: "ClipKaro",
        description: "Turn long videos into viral shorts with AI captions in seconds.",
        theme_color: "#0b0b12",
        background_color: "#0b0b12",
        display: "standalone",
        start_url: "/",
        scope: "/",
        icons: [
          { src: "pwa-192.png", sizes: "192x192", type: "image/png" },
          { src: "pwa-512.png", sizes: "512x512", type: "image/png" },
          { src: "pwa-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
        share_target: { action: "/share", method: "GET", params: { title: "title", text: "text", url: "url" } },
        shortcuts: [
          { name: "New clips", url: "/?new=1" },
          { name: "Calendar", url: "/calendar" },
        ],
      },
    }),
  ],
  server: { proxy: { "/api": "http://localhost:8000" } },
  build: { target: "es2020", chunkSizeWarningLimit: 700 },
});
