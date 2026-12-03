import { execSync } from "node:child_process";
import { existsSync } from "node:fs";

if (existsSync("prisma/schema.prisma")) {
  execSync("npm run build", { stdio: "inherit" });
}
