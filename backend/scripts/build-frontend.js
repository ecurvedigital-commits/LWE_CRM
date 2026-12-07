// Builds the React frontend into backend/public so this API server also serves the CRM UI (same origin:
// no proxy timeouts, first-party cookies, Socket.IO on the same host). Runs automatically on Render
// (RENDER=true) or when BUILD_FRONTEND=true; skipped for local backend builds and tests.
import { execSync } from "node:child_process";
import { cpSync, existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";

if (process.env.RENDER !== "true" && process.env.BUILD_FRONTEND !== "true") process.exit(0);

const frontend = resolve("..", "frontend");
if (!existsSync(resolve(frontend, "package.json"))) {
  console.log("build-frontend: ../frontend not found, skipping");
  process.exit(0);
}

// Same origin: the UI calls /api and Socket.IO on the host that serves it.
const env = { ...process.env, VITE_API_URL: "/api", VITE_SOCKET_URL: "" };
// Fresh checkout on Render: install. Locally the frontend's packages are usually already there.
if (!existsSync(resolve(frontend, "node_modules", "vite"))) execSync("npm ci --include=dev", { cwd: frontend, stdio: "inherit", env });
execSync("npx vite build", { cwd: frontend, stdio: "inherit", env });

rmSync("public", { recursive: true, force: true });
cpSync(resolve(frontend, "dist"), "public", { recursive: true });
console.log("build-frontend: copied frontend/dist to backend/public");
