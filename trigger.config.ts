import { defineConfig } from "@trigger.dev/sdk";
import { additionalFiles, aptGet } from "@trigger.dev/build/extensions/core";

// Trigger.dev worker: runs src/trigger/*. The audit scripts are plain Python 3
// (standard library plus jsonschema for finalize.py), shipped with the worker from ./skills.
export default defineConfig({
  project: process.env.TRIGGER_PROJECT_REF ?? "proj_vssvzjqriypecjmccwqv",
  dirs: ["./src/trigger"],
  maxDuration: 3600,
  build: {
    extensions: [aptGet({ packages: ["python3", "python3-jsonschema"] }), additionalFiles({ files: ["./skills/**"] })],
  },
});
