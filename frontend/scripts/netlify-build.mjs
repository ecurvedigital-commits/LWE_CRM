// Netlify build for the CRM frontend with the API hosted on Render.
//
// Recommended: set API_ORIGIN in Netlify (e.g. https://lwe-crm-api.onrender.com). The site then
// proxies /api/* to Render, so the login cookie is first-party on the Netlify domain (no
// third-party cookie blocking in Safari/Chrome) and no CORS preflight is needed for API calls.
// Socket.IO cannot go through Netlify's proxy (no WebSockets), so it connects to Render directly
// using the access token (CORS_ORIGINS on Render must include the Netlify origin).
//
// Alternative: leave API_ORIGIN empty and set VITE_API_URL to the full Render URL ending in /api.
// That calls Render cross-site and needs COOKIE_SAMESITE=none on Render.
import { execSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const apiOrigin = (process.env.API_ORIGIN ?? "").trim().replace(/\/+$/, "");
const env = { ...process.env };

if (apiOrigin) {
  let url;
  try { url = new URL(apiOrigin); } catch { url = null; }
  if (!url || url.protocol !== "https:" || url.pathname !== "/") {
    console.error(`API_ORIGIN must be the Render service origin only, like https://your-api.onrender.com (got "${apiOrigin}").`);
    process.exit(1);
  }
  env.VITE_API_URL = "/api";
  env.VITE_SOCKET_URL = env.VITE_SOCKET_URL || url.origin;
  console.log(`Netlify build: proxying /api/* to ${url.origin}; Socket.IO connects to ${env.VITE_SOCKET_URL}`);
} else if (env.VITE_API_URL?.startsWith("https://")) {
  console.log(`Netlify build: calling the API cross-site at ${env.VITE_API_URL} (Render needs COOKIE_SAMESITE=none).`);
} else {
  console.error("Set API_ORIGIN (recommended, e.g. https://your-api.onrender.com) or VITE_API_URL in Netlify › Site configuration › Environment variables.");
  process.exit(1);
}

execSync("npx vite build", { stdio: "inherit", env });

if (apiOrigin) {
  // _redirects is applied before netlify.toml, so these win over the SPA fallback.
  writeFileSync("dist/_redirects", `/api/*  ${new URL(apiOrigin).origin}/api/:splat  200!\n`);
}
