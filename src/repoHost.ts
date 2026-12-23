// Repo tutor fetches on the desktop go through Rust (outside the webview's CORS and CSP): it resolves the host,
// rejects non-public addresses, pins the validated addresses for the request (no second DNS lookup), refuses
// redirects and proxies, requires https, and streams the body under a byte cap. Node-safe: the Tauri invoke is
// imported lazily and can be passed in for tests.
import { TutorRepoError, httpErrorKind } from "./tutorRepo.ts";

export type RepoGetInvoke = (cmd: string, args: Record<string, unknown>) => Promise<unknown>;

async function invokeTauri(cmd: string, args: Record<string, unknown>): Promise<unknown> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke(cmd, args);
}

function bytesOf(value: unknown): Uint8Array {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value)) return Uint8Array.from(value as number[]);
  throw new Error("unexpected repo response");
}

/** Map the Rust GET's prefixed failure to the TutorRepoError kinds the web path raises. */
export function repoGetFailure(error: unknown, url: string): TutorRepoError {
  const message = typeof error === "string" ? error : error instanceof Error ? error.message : String(error ?? "");
  if (message.startsWith("tooLarge:")) {
    return new TutorRepoError("tooLarge", `${url} is larger than allowed`, { details: [url] });
  }
  if (message.startsWith("status:")) {
    const status = Number(message.slice("status:".length));
    if (Number.isInteger(status)) {
      if (status >= 300 && status < 400) return new TutorRepoError("network", `GET ${url} redirected`);
      return new TutorRepoError(httpErrorKind(status, url), `GET ${url}: ${status}`, { status });
    }
  }
  if (message.startsWith("blocked:") || message.startsWith("unsupported:")) return new TutorRepoError("unsupported");
  return new TutorRepoError("network", `GET ${url} failed`);
}

/** GET a public tutor-repo URL in Rust; resolves to the capped body or rejects with a TutorRepoError. */
export async function fetchPublicRepo(url: string, maxBytes: number, invoke: RepoGetInvoke = invokeTauri): Promise<Uint8Array> {
  let raw: unknown;
  try {
    raw = await invoke("repo_http_get", { url, maxBytes });
  } catch (e) {
    throw repoGetFailure(e, url);
  }
  try {
    return bytesOf(raw);
  } catch {
    throw new TutorRepoError("network", `GET ${url} failed`);
  }
}
