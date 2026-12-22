import { defineConfig } from "@trigger.dev/sdk";
import { additionalFiles, aptGet } from "@trigger.dev/build/extensions/core";

// Trigger.dev worker: runs src/trigger/*. The audit scripts are plain Python 3
// (standard library only), shipped with the worker from ./skills.
export default defineConfig({
  project: process.env.TRIGGER_PROJECT_REF ?? "proj_placeholder",
  dirs: ["./src/trigger"],
  maxDuration: 3600,
  build: {
    extensions: [aptGet({ packages: ["python3"] }), additionalFiles({ files: ["./skills/**"] })],
  },
});
