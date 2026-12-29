// The updater's latest.json, built once from a release's uploaded assets after every build job has finished.
// Each tauri-action job used to merge latest.json as it finished, and two finishing together dropped platforms:
// v1.23.0-1 shipped with 2 of 16, so Apple silicon, Linux and Windows x64 beta apps saw no update.
// Pure, tested by src/updaterManifest.test.ts; the runner is scripts/updaterJson.ts (release.yml).

export type ReleaseAsset = { name: string; url: string };
export type Manifest = { version: string; notes: string; pub_date: string; platforms: Record<string, { signature: string; url: string }> };

/** Asset name suffix → updater keys. The first key is the platform's default entry (what older apps read). */
const BUNDLES: [suffix: string, keys: string[], stableOnly?: boolean][] = [
  ["_aarch64.app.tar.gz", ["darwin-aarch64", "darwin-aarch64-app"]],
  ["_x64.app.tar.gz", ["darwin-x86_64", "darwin-x86_64-app"]],
  ["_amd64.AppImage", ["linux-x86_64", "linux-x86_64-appimage"]],
  ["_amd64.deb", ["linux-x86_64-deb"]],
  [".x86_64.rpm", ["linux-x86_64-rpm"], true], // RPM refuses pre-release versions: betas have none
  ["_aarch64.AppImage", ["linux-aarch64", "linux-aarch64-appimage"]],
  ["_arm64.deb", ["linux-aarch64-deb"]],
  [".aarch64.rpm", ["linux-aarch64-rpm"], true],
  ["_x64_en-US.msi", ["windows-x86_64", "windows-x86_64-msi"]],
  ["_x64-setup.exe", ["windows-x86_64-nsis"]],
  ["_arm64_en-US.msi", ["windows-aarch64", "windows-aarch64-msi"]],
  ["_arm64-setup.exe", ["windows-aarch64-nsis"]],
];

/** Every key a release of this kind must carry. */
export const expectedKeys = (prerelease: boolean) => BUNDLES.filter(([, , stable]) => !prerelease || !stable).flatMap(([, keys]) => keys);

/** Builds latest.json from the release's assets and their `.sig` contents (by asset name). Throws when a bundle
 *  or its signature is missing, so a release never publishes a manifest that leaves a platform without updates. */
export function buildManifest(o: { version: string; prerelease: boolean; assets: ReleaseAsset[]; sigs: Record<string, string>; pubDate: string; notes?: string }): Manifest {
  const platforms: Manifest["platforms"] = {};
  const missing: string[] = [];
  for (const [suffix, keys, stableOnly] of BUNDLES) {
    if (stableOnly && o.prerelease) continue;
    const found = o.assets.filter((a) => a.name.endsWith(suffix) && a.name.includes(o.version));
    if (found.length !== 1) { missing.push(`${suffix} (${found.length} assets)`); continue; }
    const signature = o.sigs[`${found[0].name}.sig`]?.trim();
    if (!signature) { missing.push(`${found[0].name}.sig`); continue; }
    for (const k of keys) platforms[k] = { signature, url: found[0].url };
  }
  if (missing.length) throw new Error(`latest.json for ${o.version} is incomplete: ${missing.join(", ")}`);
  return { version: o.version, notes: o.notes ?? "", pub_date: o.pubDate, platforms };
}
