import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { viteStaticCopy } from "vite-plugin-static-copy";
export default defineConfig({
  plugins: [
    react(),
    viteStaticCopy({
      targets: [
        { src: ["node_modules/pdfjs-dist/LICENSE", "node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs"], dest: "pdfjs", rename: { stripBase: true } },
        ...["cmaps", "iccs", "standard_fonts", "wasm", "legacy/web/images"].map((dir) => ({
          src: `node_modules/pdfjs-dist/${dir}/*`,
          dest: `pdfjs/${dir.split("/").at(-1)}`,
          rename: { stripBase: true as const },
        })),
      ],
    }),
  ],
  server: { port: 1420, strictPort: true },
  clearScreen: false,
  test: { environment: "jsdom", include: ["src/**/*.test.{ts,tsx}"] },
});
