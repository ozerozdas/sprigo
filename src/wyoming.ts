export type WyomingSpeech = "stt" | "tts";
export type WyomingConfig = { address: string; name: string };

export const wyomingSetting = (kind: WyomingSpeech) => `${kind}.wyoming`;

/** Accept a TCP host and explicit port, with or without Wyoming's tcp:// prefix. */
export function wyomingAddress(input: string): string | null {
  const address = input.trim().replace(/^tcp:\/\//i, "");
  if (!/^(?:[\w.-]+|\[[0-9a-f:.]+\]):\d+$/i.test(address)) return null;
  try {
    return Number(new URL(`tcp://${address}`).port) > 0 ? address : null;
  } catch { return null; }
}

export function wyomingConfig(raw: string | null): WyomingConfig {
  try {
    const saved = objectRecord(JSON.parse(raw ?? "null"));
    return { address: wyomingAddress(stringField(saved?.address)) ?? "", name: stringField(saved?.name) };
  } catch { return { address: "", name: "" }; }
}

export const stringField = (value: unknown) => typeof value === "string" ? value.trim() : "";
export const objectRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
export const objectRecords = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.map(objectRecord).filter((item) => item !== undefined) : [];

/** Transcription uses the first ASR program. */
export function wyomingAsrNames(info: unknown): string[] {
  const [program] = objectRecords(objectRecord(info)?.asr);
  if (program?.installed === false) return [];
  return [...new Set(objectRecords(program?.models).flatMap(({ name, installed }) =>
    installed !== false && typeof name === "string" && name.trim() ? [name] : []))];
}
