// Writes latest.json for a release from its uploaded assets (release.yml's `updater` job, after every build).
// Usage: node scripts/updaterJson.ts <assets.json> <sig dir> <version> <prerelease: true|false> > latest.json
// assets.json: [{ name, url }] from the GitHub API; <sig dir> holds the release's downloaded *.sig files.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { buildManifest, type ReleaseAsset } from "../src/updaterManifest.ts";

const [assetsFile, sigDir, version, prerelease] = process.argv.slice(2);
if (!assetsFile || !sigDir || !version || !["true", "false"].includes(prerelease)) {
  console.error("usage: node scripts/updaterJson.ts <assets.json> <sig dir> <version> <true|false>");
  process.exit(2);
}
const assets = JSON.parse(readFileSync(assetsFile, "utf8")) as ReleaseAsset[];
const sigs = Object.fromEntries(readdirSync(sigDir).filter((f) => f.endsWith(".sig")).map((f) => [f, readFileSync(join(sigDir, f), "utf8")]));
const manifest = buildManifest({ version, prerelease: prerelease === "true", assets, sigs, pubDate: new Date().toISOString() });
console.error(`latest.json ${version}: ${Object.keys(manifest.platforms).length} platforms`);
process.stdout.write(JSON.stringify(manifest, null, 2) + "\n");
