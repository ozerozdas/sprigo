// Repo tutor import and update (format 2 from public GitHub repos or a direct https manifest URL): pure URL, index,
// path and origin rules. Network, size checks and sanitization live in src/tutorRepoClient.ts; node-safe.
import { z } from "zod";
import { artPathProblem, TUTOR_FORMAT, parseTutorManifest, type TutorManifest, type TutorOrigin } from "./tutors.ts";

export const INDEX_FILE = "sprigo-tutors.json";
export const MANIFEST_FILE = "sprigo-tutor.json";
export const RAW_GITHUB = "https://raw.githubusercontent.com";
export const REPO_INDEX_MAX = 512 * 1024;
export const REPO_TUTORS_MAX = 20;
export const REPO_MANIFEST_MAX = 128 * 1024;

export type GithubSource = { kind: "github"; owner: string; repo: string; ref: string; path: string };
export type UrlSource = { kind: "url"; url: string };
export type RepoSource = GithubSource | UrlSource;
export type RepoUrlResult = { ok: true; source: RepoSource } | { ok: false; error: "unsupported" };

const OWNER_REPO = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const REF = /^[A-Za-z0-9._-]+$/;

function decodeSegment(s: string): string | null {
  try { return decodeURIComponent(s); } catch { return null; }
}

function parseIPv4(host: string): [number, number, number, number] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? parts as [number, number, number, number] : null;
}

function parseIPv6(raw: string): number[] | null {
  if (!raw.includes(":")) return null;
  const halves = raw.split("::");
  if (halves.length > 2) return null;
  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const segs = part.split(":");
    const out: number[] = [];
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      if (!seg) return null;
      if (seg.includes(".")) {
        if (i !== segs.length - 1) return null;
        const v4 = parseIPv4(seg);
        if (!v4) return null;
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(seg)) return null;
        out.push(parseInt(seg, 16));
      }
    }
    return out;
  };
  const head = parsePart(halves[0]);
  const tail = halves.length === 2 ? parsePart(halves[1]) : [];
  if (!head || !tail) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...Array(missing).fill(0), ...tail];
}

function blockedIPv4(o: [number, number, number, number]): boolean {
  const [a, b, c] = o;
  return a === 0 || a === 10 || a === 127
    || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 192 && b === 0 && c === 0) || (a === 192 && b === 88 && c === 99) || (a === 192 && b === 0 && c === 2)
    || (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && c === 100)
    || (a === 203 && b === 0 && c === 113)
    || a >= 240;
}

function blockedEmbeddedIPv4(h: number[], hi: number): boolean {
  const v4: [number, number, number, number] = [h[hi] >> 8, h[hi] & 0xff, h[hi + 1] >> 8, h[hi + 1] & 0xff];
  return blockedIPv4(v4);
}

function blockedIPv6(h: number[]): boolean {
  if ((h[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (h.slice(0, 6).every((x) => x === 0)) return true; // ::/96 IPv4-compatible (includes :: and ::1)
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) return true; // ::ffff:0:0/96 IPv4-mapped
  if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((h[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 deprecated site-local
  if (h[0] === 0x2002 && blockedEmbeddedIPv4(h, 1)) return true; // 2002::/16 6to4
  const nat64 = h[0] === 0x0064 && h[1] === 0xff9b;
  if (nat64 && h.slice(2, 6).every((x) => x === 0) && blockedEmbeddedIPv4(h, 6)) return true; // 64:ff9b::/96
  if (nat64 && h[2] === 1) return true; // 64:ff9b:1::/48 local-use NAT64
  return false;
}

/** Hosts a direct https manifest URL may not use: loopback, localhost, private, link-local, unspecified and
 *  IPv4-mapped forms (defense against the desktop HTTP client reaching the local machine or LAN). */
export function blockedHost(rawHost: string): boolean {
  let host = rawHost.trim().toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  host = host.replace(/\.+$/, "");
  if (!host || host.includes("%")) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  const v4 = parseIPv4(host);
  if (v4) return blockedIPv4(v4);
  const v6 = parseIPv6(host);
  if (v6) return blockedIPv6(v6);
  return false;
}

/** `https://github.com/o/r`, `https://github.com/o/r/tree/<ref>/<path>` (or a direct https `.json` manifest URL) → source. */
export function parseTutorRepoUrl(raw: string): RepoUrlResult {
  const unsupported: RepoUrlResult = { ok: false, error: "unsupported" };
  const trimmed = raw.trim();
  if (!trimmed) return unsupported;
  // A bare GitHub link pasted without a scheme is still a GitHub link; `http://` is not rewritten and stays rejected.
  const input = /^(?:www\.)?github\.com\//i.test(trimmed) ? `https://${trimmed}` : trimmed;
  // `new URL` resolves dot segments before we see them, so reject them (and encoded separators) on the raw path first.
  const rawPath = input.replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/]*/, "").split(/[?#]/)[0];
  if (rawPath.includes("\\") || /%2e|%2f|%5c/i.test(rawPath)) return unsupported;
  if (rawPath.split(/[\\/]/).some((s) => {
    const d = decodeSegment(s);
    return d === null || d === "." || d === ".." || d.includes("\\") || d.includes("/");
  })) return unsupported;
  let url: URL;
  try { url = new URL(input); } catch { return unsupported; }
  if (url.protocol !== "https:" || url.username || url.password) return unsupported;
  const host = url.hostname.toLowerCase();
  if (host === "github.com" || host === "www.github.com") {
    const decoded = url.pathname.split("/").filter(Boolean).map(decodeSegment);
    if (decoded.some((s) => s === null)) return unsupported;
    const parts = decoded as string[];
    if (parts.length < 2) return unsupported;
    const [owner, rawRepo, ...rest] = parts;
    const repo = rawRepo.replace(/\.git$/i, "");
    if (!OWNER_REPO.test(owner) || !OWNER_REPO.test(repo) || owner === "." || owner === ".." || repo === "." || repo === "..") return unsupported;
    if (!rest.length) return { ok: true, source: { kind: "github", owner, repo, ref: "HEAD", path: "" } };
    if (rest[0] !== "tree" || rest.length < 2) return unsupported;
    const ref = rest[1];
    if (!REF.test(ref) || ref === "." || ref === "..") return unsupported;
    const path = rest.slice(2).join("/");
    if (path && artPathProblem(path)) return unsupported;
    return { ok: true, source: { kind: "github", owner, repo, ref, path } };
  }
  if (!/\.json$/i.test(url.pathname) || blockedHost(host)) return unsupported;
  return { ok: true, source: { kind: "url", url: url.href } };
}

const joinPath = (...parts: string[]) => parts.flatMap((p) => (p ? p.split("/") : [])).join("/");

/** `https://raw.githubusercontent.com/<owner>/<repo>/<ref>/<path>`; `filePath` is relative to the source folder. */
export function rawFileUrl(source: GithubSource, filePath: string): string {
  const full = joinPath(source.path, filePath);
  const encoded = full.split("/").map(encodeURIComponent).join("/");
  return `${RAW_GITHUB}/${source.owner}/${source.repo}/${encodeURIComponent(source.ref)}/${encoded}`;
}

/** URL of `sprigo-tutor.json` in `folder` (relative to the source folder). */
export function manifestUrlFor(source: RepoSource, folder = ""): string {
  if (source.kind === "url") return source.url;
  return rawFileUrl(source, joinPath(folder, MANIFEST_FILE));
}

/** URL of `sprigo-tutors.json` in `folder` (relative to the source folder). */
export function indexUrlFor(source: GithubSource, folder = ""): string {
  return rawFileUrl(source, joinPath(folder, INDEX_FILE));
}

/** A repo manifest's `art.*` relative path resolved against the manifest URL: https and same origin only. */
export function assetUrlFor(manifestUrl: string, assetPath: string): { ok: true; url: string } | { ok: false; error: string } {
  const problem = artPathProblem(assetPath);
  if (problem) return { ok: false, error: problem };
  let base: URL, resolved: URL;
  try {
    base = new URL(manifestUrl);
    resolved = new URL(assetPath, base);
  } catch {
    return { ok: false, error: "is not a valid URL" };
  }
  if (base.protocol !== "https:" || resolved.protocol !== "https:") return { ok: false, error: "must use https" };
  if (resolved.origin !== base.origin) return { ok: false, error: "must stay on the same origin as the manifest" };
  return { ok: true, url: resolved.href };
}

const folderPath = z.string().superRefine((path, ctx) => {
  const problem = artPathProblem(path);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});

/** `sprigo-tutors.json`: `{ format: 2, tutors: ["tutors/nils", …] }`, folders that each hold a `sprigo-tutor.json`. */
export const tutorIndexSchema = z.object({
  format: z.literal(TUTOR_FORMAT),
  tutors: z.array(folderPath).min(1).max(REPO_TUTORS_MAX),
}).superRefine((v, ctx) => {
  const seen = new Set<string>();
  for (const [i, folder] of v.tutors.entries()) {
    if (seen.has(folder)) ctx.addIssue({ code: "custom", path: ["tutors", i], message: "is listed twice" });
    seen.add(folder);
  }
});

export type TutorIndexParse = { ok: true; folders: string[] } | { ok: false; errors: string[] };

/** JSON Schema for `sprigo-tutors.json` (the template repo's schema/ and the repo validator use it). */
export const TUTOR_INDEX_JSON_SCHEMA = z.toJSONSchema(tutorIndexSchema);

export function parseTutorIndex(input: unknown): TutorIndexParse {
  const r = tutorIndexSchema.safeParse(input);
  if (r.success) return { ok: true, folders: r.data.tutors };
  return { ok: false, errors: r.error.issues.map((i) => `${i.path.map(String).join(".") || "index"}: ${i.message}`) };
}

export type ManifestParse = { ok: true; manifest: TutorManifest } | { ok: false; errors: string[] };

export function parseManifestJson(text: string): ManifestParse {
  let input: unknown;
  try { input = JSON.parse(text); } catch { return { ok: false, errors: ["manifest: is not valid JSON"] }; }
  const r = parseTutorManifest(input);
  return r.ok ? { ok: true, manifest: r.tutor } : { ok: false, errors: r.errors };
}

/** Where an origin says to refetch from, or null when the origin is not a valid repo source. */
export function repoSourceOfOrigin(origin: TutorOrigin | undefined): RepoSource | null {
  if (!origin?.kind) return null;
  if (origin.kind === "github") {
    const { owner, repo } = origin;
    const ref = origin.ref ?? "HEAD";
    const path = origin.path ?? "";
    if (!owner || !repo || !OWNER_REPO.test(owner) || !OWNER_REPO.test(repo) || !REF.test(ref) || (path && artPathProblem(path))) return null;
    return { kind: "github", owner, repo, ref, path };
  }
  if (!origin.url) return null;
  const parsed = parseTutorRepoUrl(origin.url);
  return parsed.ok && parsed.source.kind === "url" ? parsed.source : null;
}

/** The manifest URL to refetch for an existing repo tutor, or null when its origin is unusable. */
export function manifestUrlOfOrigin(origin: TutorOrigin | undefined): string | null {
  const source = repoSourceOfOrigin(origin);
  if (!source) return null;
  return source.kind === "url" ? source.url : rawFileUrl(source, MANIFEST_FILE);
}

/** The locator fields of an origin, without version or customization state. */
function originLocator(source: RepoSource): Partial<TutorOrigin> {
  return source.kind === "github"
    ? { kind: "github", owner: source.owner, repo: source.repo, ref: source.ref, path: source.path }
    : { kind: "url", url: source.url };
}

/** Origin stored for a newly imported repo tutor: source locator + manifest id/version, not customized. */
export function importOriginFor(source: RepoSource, manifest: { id: string; version: string }, folder = ""): Partial<TutorOrigin> {
  if (source.kind === "url") return { kind: "url", url: source.url, id: manifest.id, version: manifest.version, customized: false };
  return {
    kind: "github", owner: source.owner, repo: source.repo, ref: source.ref, path: joinPath(source.path, folder),
    id: manifest.id, version: manifest.version, customized: false,
  };
}

/** Origin patch for an update: keeps the source locator, sets the fetched id/version and resets `customized`. */
export function updateOriginPatch(origin: TutorOrigin, manifest: { id: string; version: string }): Partial<TutorOrigin> {
  const source = repoSourceOfOrigin(origin);
  if (!source) return {};
  return { ...originLocator(source), id: manifest.id, version: manifest.version, customized: false };
}

/** Whether a fetched version differs from what is stored (and the two labels to show). */
export function versionChange(from: string | undefined, to: string): { changed: boolean; from: string; to: string } {
  const current = from ?? "";
  return { changed: current !== to, from: current, to };
}

export type RepoErrorKind =
  | "unsupported" | "invalidSource" | "notFound" | "rateLimit" | "tooLarge" | "network"
  | "invalidIndex" | "invalidManifest" | "invalidArt";

/** A repo import/update failure with a kind the UI localizes and optional detail lines (Zod paths/art checks). */
export class TutorRepoError extends Error {
  kind: RepoErrorKind;
  details: string[];
  status?: number;
  constructor(kind: RepoErrorKind, message?: string, opts: { details?: string[]; status?: number } = {}) {
    super(message ?? kind);
    this.name = "TutorRepoError";
    this.kind = kind;
    this.details = opts.details ?? [];
    this.status = opts.status;
  }
}

export const isGitHubHost = (url: string): boolean => {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === "raw.githubusercontent.com" || h === "github.com" || h === "www.github.com";
  } catch {
    return false;
  }
};

/** 404 is not found; GitHub's 403/429 are rate limits; anything else is a generic network failure. */
export function httpErrorKind(status: number, url: string): RepoErrorKind {
  if (status === 404) return "notFound";
  if ((status === 403 || status === 429) && isGitHubHost(url)) return "rateLimit";
  return "network";
}
