// In-app feedback and surveys (#233). The survey check is the only request the learner did not ask for, and Settings
// can turn it off; everything else waits for Send. Nothing here stores or sends who the learner is: the app only adds
// its version, the platform and the UI language. Pure parts are tested by src/feedback.test.ts.
import { log } from "./devlog.ts";

/** The feedback service: `sprigo-feedback`, a Castra Worker with D1 (issue #233, Part A, a separate repo). */
export const FEEDBACK_API = "https://sprigo.mehmetozer.dev";

/**
 * The wire format. Part A was not deployed when this was written, so these endpoints and shapes are the assumed
 * Castra REST conventions, not a checked contract: a change on the Worker side touches this file only.
 *
 *   POST /api/feedback          { kind, body, app_version, platform, locale }  → any 2xx, body ignored
 *   GET  /api/surveys           → 200 `{ "data": [ … ] }` or a bare array. The server already keeps only surveys
 *                                 that are active and have not ended; the client takes the first one it has not seen.
 *   POST /api/survey_responses  { survey_id, option, comment?, app_version }   → any 2xx, body ignored
 *
 * A survey row is `{ id, question_json, options_json, allow_comment }`: `question_json` is a locale map
 * (`{"en": "…", "tr": "…"}`) and `options_json` a locale map of string arrays, with `en` the fallback for both.
 * The learner sees the localized labels; `option` on the way back is the **`en` label at the chosen index**, so the
 * server validates it against `options_json.en` whatever the UI language.
 * D1 keeps those columns as TEXT, so they may arrive as JSON strings or already parsed; both are read.
 * Requests carry no credentials, cookies or identifiers; the Worker must allow the web edition's origin (CORS).
 */
export const API = { feedback: "/api/feedback", surveys: "/api/surveys", responses: "/api/survey_responses" } as const;

export const KINDS = ["feature", "bug", "other"] as const;
export type FeedbackKind = (typeof KINDS)[number];
/** Matches the backend's `length(body) BETWEEN 1 AND 2000`. */
export const BODY_MAX = 2000;
/** Matches `length(comment) <= 1000`, and the textarea's own limit. */
export const COMMENT_MAX = 1000;
/** Device setting: `"0"` turns the launch survey check off. Absent means on, as chosen for #233. */
export const SURVEYS_CHECK = "surveys.check";
/** Device setting: set to `"done"` once the one-time feedback nudge has been answered or dismissed. */
export const FEEDBACK_NUDGE = "feedback.nudge";
export const NUDGE_DONE = "done";
/** Completed lessons (bare lesson step ids in `activity`) before the nudge is offered. */
export const NUDGE_LESSONS = 3;
/** Survey ids answered or dismissed on this device, so nothing is asked twice. */
export const SURVEYS_DONE = "sprigo.surveys.done";
const DONE_MAX = 50;
/** Server text is drawn as-is, so it is bounded: a survey that breaks these is dropped, never shown clipped. */
export const QUESTION_MAX = 500;
export const OPTION_MAX = 120;
export const OPTIONS_MAX = 10;

export type Survey = {
  id: string;
  question: string;
  /** The labels to draw, in the UI language. */
  options: string[];
  /** The `en` label per index, which is what goes back to the server (falls back to the drawn label). */
  optionKeys: string[];
  allowComment: boolean;
};
/** A row as the API sends it, before localization; the JSON columns may still be strings. */
export type RawSurvey = { id?: unknown; question_json?: unknown; options_json?: unknown; allow_comment?: unknown };

// ---- Pure parts (tested by src/feedback.test.ts) ----

/** `"empty"` or `"tooLong"` name the message to show; null means the text can go. */
export function feedbackProblem(body: string): "empty" | "tooLong" | null {
  if (!body.trim()) return "empty";
  return body.length > BODY_MAX ? "tooLong" : null;
}

/** What is actually sent: edges trimmed, so a stray paste of newlines is not a 2000-character message. */
export const cleanBody = (body: string) => body.trim();

/** The survey toggle is on unless the device stored the opt-out. */
export const surveyCheckOn = (value: string | null) => value !== "0";

export type NudgeState = {
  /** `device_settings["feedback.nudge"]`: null until one of the nudge's actions is taken. */
  flag: string | null;
  /** Distinct completed lesson steps on the current profile, from `activity`. */
  lessons: number;
  /** A survey card is active or was shown this session. */
  surveyActive: boolean;
  route: string;
  /** `surveys.check` is still on: turning surveys off silences the nudge too. */
  surveysOn: boolean;
};

/** The one-time feedback nudge shows on the Learn screen, once this device is past three lessons and has no survey. */
export function nudgeEligible({ flag, lessons, surveyActive, route, surveysOn }: NudgeState): boolean {
  return flag === null && surveysOn && lessons >= NUDGE_LESSONS && !surveyActive && route === "learn";
}

/** Ids already answered or dismissed; a damaged or missing value simply asks again. */
export function doneIds(raw: string | null): string[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string" || typeof x === "number").map(String) : [];
  } catch { return []; }
}

/** `raw` plus `id`, newest last, capped so the value never grows without bound. */
export function withDone(raw: string | null, id: string): string {
  return JSON.stringify([...doneIds(raw).filter((x) => x !== id), id].slice(-DONE_MAX));
}

/** The JSON column's value for this language: the exact tag, its base (`tr` for `tr-TR`), then `en`, then any. */
function localized(value: unknown, lang: string): unknown {
  let v = value;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { return v; } // a plain string is its own text
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return v;
  const map = v as Record<string, unknown>;
  return map[lang] ?? map[lang.split("-")[0]] ?? map.en ?? Object.values(map)[0];
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim()) : [];

/** A survey the UI can draw, or null when the row is incomplete or breaks the size caps. */
export function surveyOf(raw: RawSurvey, lang: string): Survey | null {
  if (raw.id === undefined || raw.id === null || raw.id === "") return null;
  const question = localized(raw.question_json, lang);
  const options = strings(localized(raw.options_json, lang));
  if (typeof question !== "string" || !question.trim() || options.length < 2) return null;
  const text = question.trim();
  if (text.length > QUESTION_MAX || options.length > OPTIONS_MAX || options.some((o) => o.length > OPTION_MAX)) return null;
  const comment = raw.allow_comment;
  // The server validates `option` against `options_json.en`; a missing or short English list falls back per index.
  const en = strings(localized(raw.options_json, "en"));
  return {
    id: String(raw.id),
    question: text,
    options,
    optionKeys: options.map((t, i) => en[i] ?? t),
    allowComment: comment === true || comment === 1 || comment === "1",
  };
}

/** The rows in a `GET /api/surveys` answer, in either accepted envelope. */
export function surveyList(json: unknown): RawSurvey[] {
  const rows = Array.isArray(json) ? json : json && typeof json === "object" ? (json as { data?: unknown }).data : null;
  return Array.isArray(rows) ? rows.filter((r): r is RawSurvey => !!r && typeof r === "object") : [];
}

/** Every survey not yet answered or skipped, in the server's order; the server has already filtered by active and end date. */
export function pendingSurveys(rows: RawSurvey[], done: string[], lang: string): Survey[] {
  const out: Survey[] = [];
  for (const row of rows) {
    const s = surveyOf(row, lang);
    if (s && !done.includes(s.id) && !out.some((o) => o.id === s.id)) out.push(s);
  }
  return out;
}

/** The first survey not yet answered or skipped. */
export const pickSurvey = (rows: RawSurvey[], done: string[], lang: string): Survey | null => pendingSurveys(rows, done, lang)[0] ?? null;

/** An id as the row sent it: the backend's integer key when it looks like one, else the string. */
export const idValue = (id: string): string | number => (/^\d+$/.test(id) ? Number(id) : id);

// ---- Thin IO ----

const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
/** The UI language, which i18n mirrors onto `<html lang>`; also the `locale` sent with each write. */
const uiLang = () => (typeof document !== "undefined" ? document.documentElement.lang : "") || "en";

/** The running version, which only the desktop shell knows; the web preview says so instead. */
export async function appVersion(): Promise<string> {
  if (!isTauri()) return "web";
  try { return await (await import("@tauri-apps/api/app")).getVersion(); } catch { return "unknown"; }
}

/** The OS, as the one word the backend's `platform` column keeps. */
export function platformName(): string {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) ? "ios" : /Android/.test(ua) ? "android"
    : /Mac/.test(ua) ? "macos" : /Win/.test(ua) ? "windows" : /Linux|X11/.test(ua) ? "linux" : "unknown";
}

/** A request the server answered with a non-2xx status. Anything else thrown is a network failure. */
export class ApiError extends Error {
  status: number;
  constructor(path: string, status: number) { super(`${path}: ${status}`); this.status = status; }
}

/** The server refused the request itself (4xx): retrying the same text is pointless, so the sheet says so. */
export const refused = (e: unknown) => e instanceof ApiError && e.status >= 400 && e.status < 500;

/** Tauri's own HTTP client, which bypasses CORS as src/Update.tsx does; the web edition uses plain fetch. */
async function request(path: string, init: { method?: string; headers?: Record<string, string>; body?: string }): Promise<unknown> {
  const url = FEEDBACK_API + path;
  const r = isTauri()
    ? await (await import("@tauri-apps/plugin-http")).fetch(url, init)
    : await fetch(url, init);
  if (!r.ok) throw new ApiError(path, r.status);
  return r.json().catch(() => null); // the writes answer with no body worth reading
}

/** Sends one piece of feedback. Throws on a failed request, so the sheet can show the error inline. */
export async function sendFeedback({ kind, body }: { kind: FeedbackKind; body: string }): Promise<void> {
  await request(API.feedback, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind,
      body: cleanBody(body),
      app_version: await appVersion(),
      platform: platformName(),
      locale: uiLang(),
    }),
  });
}

/** The surveys to ask, in order; empty when off, offline, none active, or all answered. A failure is silent. */
export async function fetchActiveSurveys(done: string[], lang = uiLang()): Promise<Survey[]> {
  try {
    return pendingSurveys(surveyList(await request(API.surveys, { headers: { Accept: "application/json" } })), done, lang);
  } catch (e) {
    log.warn("survey", "check failed", e);
    return [];
  }
}

/** Answers a survey: `option` is the `en` label (Survey.optionKeys), not the localized one the learner saw.
 *  The caller records the id once this resolves, so a failed send can be tried again. */
export async function sendSurveyResponse(id: string, option: string, comment?: string): Promise<void> {
  await request(API.responses, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      survey_id: idValue(id),
      option,
      ...(comment?.trim() ? { comment: comment.trim() } : {}),
      app_version: await appVersion(),
    }),
  });
}
