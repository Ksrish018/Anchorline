import { config } from "dotenv";
import { existsSync } from "node:fs";

/** Load .env.local for local scripts. Never prints values. */
export function loadLocalEnv(): void {
  if (!existsSync(".env.local")) {
    console.error("No .env.local found. Copy .env.example to .env.local and fill it in.");
    process.exit(2);
  }
  config({ path: ".env.local", quiet: true });
}
