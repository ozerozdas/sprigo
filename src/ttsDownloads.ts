export const KOKORO_MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX";
const KOKORO_REMOTE = `https://huggingface.co/${KOKORO_MODEL}/resolve/main`;
export const KOKORO_QUANTIZED_URL = `${KOKORO_REMOTE}/onnx/model_quantized.onnx`;
export const KOKORO_CORE_FILES = [KOKORO_QUANTIZED_URL, ...["config.json", "tokenizer.json", "tokenizer_config.json"].map((name) => `${KOKORO_REMOTE}/${name}`)];
export const KOKORO_VOICE_CACHE = "kokoro-voices"; // kokoro-js's browser cache name
export const kokoroVoiceUrl = (name: string) => `${KOKORO_REMOTE}/voices/${encodeURIComponent(name)}.bin`;

export function completeDownload(bytes: number, declared: string | null) {
  const expected = Number(declared);
  return bytes > 0 && (!expected || bytes === expected);
}

/** Fetch headers only. If any required file has no size, leave the total unknown. */
export async function downloadBytes(urls: string[], http: typeof fetch, mainFile?: string): Promise<{ bytes: number | null; approximate?: boolean }> {
  const signal = AbortSignal.timeout(5000);
  try {
    const sizes = await Promise.all(urls.map(async (url) => {
      const response = await http(url, { method: "HEAD", signal });
      const bytes = Number(response.headers.get("content-length"));
      return response.ok && Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
    }));
    if (sizes.every((bytes) => bytes !== null)) return { bytes: sizes.reduce((total, bytes) => total + bytes, 0) };
    const mainSize = mainFile ? sizes[urls.indexOf(mainFile)] : null;
    return mainSize ? { bytes: mainSize, approximate: true } : { bytes: null };
  } catch {
    return { bytes: null };
  }
}
