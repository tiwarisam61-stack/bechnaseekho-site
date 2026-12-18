import { fileURLToPath } from "node:url";
import { defineConfig } from "nitro";

export default defineConfig({
  // npm installs the runtime dependency graph within the application checkout.
  // Keep tracing enabled and bound its ancestor lookups to that checkout.
  traceOpts: { nft: { base: fileURLToPath(new URL(".", import.meta.url)) } },
});
