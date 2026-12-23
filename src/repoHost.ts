// Repo tutor requests on the desktop go through Tauri's Rust HTTP client (outside the webview's CORS and CSP), so
// a direct manifest URL could point at the machine or the LAN. Ask the Rust side to resolve the host first and
// reject non-public addresses. Node-safe: the Tauri invoke is imported lazily and can be passed in for tests.
export type HostCheckInvoke = (cmd: string, args: Record<string, unknown>) => Promise<unknown>;

async function invokeTauri(cmd: string, args: Record<string, unknown>): Promise<unknown> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke(cmd, args);
}

/** Resolves `url`'s host (port 443) in Rust; rejects when it is not a public unicast destination. */
export async function checkPublicRepoHost(url: string, invoke: HostCheckInvoke = invokeTauri): Promise<void> {
  await invoke("check_public_host", { url });
}
