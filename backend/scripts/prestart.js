import { execSync } from "node:child_process";

execSync("prisma migrate deploy", { stdio: "inherit" });

if (process.env.SEED_ADMIN_RESET_PASSWORD === "true") {
  execSync("npm run db:seed", { stdio: "inherit" });
}
