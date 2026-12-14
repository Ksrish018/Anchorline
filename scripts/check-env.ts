import { loadLocalEnv } from "./load-local-env";
import { parseEnv, EnvError } from "../src/lib/env";

loadLocalEnv();
try {
  parseEnv();
  console.log("Environment complete: every PRD §0 variable is present and well-formed.");
} catch (e) {
  if (e instanceof EnvError) {
    console.error(e.message);
    console.error("\nRefusing to continue (C1). Fill these in .env.local; values are never printed.");
    process.exit(1);
  }
  throw e;
}
