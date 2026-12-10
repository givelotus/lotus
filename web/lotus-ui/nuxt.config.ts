import { fileURLToPath } from "node:url";

const currentDir = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default {
  css: [currentDir("./tokens.css"), currentDir("./primitives.css")],
  components: [
    {
      path: currentDir("./app/components/ui"),
      pathPrefix: false,
    },
    {
      path: currentDir("./app/components"),
      pathPrefix: false,
      extensions: ["vue"],
    },
  ],
  build: {
    transpile: ["reka-ui"],
  },
};
