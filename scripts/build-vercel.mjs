import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceRoot = path.join(repoRoot, "mechus", "static");
const outputRoot = path.resolve(
  process.env.MECHUS_VERCEL_OUTPUT_DIR || path.join(repoRoot, "public"),
);

const configuredOrigin = String(process.env.MECHUS_API_ORIGIN || "").trim();
let apiOrigin = "";
if (configuredOrigin) {
  const parsed = new URL(configuredOrigin);
  if (!/^https?:$/.test(parsed.protocol)) {
    throw new Error("MECHUS_API_ORIGIN must use http:// or https://");
  }
  parsed.pathname = parsed.pathname.replace(/\/$/, "");
  // An https page cannot call a plain-http backend from the browser (mixed content), so
  // for an http:// backend the dashboard uses the same-origin bridge (api/proxy.js), which
  // talks to the backend server-to-server.
  apiOrigin = parsed.protocol === "https:" ? parsed.toString().replace(/\/$/, "") : "";
}

await rm(outputRoot, { recursive: true, force: true });
await mkdir(path.join(outputRoot, "static"), { recursive: true });

for (const directory of ["app", "css", "js", "vendor", "img"]) {
  await cp(
    path.join(sourceRoot, directory),
    path.join(outputRoot, "static", directory),
    { recursive: true },
  );
}

await Promise.all([
  cp(path.join(sourceRoot, "properties.html"), path.join(outputRoot, "dashboard.html")),
  cp(path.join(sourceRoot, "properties.html"), path.join(outputRoot, "properties.html")),
  cp(path.join(sourceRoot, "landing.html"), path.join(outputRoot, "landing.html")),
  cp(path.join(sourceRoot, "report.html"), path.join(outputRoot, "report.html")),
  cp(path.join(sourceRoot, "favicon.ico"), path.join(outputRoot, "favicon.ico")),
]);

// /static/css is cached for a year as immutable, so every page links its stylesheet with a content hash.
for (const page of ["dashboard.html", "properties.html", "landing.html", "report.html"]) {
  const file = path.join(outputRoot, page);
  let html = await readFile(file, "utf8");
  for (const [, href, name] of html.matchAll(/href="((?:\.\.)?\/static\/css\/([\w.-]+\.css))"/g)) {
    const css = await readFile(path.join(sourceRoot, "css", name));
    const version = createHash("sha256").update(css).digest("hex").slice(0, 10);
    html = html.replaceAll(`href="${href}"`, `href="/static/css/${name}?v=${version}"`);
  }
  await writeFile(file, html, "utf8");
}

const runtimeConfig =
  `window.MECHUS_RUNTIME = Object.freeze(${JSON.stringify({ apiOrigin })});\n` +
  `window.TALLY_RUNTIME = window.MECHUS_RUNTIME;\n`;
await writeFile(
  path.join(outputRoot, "static", "js", "runtime-config.js"),
  runtimeConfig,
  "utf8",
);

await writeFile(
  path.join(outputRoot, "meetings.html"),
  `<!doctype html><meta charset="utf-8"><script>location.replace("/dashboard" + location.search + "#/meetings")</script>`,
  "utf8",
);

await writeFile(
  path.join(outputRoot, "health.json"),
  `${JSON.stringify({ status: "ok", service: "mechus-vercel-ui" })}\n`,
  "utf8",
);

console.log(
  `Built Mechus Vercel assets in ${outputRoot} (${apiOrigin ? `backend: ${apiOrigin}` : "same-origin API bridge"}).`,
);
