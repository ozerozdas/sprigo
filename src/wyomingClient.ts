import { invoke } from "@tauri-apps/api/core";
import { isTauri, isWeb, webConfig } from "./db";
import { pcm16 } from "./wav";
import type { WyomingSpeech } from "./wyoming";

/** The standalone server owns its destination. An absent capability keeps Wyoming off the web picker. */
export async function webWyomingAvailable(kind: WyomingSpeech): Promise<boolean> {
  return isWeb && await webConfig().then((config) => config?.wyoming?.[kind] === true, () => false);
}

async function relay(path: string, body?: BodyInit, contentType = "application/json") {
  if (!isWeb) throw new Error("Wyoming relay is unavailable");
  const response = await fetch(path, {
    method: "POST", body, headers: { "Content-Type": contentType, "X-Sprigo": "1" },
    signal: AbortSignal.timeout(40_000),
  });
  if (!response.ok) throw new Error(`Wyoming server returned HTTP ${response.status}`);
  return response;
}

export async function describeWyoming(kind: WyomingSpeech, address?: string): Promise<unknown> {
  if (isTauri) return invoke("wyoming_describe", { address });
  return (await relay(`/wyoming/describe?kind=${kind}`, "{}")).json();
}

type Synthesis = { text: string; language: string; voice: string | null; program: string | null; speaker: string | null };

export async function synthesizeWyoming(request: Synthesis, address?: string): Promise<ArrayBuffer> {
  if (isTauri) return invoke<ArrayBuffer>("wyoming_synthesize", { ...request, address });
  return (await relay("/wyoming/synthesize", JSON.stringify(request))).arrayBuffer();
}

export async function transcribeWyoming(samples: Float32Array, language: string, model: string, address?: string): Promise<string> {
  const audio = pcm16(samples);
  if (isTauri) return invoke<string>("wyoming_transcribe", audio, {
    headers: {
      "x-sprigo-address": encodeURIComponent(address ?? ""),
      "x-sprigo-language": encodeURIComponent(language),
      "x-sprigo-model": encodeURIComponent(model),
    },
  });
  const query = new URLSearchParams({ lang: language, ...(model && { model }) });
  return (await relay(`/wyoming/transcribe?${query}`, audio, "application/octet-stream")).text();
}
