import { execSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function run(command, cwd, env = process.env) {
  execSync(command, { cwd, env, stdio: "inherit" });
}

const frontend = resolve(root, "frontend");
const backend = resolve(root, "backend");

run("npm ci --include=dev", frontend);
run("npm run build", frontend, { ...process.env, LWE_HOSTINGER_BUILD: "1" });
run("npm ci --include=dev", backend);
