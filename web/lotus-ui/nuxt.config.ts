import { fileURLToPath } from "node:url";

const currentDir = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default {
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
};
