import { defineConfig } from "vitest/config";

// Schedules and resets use local time; pin a zone with DST so tests are deterministic and cover it.
process.env.TZ = "America/New_York";

export default defineConfig({ test: { include: ["test/**/*.test.ts"] } });
