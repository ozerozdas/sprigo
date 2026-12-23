# Tutor format 2 — animated SVG tutors

This document describes what a Sprigo tutor package and repository can contain. Format 1 files (today's
`sprigo-tutor.json` with `name`, `persona`, `topics`, … and PNG/WebP images) still import and behave exactly as before.
Format 2 adds an `id`, a `version`, an `art` block with animated SVG art, and repository import/update.

Paths in this document refer to the app source: `src/tutors.ts` (schemas and packages), `src/tutorArt.ts` (sanitizer,
limits, contract, mouth mapping), `src/tutorRepo.ts` + `src/tutorRepoClient.ts` (repository URLs, fetching, origins),
`src/face/SvgTutor.tsx` (Shadow DOM renderer and `SCOPED_CSS`), `src/screens/Tutors.tsx` (import/update UI).

## 1. Files, index and discovery

A tutor repository is a public GitHub repository (or any https-hosted manifest) laid out like this:

```
sprigo-tutors.json                index (optional for a single-tutor repo)
tutors/<slug>/sprigo-tutor.json   manifest
tutors/<slug>/character.svg       character art (referenced by the manifest)
tutors/<slug>/scene.svg           scene art (referenced by the manifest)
```

- **Discovery is not a scan.** For a GitHub source the importer fetches `<folder>/sprigo-tutors.json` (≤ 512 KB) from
  `raw.githubusercontent.com` and reads its explicit folder list.
- If that index responds **404**, the importer falls back to `<folder>/sprigo-tutor.json` at the same level and treats
  it as a single tutor. Any other index error (network, rate limit, too large, invalid index) is reported instead of
  falling back.
- A folder listed in the index that fails (missing manifest, invalid manifest, network error) is skipped; if no listed
  tutor loads, the first error is reported. The importer never walks or guesses folder names.
- A **direct https manifest URL** is always one manifest (`sprigo-tutor.json`-shaped); an index URL pasted as the
  direct URL is not expanded.
- The tutor's `id` is a lowercase slug. Keep ids unique within a repository (the template validator enforces it); the
  app itself does not reject two folders that declare the same `id`, and every imported tutor gets its own row id
  (`custom:<uuid>`) regardless.

## 2. `sprigo-tutors.json` — index

```json
{
  "format": 2,
  "tutors": ["tutors/moss-the-gardener", "tutors/another-tutor"]
}
```

- `format`: literal `2`.
- `tutors`: 1–20 **unique** folder paths, relative to the folder the index was fetched from. Each must pass the path
  rules in §5 (no `..`, no leading `/`, no URLs, no backslashes, no `?`/`#`, no percent-encoded separators).
- Maximum size 512 KB. Each listed folder holds a `sprigo-tutor.json` (≤ 128 KB).
- Schema: `schema/sprigo-tutors.schema.json` in the template repository (generated from `TUTOR_INDEX_JSON_SCHEMA`).

## 3. `sprigo-tutor.json` — manifest

A repository manifest (`format: 2`):

```json
{
  "format": 2,
  "id": "moss-the-gardener",
  "version": "1.0.0",
  "name": "Moss",
  "gender": "m",
  "color": "#4f8a5b",
  "kokoroVoice": "am_michael",
  "persona": "Moss is a slow-talking greenhouse snail who tends a tiny herb garden on the windowsill…",
  "topics": [
    { "id": "garden", "goal": "plan a small herb garden for a windowsill and talk about what each plant needs" }
  ],
  "story": [
    { "level": 1, "text": "Moss says he once carried a whole lettuce leaf across the greenhouse on his back." }
  ],
  "art": { "character": "character.svg", "scene": "scene.svg" }
}
```

Fields (Zod rules in `src/tutors.ts`; the art file-extension rules are enforced by the repo downloader in
`src/tutorRepoClient.ts`):

| Field | Rule |
| --- | --- |
| `format` | literal `2`; absent means a v1 package; any other value is rejected (`unsupported tutor format`) |
| `id` | string ≤ 64 chars, lowercase slug `^[a-z0-9]+(?:-[a-z0-9]+)*$` |
| `version` | string ≤ 40 chars, semver `^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$` |
| `name` | trimmed, 1–40 chars |
| `gender` | `"f"` or `"m"` |
| `color` | `#rgb` or `#rrggbb` hex (the app validates case-insensitively) |
| `kokoroVoice` | one of the app's Kokoro voices (see below) and matching `gender` (the `f`/`m` in the id) |
| `persona` | trimmed, 1–1500 chars |
| `topics` | 1–6 objects `{ id, goal }`; `id` matches `^[a-z][A-Za-z0-9]{0,31}$`, is not `"free"`, unique within the tutor; `goal` trimmed, 1–200 chars |
| `story` (optional) | ≤ 8 objects `{ level, text }`; `level` integer 1–100, unique; `text` trimmed, 1–160 chars |
| `face` (optional) | a full `FaceSpec` object (all 12 fields below); used for the drawn bust when a tutor has no SVG character art |
| `art` | object with optional `character` and `scene` (at least one required); values are relative paths inside the tutor folder (§5). On repository import `character` must end `.svg`; `scene` must end `.svg`, `.png` or `.webp` (checked in `src/tutorRepoClient.ts`; the bundle schema enforces data-URL types/sizes instead) |

`kokoroVoice` list (`KOKORO_VOICES`): `af_alloy`, `af_aoede`, `af_bella`, `af_heart`, `af_jessica`, `af_kore`,
`af_nicole`, `af_nova`, `af_river`, `af_sarah`, `af_sky`, `am_adam`, `am_echo`, `am_eric`, `am_fenrir`, `am_liam`,
`am_michael`, `am_onyx`, `am_puck`, `am_santa`, `bf_alice`, `bf_emma`, `bf_isabella`, `bf_lily`, `bm_daniel`,
`bm_fable`, `bm_george`, `bm_lewis`.

`face`, when present, has exactly: `head: "round"|"oval"|"square"`, `ears: "small"|"big"`, `eyes: "round"|"almond"|"sleepy"`,
`brows: "flat"|"arched"|"thick"`, `nose: "button"|"long"|"wide"`, `mouth: "small"|"wide"|"smile"`,
`hair: "short"|"bun"|"long"|"curly"|"ponytail"|"bald"`, `facialHair: "none"|"beard"|"mustache"`,
`outfit: "shirt"|"chef"|"coat"|"blazer"|"tshirt"`, `accessory: "none"|"glasses"|"chefHat"|"cap"|"earrings"`,
`skin` integer 0–4, `hairColor` integer 0–5.

Notes:

- The app's Zod parser trims `name`, `persona`, topic `goal` and story `text` before checking lengths, and ignores
  unknown fields (Zod strips them). The published JSON Schema sets `additionalProperties: false`, and the template
  validator rejects unknown fields and untrimmed-length edge cases as written above.
- The generated JSON Schema cannot express the voice list/gender match, unique topic ids, unique story levels, path
  rules or "at least one art file"; the app refinements and the template validator check those.
- Manifests are capped at 128 KB on fetch.
- Schema: `schema/sprigo-tutor.schema.json` in the template repository (from `TUTOR_MANIFEST_JSON_SCHEMA`).

## 4. File bundle (`format: 2` single JSON file)

Exporting a tutor with SVG art (from **My tutors → Export**) and file importing use a **bundle**: the same shape as the
manifest, with `art.*` holding data URLs instead of relative paths.

- `art.character`: `data:image/svg+xml;base64,…`, decoded ≤ 256 KB. Must sanitize and satisfy the character contract.
- `art.scene`: `data:image/svg+xml;base64,…` (decoded ≤ 512 KB, sanitized and contract-checked) **or** a PNG/WebP
  `data:image/png;base64,…` / `data:image/webp;base64,…` (≤ 2 MB, bytes must start with the matching PNG/WebP magic
  numbers and the declared mime must match the real format).
- At least one of `art.character` / `art.scene` is required; same field rules as §3.
- Export of an SVG tutor sets `id = origin.id ?? slug(name)` and `version = origin.version ?? "1.0.0"`. A tutor without
  SVG art still exports as the v1 package (unchanged).
- Importing a file always creates a new tutor row (`custom:<uuid>`) and `source: "imported"`; re-importing the same
  file does not update the old tutor (relationship and memory start over, DECISIONS E7). File-imported bundles store
  an `origin` with `id`, `version` and `customized: false` but no `kind`, so they do not get a repository **Update**
  button.

**v1 packages** have no `format` field. Their schema is unchanged: `name`, `gender`, `color`, `kokoroVoice`, `persona`,
`topics`, optional `story` and `face`, optional `avatar` (PNG/WebP data URL ≤ 512 KB) and `scene` (PNG/WebP data URL
≤ 2 MB). A `format` value other than `2` is rejected. The app uses the v1 schema when `format` is absent.

## 5. Path rules

`artPathProblem` (applied to manifest `art.character`, `art.scene`, index entries and `tree/<ref>/<folder>` paths):

- non-empty string, ≤ 200 characters;
- no control characters;
- not a URL/scheme (`^[a-z][a-z0-9+.-]*:`) and not absolute (must not start with `/` or `\`);
- no backslashes;
- no query (`?`) or fragment (`#`);
- no `%2e`, `%2f` or `%5c` (case-insensitive);
- no empty, `.` or `..` segments when split on `/`.

GitHub URL parsing additionally rejects raw `.`/`..` segments, encoded separators, segments that decode to `/`, `\`,
`.` or `..`, and URLs with credentials. Repository and owner names match `^[A-Za-z0-9][A-Za-z0-9._-]*$` (a trailing
`.git` on the repo is stripped); a `tree` ref must match `^[A-Za-z0-9._-]+$` — a single path segment, so branch names
containing `/` are not supported in `tree/<ref>` URLs (use a tag, a commit or a direct manifest URL).

## 6. SVG contract

### 6.1 Character SVG (`character.svg`, ≤ 256 KB)

- Root element `<svg viewBox="0 0 200 200">` — exactly four numbers `0 0 200 200` (whitespace or comma separated).
- The app renders it in an open **Shadow DOM** host (so author CSS cannot touch the app) with
  `preserveAspectRatio="xMidYMid meet"` forced on the root `<svg>`. The host box is locked by injected `SCOPED_CSS`
  (relative, 100% × 100%, `all: revert !important`, overflow hidden, background none, opacity 1, transform none, …).
- **Mouth frames:** elements carry `data-mouth-frame="0"` (closed), `"1"`, `"2"`, `"3"` (widest). Frames `0`, `1` and `2`
  are required; `3` is optional. The contract check rejects a character SVG missing `0`, `1` or `2`. At render time the app
  shows only the frame matching the host's `data-mouth` (a frame `3` makes the highest frame 3, otherwise 2; other
  values are ignored).
- **State parts (optional):** elements carry `data-when="idle"`, `"talking"`, `"thinking"` or `"listening"` and are
  shown only while that state is active. The app hides all `[data-when]` elements and shows those matching the host's
  `data-parts` attribute; `data-parts` is the current state when it is `idle` or a `data-when` part for that state
  exists, and falls back to `idle` otherwise. Author requirement (not enforced by the app): keep mouth frames outside
  `data-when` parts — a frame placed inside a state part would be hidden whenever that part is hidden.
- **Host attributes set by the app** (authors cannot set them, and should react to them with the descendant selector
  form below):
  - `data-state="idle|talking|thinking|listening"` — the character state. Current app screens pass `idle`, `thinking`
    and `talking`; `listening` is part of the renderer contract and supported by the preview (no current screen drives
    it yet).
  - `data-mouth="0|1|2|3"` — current mouth frame. It starts at `0`, and only changes while `talking`: the app subscribes
    to the same `onMouth` amplitude stream as the drawn tutor face and maps amplitude 0–1 with `amplitudeToMouth`:
    `v < 0.1 → 0`, `v < 0.35 → 1`, `v < 0.65 → 2`, otherwise `3` (then clamped to the highest frame the SVG has).
    Non-finite amplitudes count as 0. The import preview cycles `0,1,2,3,2,1` every 150 ms while talking, unless
    reduced motion is on.
  - `data-reduced` — present (empty value) while `prefers-reduced-motion: reduce` is active. The injected CSS pauses
    all animations (`animation-play-state: paused !important`) and removes transitions while it is set.
  - `data-parts` — internal fallback attribute used by the injected CSS (see state parts above).
- Authors must honour reduced motion in their own CSS as well (for example wrap keyframe animations in
  `@media (prefers-reduced-motion: no-preference)` or disable them under `reduce`); the app pauses animations as a
  safety net but does not rewrite them.
- Author `<style>` is allowed and sanitized (§7). Keyframes and CSS animations are the only animation mechanism; there
  are no scripts and no Web Animations calls.

#### Author CSS selector rules

- Normal element/class/id/attribute selectors work inside the Shadow DOM.
- `:host` is restricted: a rule survives only when its selector is a leading `:host` or `:host(...)` compound followed
  by a descendant (whitespace) or child (`>`) combinator with a non-empty selector, e.g.
  `:host([data-state="talking"]) .cheek { opacity: 0.8; }`.
- Anything else mentioning `:host` drops the whole rule: bare `:host { … }`, bare `:host(...) { … }`, `:is(:host)`,
  `:where(:host)`, `:host-context(...)`, `:host + …` / `:host ~ …`, a later `:host`, or a comma list where any selector
  breaks these rules. Selectors with external references/functions are dropped as well.

### 6.2 Scene SVG (`scene.svg`, ≤ 512 KB)

- Stateless: no mouth frames, no `data-when` (the app only draws and animates it; it does not inject state attributes
  into the scene). It must have a numeric 4-value `viewBox` (for example `viewBox="0 0 400 300"`).
- Scene has its own 512 KB limit (character is 256 KB), with the same sanitizer and author CSS rules. Animated CSS is
  fine and must honour reduced motion.
- PNG/WebP scenes keep their earlier rules: `data:image/png;base64,…` or `data:image/webp;base64,…`, ≤ 2 MB, real magic
  bytes, mime match. They are not SVGs and carry no animation.
- On every render the stored scene data URL is re-checked by `sanitizeSceneUrl`: SVG scenes are decoded, sanitized,
  contract-checked and re-encoded; valid PNG/WebP pass; anything else is hidden (the face falls back to its default
  room).

### 6.3 Contract check (`svgContractProblem`)

Applied to every sanitized SVG on import and again on every render:

1. Parse with `DOMParser` as `image/svg+xml`; any `parsererror` → `is not valid SVG XML`. (This XML check is
   load-bearing against `<style>` breakout mXSS and is not relaxed.)
2. Root `localName` must be `svg`.
3. Character: `viewBox` parses to exactly `[0, 0, 200, 200]`; the set of `data-mouth-frame` values contains `"0"`, `"1"`
   and `"2"`.
4. Scene: `viewBox` has four finite numbers.

Failing checks reject the file (`art.character: …` / `art.scene: …` errors).

## 7. Sanitization

Sanitization runs **on import** (files and repo downloads) and **again on every render** from the database. Only the
sanitized character SVG text is stored in `tutors.art`; the scene is stored as a sanitized SVG data URL (or PNG/WebP).

### 7.1 Markup (DOMPurify 3.5.2, SVG profile)

- `DOMPurify.sanitize` with `USE_PROFILES: { svg: true, svgFilters: true }`.
- Explicit `FORBID_TAGS`: `script`, `foreignObject`, `iframe`, `object`, `embed`, `audio`, `video`, `link`, `meta`,
  `base`, `form`, `input`, `button`, `textarea`, `a` (DOMPurify keeps children of removed `a`).
- Attribute hook:
  - any attribute whose name starts with `on` is removed (no event handlers);
  - `href`, `xlink:href` and `src` are kept only when the value starts with `#` (internal reference); the hook removes
    any other value (https, `javascript:`, protocol-relative, `data:`). Verified in Chromium with DOMPurify 3.5.2:
    internal `href`/`xlink:href` on surviving elements (`<image>`, gradients, `<pattern>`, `<feImage>`, `<g>`) are
    kept, external ones are stripped to a bare attribute-less element, `src` never survives on SVG elements
    (DOMPurify's SVG allowlist does not allow it; the hook also refuses a non-`#` value), and `<use>` elements are
    removed entirely by DOMPurify's SVG profile, even a bare `<use/>`;
  - `style` attributes are replaced by the sanitized declaration list (§7.2).
- Element hook: `<style>` element text is replaced by the sanitized stylesheet (§7.2).
- `sanitizeSvg` returns `""` for input over the kind's size limit or when DOMPurify is unsupported (the caller treats
  that as invalid art).
- `<defs>`, gradients, filters, shapes, text, grouping elements and `data-*` attributes are allowed as part of the SVG
  profile; `<a>` is removed entirely while non-link children survive.

### 7.2 CSS (stylesheet and `style` attributes)

The CSS sanitizer is a normalizing allowlist parser, not a pass-through:

1. Comments outside strings are stripped, then CSS escapes are decoded (hex `\XXXXXX` with optional whitespace,
   single-character `\c`; decoded quotes, backslashes and control characters become spaces). Analysis runs on the
   normalized text and the emitted CSS contains no backslash escapes, so escaped identifiers cannot hide an at-rule.
2. **At-rules:** only `@media`, `@supports`, `@keyframes` and `@-webkit-keyframes` are allowed. Every other at-rule
   (`@import`, `@font-face`, `@namespace`, `@charset`, `@container`, …) is dropped together with its block.
   `@media`/`@supports` preludes containing `url()`, `image-set()`, `image()`, `src()`, `cross-fade()`, `attr()`, or
   string literals that look like URLs/schemes are dropped. `@keyframes` bodies are re-parsed: keyframe selectors must
   be `from`, `to` or a percentage; declarations go through the same declaration allowlist.
3. **Rules and selectors:** selectors pass the `:host` restriction in §6.1 and must not contain external functions or
   URL-looking strings. Nested blocks (`{`/`}` in a rule body) are dropped.
4. **Declarations** (both style rules and `style` attributes):
   - property must match `--[A-Za-z0-9_-]+` (custom property) or `-{0,2}[A-Za-z_][A-Za-z0-9_-]*`; declarations without
     a colon or with braces are dropped;
   - `behavior` and `-moz-binding` properties are dropped; `expression(` is dropped;
   - `image-set(`, `-webkit-image-set(`, `image(`, `src(`, `cross-fade(` and `attr(` functions are dropped;
   - any declaration containing `url(...)` is dropped unless **every** `url()` points to an internal id:
     `url(#id)`, `url('#id')` or `url("#id")` with `id` matching `[A-Za-z0-9_-]+`;
   - a custom property (`--*`) is dropped when its value contains `://` or a scheme-shaped token
     (`[a-z][a-z0-9+.-]*:`);
   - declarations with string literals that look like a URL, a scheme (`scheme:`), `//`, `://`, or URL-function text
     are dropped;
   - `!important` is preserved as part of value text (the app's injected `SCOPED_CSS` uses `!important` to lock the
     host box and visibility rules after author CSS).

Malformed XML is rejected by the XML parse in the contract check (and a malformed SVG is never rendered); no scripts,
event handlers or external references survive sanitization.

## 8. Limits and error mapping

| Item | Limit / rule |
| --- | --- |
| `sprigo-tutors.json` | 512 KB, 1–20 unique folders |
| `sprigo-tutor.json` | 128 KB |
| Character SVG | 256 KB (decoded bytes) |
| Scene SVG | 512 KB (decoded bytes) |
| Scene PNG / WebP | 2 MB (unchanged); magic bytes checked; mime must match |
| v1 avatar PNG / WebP | 512 KB (unchanged) |
| Whole tutor package | 4 MB = manifest + art of one tutor (index and list previews are outside this budget) |
| Repo list previews | each preview SVG ≤ 256 KB, loaded 4 at a time; a failed preview just shows no preview |

Fetches check both the declared `Content-Length` (when numeric) and the streamed byte count; a body that exceeds the
per-file cap or the remaining package budget is cancelled immediately (`reader.cancel()`) and reported as `tooLarge`.
The 4 MB budget is charged only for accepted bodies.

Errors are reported with clear localized messages and, for validation failures, detail lines (Zod paths such as
`persona: must be at most 1500 characters` or art checks such as `art.character: is missing mouth frame 2
(data-mouth-frame="2")`):

| Kind | When |
| --- | --- |
| `unsupported` | URL not one of the accepted forms/hosts, or http/credentials/bad path |
| `invalidSource` | stored origin cannot be turned into a fetch URL |
| `notFound` | HTTP 404 (index, manifest or asset) |
| `rateLimit` | HTTP 403 or 429 from a GitHub host |
| `tooLarge` | any size limit above (manifest, index, art, package budget) |
| `network` | other non-2xx, redirect, cross-origin answer, TLS/DNS/offline error |
| `invalidIndex` | index is not JSON or fails the index schema |
| `invalidManifest` | manifest is not JSON or fails the manifest schema |
| `invalidArt` | art extension/path rejected, unsupported scene type, or failed sanitize/contract/prepare |

A batch import records each tutor separately: saved items stay imported, failed items are named with their error detail,
and **Try again** retries only the unsaved/failed items.

## 9. Network and source rules

### 9.1 Accepted repository URLs

- `https://github.com/<owner>/<repo>` — root folder, ref `HEAD`.
- `https://github.com/<owner>/<repo>/tree/<ref>/<folder...>` — `ref` is one path segment
  (`[A-Za-z0-9._-]+`; branch names with `/` are not supported), folder follows the path rules. A `.git` suffix on the
  repo is stripped.
- `https://<host>[/<path>]/<name>.json` — a direct https manifest URL. Path must end `.json`; the host must not be
  blocked (§9.3). Assets are resolved relative to this URL and must stay on the same origin.
- A bare `github.com/...` (or `www.github.com/...`) link pasted without a scheme is treated as `https://github.com/...`.
  `http://`, other schemes, credentials in the URL, and non-`.json` direct URLs are rejected as `unsupported`.

GitHub URLs are fetched from `https://raw.githubusercontent.com/<owner>/<repo>/<ref>/<folder>/<file>` (each path
segment URL-encoded); the importer never talks to `github.com` APIs or scans the git tree.

### 9.2 Fetching rules

- Every request must be `https:` and the parsed source and every resolved asset must pass `blockedHost`. The web
  edition re-checks `blockedHost` on every actual request; on desktop the Rust fetch resolves the host and rejects
  non-public addresses instead.
- **No redirects:** the desktop fetch is a Rust reqwest GET with redirects disabled; the web edition uses
  `fetch(..., { redirect: "manual" })`. An `opaqueredirect` result or any 3xx status is a `network` error.
- **Desktop host check and address pinning:** before the request, Rust resolves the host and rejects any result with a
  non-public address (the same ranges as the host-block rules below, plus documentation/benchmarking/reserved ranges).
  The validated addresses are pinned into the reqwest client (`resolve_to_addrs`), so the request cannot re-resolve to
  another address between the check and the connection (no DNS-rebinding TOCTOU). The desktop client also clamps the
  body cap to the 4 MB package maximum (a zero cap is rejected), disables the system proxy (`no_proxy`) and requires
  https; a corporate proxy-only network therefore cannot import repo tutors on desktop (the web build keeps its plain
  `fetch` path).
- On the web edition, if the response reports a final URL, its origin must equal the requested URL's origin (defence
  against cross-origin answers); the desktop Rust GET pins the resolved address and follows no redirects.
- Assets: manifest `art.*` are resolved with `new URL(path, manifestUrl)`; the resolved URL must be https and on the
  **same origin** as the manifest URL.
- Relative assets on a direct manifest URL work the same way; another origin (including a CDN) is rejected.
- Public repositories only. No tokens, cookies or credentials are sent. The desktop repo GET runs in Rust (the other
  desktop HTTP calls use Tauri's HTTP plugin), while the web edition uses the browser's `fetch`, so a direct manifest
  host must allow CORS there (GitHub's `raw.githubusercontent.com` does).
- HTTP status mapping: 404 → `notFound`; 403/429 → `rateLimit` only on GitHub hosts (`raw.githubusercontent.com`,
  `github.com` or `www.github.com`); any other non-2xx → `network`.
- Only `GET` requests are made.

### 9.3 Blocked hosts

A host is rejected (`unsupported`) when, after lowercasing, stripping `[...]` around IPv6 literals and trailing dots,
it is empty or contains `%` (IPv6 zone id); is `localhost` or ends with `.localhost`; is an IPv4 address in `0/8`,
`10/8`, `127/8`, `169.254/16`, `172.16/12` or `192.168/16`; is an IPv6 address in `fc00::/7` (unique local) or
`fe80::/10` (link-local); or is an IPv4-mapped (`::ffff:a.b.c.d`) / IPv4-compatible (`::a.b.c.d`) IPv6 address whose
embedded IPv4 address is in one of those blocked IPv4 ranges. Anything else uses the normal hostname path.

### 9.4 Import flow (UI)

1. **My tutors → Import a tutor** opens a sheet with two tabs: **From a file** (v1 package or format 2 bundle) and
   **From a repo** (URL input).
2. **Find tutors** parses the URL, discovers the tutor(s), fetches each manifest and loads character SVG previews
   (bounded concurrency 4). The list shows each tutor's name, version and a character preview (when one loads); the
   batch consent sheet lists each selected tutor's persona and topics. A repo with an index can select several
   tutors; a direct URL or root manifest yields one.
3. Choosing **Import selected** downloads the selected manifests and art, validates + sanitizes them, and shows a batch
   consent sheet ("I am responsible for this content"). Nothing is saved until the consent box is ticked and the
   import runs. Each tutor is saved with `source: "imported"` (so it never writes learner memory), the sanitized
   character SVG, the stored scene and a repository `origin`.
4. Errors are localized by kind; manifest/art failures list their detail lines; partial batch saves keep what was
   saved and say so.

## 10. Update semantics and origin

Every saved tutor row has a `custom:<uuid>` id that never changes on edit or update. Relationships (XP, level, story
moments) and learner memories are keyed by that row id, so an update keeps them.

- **Origin metadata** (`tutors.origin`, JSON):
  - GitHub import: `{ "kind": "github", "owner", "repo", "ref", "path", "id", "version", "customized": false }` where
    `path` is the source folder plus the tutor's folder (`joinPath(source.path, folder)`).
  - Direct URL import: `{ "kind": "url", "url", "id", "version", "customized": false }`.
  - File (bundle) import: `{ "id", "version", "customized": false }` — no `kind`, so no repository Update button.
  - Origin JSON is parsed loosely; unknown fields from newer/older versions survive edits (`mergedTutorOrigin` merges
    over the valid parsed origin or over the raw JSON object when it fails the schema).
- **Editing a repo tutor** in **My tutors** keeps the origin locator and version, writes the edited fields, leaves the
  art fields locked (packaged art cannot be edited in the form) and sets `customized: true`. Saving an edit of any
  format-2 imported tutor marks it customized; v1 edits do not create an origin.
- **Update button** appears on rows whose origin has a `kind` (GitHub or direct URL). It opens a sheet that refetches
  the manifest from the stored source and compares versions:
  - comparison is **exact string inequality**: `changed = (origin.version ?? "") !== manifest.version`. Any different
    string counts as an update (including a lower version); there is no semver ordering. An equal string shows
    **Already up to date (vX)**.
  - when changed, the sheet shows `v<from> → v<to>`. If `origin.customized` is true, it warns that updating replaces
    the learner's edits; the update button remains available.
  - confirming refetches the manifest and art (same limits, sanitizer and contract as import), replaces the tutor's
    manifest fields and art, keeps the row `id`, `source` and `created_at`, keeps the origin's source locator, updates
    `origin.id` / `origin.version` to the fetched manifest and resets `customized: false`. Chats and memory are kept.
  - failures show the error detail and a **Try again** button; nothing is changed on failure.
- The source to refetch comes only from the stored origin: a GitHub origin resolves to
  `raw.githubusercontent.com/<owner>/<repo>/<ref>/<path>/sprigo-tutor.json` (the folder recorded at import), a direct
  URL origin refetches that exact manifest URL. There is no auto-update; updates are manual.
- Re-importing a file or importing the same repo tutor again creates a new row (`custom:<uuid>`) and a new
  relationship; only the Update action keeps the id.

## 11. Example: minimal character SVG

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
  <ellipse cx="100" cy="100" rx="60" ry="70" fill="#ffe0b2" stroke="#2c463c" stroke-width="4"/>
  <g class="eye"><circle cx="80" cy="88" r="8" fill="#2c463c"/></g>
  <g class="eye"><circle cx="120" cy="88" r="8" fill="#2c463c"/></g>
  <g data-mouth-frame="0"><path d="M82 130 Q100 140 118 130" fill="none" stroke="#2c463c" stroke-width="5" stroke-linecap="round"/></g>
  <g data-mouth-frame="1"><ellipse cx="100" cy="132" rx="9" ry="4" fill="#7a3240" stroke="#2c463c" stroke-width="3"/></g>
  <g data-mouth-frame="2"><ellipse cx="100" cy="133" rx="12" ry="8" fill="#7a3240" stroke="#2c463c" stroke-width="3"/></g>
  <g data-mouth-frame="3"><ellipse cx="100" cy="134" rx="14" ry="11" fill="#7a3240" stroke="#2c463c" stroke-width="3"/></g>
  <g data-when="thinking"><text x="158" y="44" font-size="26" fill="#2c463c">?</text></g>
  <g data-when="listening"><path d="M24 84 Q14 100 24 116" fill="none" stroke="#3b6d8c" stroke-width="4" stroke-linecap="round"/></g>
  <style>
    .eye { transform-box: fill-box; transform-origin: center; }
    :host([data-state="talking"]) .eye { opacity: 0.85; }
    @media (prefers-reduced-motion: no-preference) {
      .eye { animation: blink 4s ease-in-out infinite; }
    }
    @keyframes blink { 0%, 92%, 100% { transform: scaleY(1); } 96% { transform: scaleY(0.1); } }
  </style>
</svg>
```

The template repository (`sprigo-tutor-template`) contains the complete example tutor `Moss the gardener`
(`tutors/moss-the-gardener/`), the JSON Schemas generated from the app's Zod definitions, a standalone
`preview/index.html` that renders a manifest in a Shadow DOM with `SCOPED_CSS`, state buttons and the fake-amplitude
mapper, and `scripts/validate.mjs` (a dependency-free pre-check run in CI). The preview does not run the app's
sanitizer — use the validator and import the repository in Sprigo for the final check. The validator checks the
essentials listed in §3, §5, §6 and §8 — including the `:host` selector restriction in §6.1 (bare `:host`,
`:host(...)` without a descendant/child combinator, `:is(:host)`/`:where(:host)`, `:host-context(...)` and sibling
combinators are reported; only leading `:host`/`:host(...)` followed by a descendant or child selector is accepted);
the app still performs the full XML parse, DOMPurify sanitization and contract check on import.

## 12. Known limitations / out of scope

- No JavaScript, Web Animations API, external images or webfonts in SVG art; animations are CSS keyframes and
  transitions driven by host attributes.
- The `listening` state is supported by the renderer contract and the template preview, but current app screens only
  drive `idle`, `talking` and `thinking`.
- The desktop shell enforces a global Content-Security-Policy in production builds (`src-tauri/tauri.conf.json`): no
  CDN, wasm allowed (`'wasm-unsafe-eval'`), bundled ORT/sql.js binaries, inline styles for React and SVG art
  (`dangerousDisableAssetCspModification: ["style-src"]` keeps Tauri's nonce from voiding `'unsafe-inline'`), and
  `connect-src` limited to the app, Tauri IPC and Hugging Face model/voice hosts (`huggingface.co`,
  `*.huggingface.co`, `*.hf.co`). The `*.hf.co` wildcard stays because model and voice file downloads redirect to
  region- and backend-variable Hugging Face CDN hosts: a current HEAD of the Kokoro model and the Piper voices
  redirects `huggingface.co` to `us.aws.cdn.hf.co`, while Hub's documented endpoint list also includes
  `cdn-lfs-us-1.hf.co`, `cdn-lfs-eu-1.hf.co`, `us.gcp.cdn.hf.co`, `transfer.xethub.hf.co` and EU Xet hosts
  (`huggingface.co/.well-known/meta.json`); pinning only the observed host would break in other regions or after
  backend changes. Dev via the Vite `devUrl` has no CSP (Tauri injects it only into built assets and
  dev needs inline scripts/HMR); `e2e/csp.spec.ts` covers the production policy. SVG sanitization, the Shadow DOM and
  the locked host box remain the renderer boundary.
- Private repositories, tokens, git scanning/submodules, redirects and cross-origin asset hosts are intentionally not
  supported.
- Branch names containing `/` cannot be expressed in `tree/<ref>/<folder>` URLs; use a tag, commit or direct manifest
  URL.
- `face` is still required only when a tutor has no SVG character art (or to keep a drawn bust fallback); when SVG art
  is present it is drawn instead of the bust.
- The template validator is a lightweight dependency-free pre-check, not a full CSS/XML sanitizer; the app is the
  authority on acceptance.
