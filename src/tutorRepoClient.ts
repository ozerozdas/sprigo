// Repo tutor IO (format 2): discover via a root index or manifest, download manifests and art with size limits
// (Content-Length, actual bytes and the 4 MB package cap), sanitize and build a bundle plus origin metadata.
import { log } from "./devlog";
import { checkPublicRepoHost, hostCheckFailureKind } from "./repoHost";
import { TUTOR_SCENE_MAX, parseTutorAny, type TutorBundle, type TutorManifest, type TutorOrigin } from "./tutors.ts";
import { CHARACTER_SVG_MAX, SCENE_SVG_MAX, TUTOR_PACKAGE_MAX, prepareTutorAssets, sanitizeSvg, svgContractProblem, svgDataUrl } from "./tutorArt.ts";
import {
  MANIFEST_FILE, REPO_INDEX_MAX, REPO_MANIFEST_MAX, TutorRepoError, assetUrlFor, blockedHost, httpErrorKind, importOriginFor,
  indexUrlFor, manifestUrlFor, parseManifestJson, parseTutorIndex, parseTutorRepoUrl, rawFileUrl, repoSourceOfOrigin,
  updateOriginPatch, type RepoSource,
} from "./tutorRepo.ts";

const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const decoder = new TextDecoder();
const textOf = (bytes: Uint8Array) => decoder.decode(bytes);

/** Tauri's HTTP client (bypasses CORS, as src/feedback.ts does); the web edition uses fetch. Redirects are never
 *  followed (browser `redirect: "manual"`, Tauri `maxRedirections: 0`), and the answer must come from the same origin. */
async function get(url: string): Promise<Response> {
  let target: URL;
  try { target = new URL(url); } catch { throw new TutorRepoError("unsupported"); }
  if (target.protocol !== "https:" || blockedHost(target.hostname)) throw new TutorRepoError("unsupported");
  if (isTauri()) {
    try {
      await checkPublicRepoHost(url);
    } catch (e) {
      throw new TutorRepoError(hostCheckFailureKind(e));
    }
  }
  let r: Response;
  try {
    r = isTauri()
      ? await (await import("@tauri-apps/plugin-http")).fetch(url, { method: "GET", maxRedirections: 0 }) as unknown as Response
      : await fetch(url, { method: "GET", redirect: "manual" });
  } catch {
    throw new TutorRepoError("network", `GET ${url} failed`);
  }
  if (String(r.type) === "opaqueredirect" || (r.status >= 300 && r.status < 400)) {
    throw new TutorRepoError("network", `GET ${url} redirected`);
  }
  if (r.url) {
    let actual: URL;
    try { actual = new URL(r.url); } catch { throw new TutorRepoError("network", `GET ${url} returned an invalid URL`); }
    if (actual.origin !== target.origin) throw new TutorRepoError("network", `GET ${url} answered from another origin`);
  }
  return r;
}

export type Budget = { used: number };

/** Read a response body with a hard byte cap (and optional shared package budget), cancelling the stream as soon as
 *  it goes over. Used for responses with or without Content-Length. */
export async function readCappedBody(r: Response, url: string, max: number, budget?: Budget): Promise<Uint8Array> {
  const room = () => (budget ? Math.min(max, TUTOR_PACKAGE_MAX - budget.used) : max);
  const tooLarge = () => new TutorRepoError("tooLarge", `${url} is larger than allowed`, { details: [url] });
  if (!r.body) {
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await r.arrayBuffer());
    } catch {
      throw new TutorRepoError("network", `reading ${url} failed`);
    }
    if (bytes.byteLength > room()) throw tooLarge();
    if (budget) budget.used += bytes.byteLength;
    return bytes;
  }
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      total += value.byteLength;
      if (total > room()) {
        await reader.cancel().catch(() => {});
        throw tooLarge();
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof TutorRepoError) throw e;
    await reader.cancel().catch(() => {});
    throw new TutorRepoError("network", `reading ${url} failed`);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
  if (budget) budget.used += total;
  return out;
}

/** One file download: status → network/not-found/rate-limit errors, Content-Length and streamed bytes against the
 *  per-file cap and the shared package budget. */
async function download(url: string, max: number, budget?: Budget): Promise<Uint8Array> {
  const r = await get(url);
  if (!r.ok) throw new TutorRepoError(httpErrorKind(r.status, url), `GET ${url}: ${r.status}`, { status: r.status });
  const header = r.headers.get("content-length");
  const declared = header !== null && /^\d+$/.test(header.trim()) ? Number(header.trim()) : null;
  const room = budget ? Math.min(max, TUTOR_PACKAGE_MAX - budget.used) : max;
  if (declared !== null && declared > room) {
    if (r.body) await r.body.cancel().catch(() => {});
    throw new TutorRepoError("tooLarge", `${url} is larger than allowed`, { details: [url] });
  }
  return readCappedBody(r, url, max, budget);
}

function base64Of(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function extensionOf(path: string): string {
  const file = path.slice(path.lastIndexOf("/") + 1);
  return file.includes(".") ? file.slice(file.lastIndexOf(".") + 1).toLowerCase() : "";
}

function manifestOf(bytes: Uint8Array, url: string): TutorManifest {
  const parsed = parseManifestJson(textOf(bytes));
  if (!parsed.ok) throw new TutorRepoError("invalidManifest", `${url}: invalid manifest`, { details: parsed.errors });
  return parsed.manifest;
}

async function fetchManifest(url: string, budget?: Budget): Promise<TutorManifest> {
  return manifestOf(await download(url, REPO_MANIFEST_MAX, budget), url);
}

export type RepoTutor = { folder: string; manifestUrl: string; manifest: TutorManifest };
export type RepoDiscovery = { source: RepoSource; tutors: RepoTutor[] };

/** Resolve a repo/URL to its listed tutors: root `sprigo-tutors.json` index → folders, else `sprigo-tutor.json`; a direct
 *  manifest URL is its own single tutor. No repository scanning. */
export async function discoverRepo(input: string): Promise<RepoDiscovery> {
  const parsed = parseTutorRepoUrl(input);
  if (!parsed.ok) throw new TutorRepoError("unsupported");
  const source = parsed.source;
  if (source.kind === "url") {
    const manifest = await fetchManifest(source.url);
    return { source, tutors: [{ folder: "", manifestUrl: source.url, manifest }] };
  }
  let indexBytes: Uint8Array | null = null;
  try {
    indexBytes = await download(indexUrlFor(source), REPO_INDEX_MAX);
  } catch (e) {
    if (!(e instanceof TutorRepoError && e.kind === "notFound")) throw e;
  }
  if (!indexBytes) {
    const manifestUrl = manifestUrlFor(source, "");
    const manifest = await fetchManifest(manifestUrl);
    return { source, tutors: [{ folder: "", manifestUrl, manifest }] };
  }
  let json: unknown;
  try {
    json = JSON.parse(textOf(indexBytes));
  } catch {
    throw new TutorRepoError("invalidIndex", "index is not valid JSON", { details: ["index: is not valid JSON"] });
  }
  const index = parseTutorIndex(json);
  if (!index.ok) throw new TutorRepoError("invalidIndex", "invalid index", { details: index.errors });
  const tutors: RepoTutor[] = [];
  let firstError: unknown = null;
  for (const folder of index.folders) {
    const manifestUrl = manifestUrlFor(source, folder);
    try {
      tutors.push({ folder, manifestUrl, manifest: await fetchManifest(manifestUrl) });
    } catch (e) {
      firstError ??= e;
    }
  }
  if (!tutors.length) throw firstError instanceof TutorRepoError ? firstError : new TutorRepoError("notFound");
  return { source, tutors };
}

/** Load previews with bounded concurrency (4 at a time), calling `onPreview` as each finishes. */
export async function loadRepoPreviews(
  tutors: readonly { manifestUrl: string; manifest: TutorManifest }[],
  onPreview: (manifestUrl: string, art: string | undefined) => void,
  concurrency = 4,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < tutors.length) {
      const item = tutors[next++];
      onPreview(item.manifestUrl, await loadRepoPreview(item.manifestUrl, item.manifest));
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, tutors.length) }, () => worker()));
}

/** Sanitized, contract-checked character SVG for a list preview; undefined when the tutor has none or it fails. */
export async function loadRepoPreview(manifestUrl: string, manifest: TutorManifest): Promise<string | undefined> {
  const path = manifest.art.character;
  if (!path) return undefined;
  const resolved = assetUrlFor(manifestUrl, path);
  if (!resolved.ok) return undefined;
  try {
    const clean = sanitizeSvg(textOf(await download(resolved.url, CHARACTER_SVG_MAX)), "character");
    return clean && !svgContractProblem(clean, "character") ? clean : undefined;
  } catch (e) {
    log.warn("tutor repo", "preview failed", e);
    return undefined;
  }
}

export type FetchedRepoTutor = { pkg: TutorBundle; assets: { character?: string; scene?: string }; origin: Partial<TutorOrigin> };

/** Download a manifest and its art (relative to the manifest URL, same origin only), enforce limits, validate, and
 *  sanitize; the returned assets are the sanitized preview values, `pkg` the validated format-2 bundle for storage. */
export async function fetchRepoTutorAt(manifestUrl: string, originBase: (manifest: TutorManifest) => Partial<TutorOrigin>): Promise<FetchedRepoTutor> {
  const budget: Budget = { used: 0 };
  const manifest = await fetchManifest(manifestUrl, budget);
  const art: { character?: string; scene?: string } = {};
  if (manifest.art.character !== undefined) {
    const path = manifest.art.character;
    if (extensionOf(path) !== "svg") throw new TutorRepoError("invalidArt", "character art must be SVG", { details: ["art.character: must be an .svg file"] });
    const resolved = assetUrlFor(manifestUrl, path);
    if (!resolved.ok) throw new TutorRepoError("invalidArt", "bad character art path", { details: [`art.character: ${resolved.error}`] });
    art.character = svgDataUrl(textOf(await download(resolved.url, CHARACTER_SVG_MAX, budget)));
  }
  if (manifest.art.scene !== undefined) {
    const path = manifest.art.scene;
    const ext = extensionOf(path);
    const resolved = assetUrlFor(manifestUrl, path);
    if (!resolved.ok) throw new TutorRepoError("invalidArt", "bad scene art path", { details: [`art.scene: ${resolved.error}`] });
    if (ext === "svg") art.scene = svgDataUrl(textOf(await download(resolved.url, SCENE_SVG_MAX, budget)));
    else if (ext === "png" || ext === "webp") art.scene = `data:image/${ext};base64,${base64Of(await download(resolved.url, TUTOR_SCENE_MAX, budget))}`;
    else throw new TutorRepoError("invalidArt", "scene art must be SVG, PNG or WebP", { details: ["art.scene: must be an .svg, .png or .webp file"] });
  }
  const parsed = parseTutorAny({ ...manifest, art });
  if (!parsed.ok || !("format" in parsed.tutor)) {
    throw new TutorRepoError("invalidArt", "invalid tutor package", { details: parsed.ok ? ["art: not a format 2 bundle"] : parsed.errors });
  }
  const prepared = prepareTutorAssets(parsed.tutor.art);
  if (!prepared.ok) throw new TutorRepoError("invalidArt", "invalid tutor art", { details: prepared.errors });
  const origin: Partial<TutorOrigin> = {
    ...originBase(manifest), id: manifest.id, version: manifest.version, customized: false,
  };
  return {
    pkg: parsed.tutor,
    assets: { ...(prepared.character !== undefined ? { character: prepared.character } : {}), ...(prepared.scene !== undefined ? { scene: prepared.scene } : {}) },
    origin,
  };
}

/** Fetch one selected discovered tutor for import; its origin records the repo ref/folder or manifest URL. */
export function importRepoTutor(source: RepoSource, tutor: RepoTutor): Promise<FetchedRepoTutor> {
  return fetchRepoTutorAt(tutor.manifestUrl, (manifest) => importOriginFor(source, manifest, tutor.folder));
}

/** Fetch the manifest a repo tutor's origin points at, to compare its version with the stored one. */
export async function checkTutorUpdate(origin: TutorOrigin | undefined): Promise<{ manifestUrl: string; manifest: TutorManifest }> {
  const source = repoSourceOfOrigin(origin);
  if (!source) throw new TutorRepoError("invalidSource");
  const manifestUrl = source.kind === "url" ? source.url : rawFileUrl(source, MANIFEST_FILE);
  return { manifestUrl, manifest: await fetchManifest(manifestUrl) };
}

/** Fetch the latest manifest + art for an update; the origin keeps its source locator and resets `customized`. */
export async function fetchTutorUpdate(origin: TutorOrigin | undefined): Promise<FetchedRepoTutor> {
  const source = repoSourceOfOrigin(origin);
  if (!source || !origin) throw new TutorRepoError("invalidSource");
  const manifestUrl = source.kind === "url" ? source.url : rawFileUrl(source, MANIFEST_FILE);
  return fetchRepoTutorAt(manifestUrl, (manifest) => updateOriginPatch(origin, manifest));
}
