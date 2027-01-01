// Where an AI call goes (tested by src/aiRoute.test.ts). On the phone companion a cloud provider's calls go through
// the desktop (src-tauri/src/companion.rs `/ai`), which owns the keychain key: the phone has no key, and must never
// get one. Ollama keeps its own `/ollama` proxy; the desktop and the standalone web build are unchanged.

/** desktop: the Tauri app; phone: the companion served over Tailscale; web: the standalone web build; browser: dev preview. */
export type AiMode = "desktop" | "phone" | "web" | "browser";

/** `relay`: the phone borrows the desktop's provider and key; `local`: the phone's Ollama proxy; `direct`: this
 *  browser/webview calls the provider itself, with its own key. */
export type AiRoute = "relay" | "local" | "direct";

export function aiRoute(provider: string, mode: AiMode): AiRoute {
  if (mode !== "phone") return "direct";
  // Ollama is the one provider the phone reaches itself (`/ollama`). LM Studio runs on the desktop's own localhost and
  // is relayed too, so the desktop's "runs locally on this computer" answer is what the phone shows.
  return provider === "ollama" ? "local" : "relay";
}

/** The address the SDK builds its paths on (`<baseURL>/chat/completions`, `/messages`, …): the desktop relay, the
 *  phone's own Ollama proxy, or the provider's saved/default address. */
export function aiBaseURL(o: { route: AiRoute; baseURL: string; fallback: string; origin: string; ollama: string }): string {
  const base = o.route === "local" ? o.ollama : o.route === "relay" ? `${o.origin}/ai` : o.baseURL || o.fallback;
  return base.replace(/\/+$/, "");
}

export function optionalBearerHeaders(route: AiRoute, key: string | null): Record<string, string> {
  return route === "direct" && key ? { Authorization: `Bearer ${key}` } : {};
}
