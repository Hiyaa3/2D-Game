import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { SHARED_DIR, SIM_CLI_DLL } from "../src/services/simCli.js";

/** Builds sim-cli once if it isn't built yet; the raid tests run it. */
export default function setup() {
  if (existsSync(SIM_CLI_DLL)) return;
  const project = path.join(SHARED_DIR, "dotnet/SimCli");
  if (!existsSync(project)) {
    console.warn(`sim-cli project not found at ${project}; raid replay tests will fail`);
    return;
  }
  execFileSync("dotnet", ["build", project, "-c", "Release"], { stdio: "inherit" });
}
