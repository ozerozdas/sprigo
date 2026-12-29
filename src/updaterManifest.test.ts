import { test } from "node:test";
import assert from "node:assert/strict";
import { buildManifest, expectedKeys } from "./updaterManifest.ts";

// Asset names as tauri-action uploads them (v1.22.0 and v1.23.0-1).
const names = (v: string, rpm: boolean) => [
  `Sprigo_${v}_aarch64.app.tar.gz`, `Sprigo_${v}_x64.app.tar.gz`, `Sprigo_${v}_aarch64.dmg`, `Sprigo_${v}_x64.dmg`,
  `Sprigo_${v}_amd64.AppImage`, `Sprigo_${v}_amd64.deb`, `Sprigo_${v}_aarch64.AppImage`, `Sprigo_${v}_arm64.deb`,
  ...(rpm ? [`Sprigo-${v}-1.x86_64.rpm`, `Sprigo-${v}-1.aarch64.rpm`] : []),
  `Sprigo_${v}_x64_en-US.msi`, `Sprigo_${v}_x64-setup.exe`, `Sprigo_${v}_arm64_en-US.msi`, `Sprigo_${v}_arm64-setup.exe`,
];
const assetsFor = (v: string, rpm: boolean) => {
  const files = names(v, rpm);
  const updatable = files.filter((n) => !n.endsWith(".dmg"));
  return {
    assets: [...files, ...updatable.map((n) => `${n}.sig`)].map((name, i) => ({ name, url: `https://api.github.com/repos/o/r/releases/assets/${i}` })),
    sigs: Object.fromEntries(updatable.map((n) => [`${n}.sig`, `sig-of-${n}\n`])),
  };
};

test("a beta gets all 16 entries, each pointing at its own bundle and signature", () => {
  const { assets, sigs } = assetsFor("1.23.0-1", false);
  const m = buildManifest({ version: "1.23.0-1", prerelease: true, assets, sigs, pubDate: "2026-12-29T09:04:17Z" });
  assert.deepEqual(Object.keys(m.platforms).sort(), expectedKeys(true).sort());
  assert.equal(Object.keys(m.platforms).length, 16);
  const url = (n: string) => assets.find((a) => a.name === n)!.url;
  assert.deepEqual(m.platforms["darwin-aarch64"], { signature: "sig-of-Sprigo_1.23.0-1_aarch64.app.tar.gz", url: url("Sprigo_1.23.0-1_aarch64.app.tar.gz") });
  assert.equal(m.platforms["linux-x86_64"].url, url("Sprigo_1.23.0-1_amd64.AppImage"));
  assert.equal(m.platforms["linux-aarch64-deb"].url, url("Sprigo_1.23.0-1_arm64.deb"));
  assert.equal(m.platforms["windows-x86_64"].url, url("Sprigo_1.23.0-1_x64_en-US.msi"));
  assert.equal(m.platforms["windows-aarch64-nsis"].url, url("Sprigo_1.23.0-1_arm64-setup.exe"));
  assert.deepEqual([m.version, m.notes, m.pub_date], ["1.23.0-1", "", "2026-12-29T09:04:17Z"]);
});

test("a stable release also carries the two RPM entries (18)", () => {
  const { assets, sigs } = assetsFor("1.22.0", true);
  const m = buildManifest({ version: "1.22.0", prerelease: false, assets, sigs, pubDate: "x" });
  assert.equal(Object.keys(m.platforms).length, 18);
  assert.equal(m.platforms["linux-x86_64-rpm"].url, assets.find((a) => a.name === "Sprigo-1.22.0-1.x86_64.rpm")!.url);
});

test("a missing bundle or signature fails instead of writing a partial manifest", () => {
  const { assets, sigs } = assetsFor("1.23.0-1", false);
  const noMac = assets.filter((a) => !a.name.startsWith("Sprigo_1.23.0-1_aarch64.app.tar.gz"));
  assert.throws(() => buildManifest({ version: "1.23.0-1", prerelease: true, assets: noMac, sigs, pubDate: "x" }), /_aarch64\.app\.tar\.gz \(0 assets\)/);
  const { ["Sprigo_1.23.0-1_x64-setup.exe.sig"]: _, ...noSig } = sigs;
  assert.throws(() => buildManifest({ version: "1.23.0-1", prerelease: true, assets, sigs: noSig, pubDate: "x" }), /Sprigo_1\.23\.0-1_x64-setup\.exe\.sig/);
  const { assets: rpmless } = assetsFor("1.22.0", false);
  assert.throws(() => buildManifest({ version: "1.22.0", prerelease: false, assets: rpmless, sigs, pubDate: "x" }), /x86_64\.rpm/);
});

test("assets of another version are not picked up", () => {
  const { assets, sigs } = assetsFor("1.23.0-1", false);
  assert.throws(() => buildManifest({ version: "1.23.0-2", prerelease: true, assets, sigs, pubDate: "x" }), /incomplete/);
});
