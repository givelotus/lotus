import { resolve } from "node:path";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vue()],
  build: {
    lib: {
      entry: {
        index: resolve(__dirname, "src/index.ts"),
        lotus: resolve(__dirname, "src/lotus.ts"),
        "helpers/index": resolve(__dirname, "src/helpers/index.ts"),
        "helpers/icon-registry": resolve(__dirname, "src/helpers/icon-registry.ts"),
        "helpers/popup-close": resolve(__dirname, "src/helpers/popup-close.ts"),
        "helpers/useToast": resolve(__dirname, "src/helpers/useToast.ts"),
        "helpers/ui-context": resolve(__dirname, "src/helpers/ui-context.ts"),
        "helpers/ui-form-context": resolve(__dirname, "src/helpers/ui-form-context.ts"),
        "helpers/UiLayoutShell": resolve(__dirname, "src/helpers/UiLayoutShell.ts"),
        "helpers/themes": resolve(__dirname, "src/helpers/themes.ts"),
      },
      formats: ["es"],
    },
    rollupOptions: {
      external: ["vue", "reka-ui"],
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
        assetFileNames: (assetInfo) => {
          if (assetInfo.names?.some((n) => n.endsWith(".css"))) {
            return "style.css";
          }
          return "[name][extname]";
        },
      },
    },
    cssCodeSplit: false,
  },
});
