import { fileURLToPath } from "node:url";
import { defineNuxtConfig } from "nuxt/config";

const currentDir = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineNuxtConfig({
  css: [currentDir("./tokens.css")],
  components: [
    {
      path: currentDir("./app/components"),
      pathPrefix: false,
    },
  ],
  build: {
    transpile: ["reka-ui"],
  },
});
