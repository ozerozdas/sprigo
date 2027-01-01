// Settings > AI and voice: speech provider rows and their sheets.
import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApp } from "../store";
import { getSetting, isCompanion, isTauri, isWeb, setSetting } from "../db";
import { discoverTtsVoices, getElevenKey, getVoiceAssignments, localTts, prepareTtsVoice, previewTtsVoice, previewVoiceDownload, saveLocalTts, saveVoiceAssignments, setElevenKey, speakingWith, speechToken, stopSpeaking, testElevenSpeech, testLocalSpeech, TTS_KEY, ttsProvider, ttsSpeaks, ACCENTS, SPEED, ttsAccent, ttsSpeed, useTtsDownload, voiceDownloadInfo, type TtsProvider, type Voice } from "../tts";
import { ELEVEN_VOICES } from "../ttsCloud";
import { characterSpeech } from "../characters";
import { characterVoice, LOCAL_SPEECH_DEFAULTS, localSpeechConfig, localSpeechEndpoint, localSpeechVoiceKey, readVoiceAssignments, rootLanguage, type LocalSpeechConfig, type LocalSpeechVoice, type VoiceAssignments } from "../localSpeech";
import { castOf } from "../tutors";
import { Icon } from "../icons";
import { HelpButton } from "../Help";
import { customStt, customSttProtocol, customTranscribe, deepgramTranscribe, downloadWhisper, getCustomSttKey, getDeepgramKey, listen, NO_DEEPGRAM_KEY, pickWhisper, removeWhisper, resetSttReady, saveCustomStt, selectCustomStt, selectSttProvider, setCustomSttKey, setDeepgramKey, sttProvider, sttReady, whisperModels, type Listener, type SttProvider, type WhisperModel } from "../stt";
import { CUSTOM_STT, transcribeUrl, type CustomStt } from "../sttCloud";
import type { CustomSttProtocol } from "../sttRoute";
import { isNoise } from "../tutor";
import { useLangName } from "./Profiles";
import { wav16 } from "../wav";
import { wyomingAddress, wyomingAsrNames, wyomingConfig, wyomingSetting } from "../wyoming";
import { describeWyoming, webWyomingAvailable } from "../wyomingClient";
import { SetupActions, SetupHeader, type SetupStep } from "./SetupWizard";

const gap = (g: string) => ({ "--od-gap": g }) as React.CSSProperties;
const sheet = { ...gap("var(--s-5)"), textAlign: "left" } as React.CSSProperties;
/** The Tailscale phone: the desktop owns the Deepgram key, so no key sheet here. */
const isPhone = isCompanion && !isWeb;

const TTS = [
  { p: "system", bars: 1, color: "var(--orange)" },
  { p: "piper", bars: 2, color: "var(--gold)" },
  { p: "kokoro", bars: 3, color: "var(--green)" },
  { p: "elevenlabs", bars: 3, color: "var(--blue)" },
  { p: "local", bars: 3, color: "var(--purple)" },
] as const;
const ttsName = (p: TtsProvider) => `settings.tts${p[0].toUpperCase()}${p.slice(1)}`;
const HELLO: Record<string, string> = {
  ro: "Bună! Îmi pare bine să te cunosc. Ce mai faci?",
  nl: "Hallo! Leuk je te ontmoeten. Hoe gaat het vandaag met je?",
  en: "Hello! Nice to meet you. How are you today?", tr: "Merhaba! Tanıştığıma memnun oldum. Bugün nasılsın?",
  de: "Hallo! Schön, dich kennenzulernen. Wie geht es dir heute?", fr: "Bonjour ! Ravi de te rencontrer. Comment vas-tu aujourd'hui ?",
  es: "¡Hola! Encantado de conocerte. ¿Cómo estás hoy?", hu: "Szia! Örülök, hogy megismerhetlek. Hogy vagy ma?",
  ru: "Привет! Приятно познакомиться. Как ты сегодня?",
  it: "Ciao! Piacere di conoscerti. Come stai oggi?",
  pt: "Olá! Prazer em conhecer-te. Como estás hoje?",
  fa: "سلام! از آشنایی با شما خوشحالم. امروز حالتان چطور است؟",
};
const previewGreeting = (lang: string) => HELLO[rootLanguage(lang)] ?? HELLO.en;

/** Voice quality as signal bars: more bars, more natural. */
const Signal = ({ bars, color }: { bars: number; color: string }) => (
  <svg className="tts-signal" viewBox="0 0 20 20" aria-hidden="true" style={{ color }}>
    {[0, 1, 2].map((k) => <rect key={k} x={2 + k * 6} y={12 - k * 5} width="4" height={6 + k * 5} rx="1.5" fill="currentColor" opacity={k < bars ? 1 : 0.25} />)}
  </svg>
);

/** An info icon whose note shows on hover, focus or tap. */
export function InfoTip({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="voice-info">
      <button className="icon-btn" aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="info" /></button>
      <span className={`voice-tip${open ? " open" : ""}`} role="tooltip">{children}</span>
    </span>
  );
}

export function TtsRow() {
  const { t } = useTranslation();
  const { openSheet, course } = useApp();
  const langName = useLangName();
  const lang = course?.iso ?? "en";
  const [v, setV] = useState<TtsProvider>("system");
  useEffect(() => { ttsProvider().then(setV); }, []);
  const now = speakingWith(); // the last line spoke with another engine than the saved one (it fell back)
  return (
    <div className="od-row" style={gap("var(--s-4)")}>
      <span className="od-field od-fill"><b>{t("settings.tts")}</b><span className="muted small">{t(ttsName(v))}</span>
        {now && now !== v && <span className="small" style={{ color: "var(--orange)" }}>{t("voice.using", { name: t(`voice.engine.${now}`) })}</span>}
        {!ttsSpeaks(v, lang) && <span className="small" style={{ color: "var(--orange)" }}>{t("voice.notForLang", { lang: langName(lang) })}</span>}</span>
      <HelpButton topic="voice" />
      <button className="btn btn-ghost" onClick={() => openSheet(<TtsSheet initial={v} onChange={setV} />)}>{t("settings.change")}</button>
    </div>
  );
}

export function TtsSheet({ initial, onChange, setup }: { initial: TtsProvider; onChange: (v: TtsProvider) => void; setup?: SetupStep }) {
  const { t } = useTranslation();
  const { course, closeSheet, openSheet } = useApp();
  const langName = useLangName();
  const lang = course?.iso ?? "en";
  const [v, setV] = useState(initial);
  const [hasKey, setHasKey] = useState(false);
  const [hasLocal, setHasLocal] = useState(false); // a local server was set up once
  const [webRelay, setWebRelay] = useState(false);
  const [speed, setSpeed] = useState(1);
  const accents = ACCENTS[lang.slice(0, 2)];
  const [accent, setAccent] = useState<string | undefined>();
  useEffect(() => {
    getElevenKey().then((k) => setHasKey(!!k)).catch(() => {});
    getSetting("tts.local").then((x) => setHasLocal(!!x && (!isWeb || localSpeechConfig(x).protocol === "wyoming")));
    ttsSpeed().then(setSpeed);
    ttsAccent(lang).then(setAccent);
  }, []);
  useEffect(() => {
    if (!isWeb) return;
    let live = true;
    webWyomingAvailable("tts").then((enabled) => { if (live) setWebRelay(enabled); }).catch(() => {});
    return () => { live = false; };
  }, []);
  const pickSpeed = (x: number) => { setSpeed(x); setSetting("tts.speed", x === 1 ? null : String(x)); };
  const pickAccent = async (a: string) => {
    await setSetting(`tts.accent.${lang.slice(0, 2)}`, a);
    setAccent(a);
  };
  const back = () => openSheet(<TtsSheet initial={v} onChange={onChange} setup={setup} />);
  const configureLocal = () => openSheet(<LocalTtsSheet onSaved={() => { onChange("local"); openSheet(<TtsSheet initial="local" onChange={onChange} setup={setup} />); }} onCancel={back} />);
  // ElevenLabs needs its key first: without one, picking it opens the key sheet; the gear always opens it.
  const configure = () => openSheet(<ElevenSheet onSaved={() => { onChange("elevenlabs"); openSheet(<TtsSheet initial="elevenlabs" onChange={onChange} setup={setup} />); }}
    onCancel={back} />);
  const pick = async (next: TtsProvider) => {
    if (next === v) return;
    if (next === "elevenlabs" && !hasKey) return configure();
    if (next === "local" && !hasLocal) return configureLocal();
    await setSetting(TTS_KEY, next);
    setV(next); onChange(next);
  };
  const available = TTS.filter(({ p }) => !isCompanion || p === "system" || p === "piper" || (p === "local" && webRelay));
  return (
    <div className="od-stack" style={sheet}>
      <SetupHeader setup={setup} />
      <h3 className="od-center">{t("settings.tts")}</h3>
      <div className="od-stack" style={gap("var(--s-3)")} role="radiogroup" aria-label={t("settings.tts")}>
        {available.map(({ p, bars, color }) => (
          <div key={p} className={`voice-option${v === p ? " on" : ""}`}>
            <button role="radio" aria-checked={v === p} disabled={!ttsSpeaks(p, lang)} onClick={() => pick(p)}>
              <Signal bars={bars} color={color} />
              <span className="od-field od-fill"><b>{t(ttsName(p))}</b>
                <span className="muted small">{ttsSpeaks(p, lang) ? t(p === "local" && isWeb ? "settings.sttWyoming" : `voice.${p}Good`) : t("voice.notForLang", { lang: langName(lang) })}</span></span>
            </button>
            {p === "elevenlabs" && <button className="icon-btn" aria-label={t("voice.configure", { name: "ElevenLabs" })} onClick={configure}><Icon name="gear" /></button>}
            {p === "kokoro" && <InfoTip label={t("voice.about", { name: "Kokoro" })}>{t("voice.kokoroDesc")} {t("voice.englishOnly")}</InfoTip>}
            {p === "local" && <button className="icon-btn" aria-label={t("voice.configure", { name: t("settings.ttsLocal") })} onClick={configureLocal}><Icon name="gear" /></button>}
            {p === "elevenlabs" && <InfoTip label={t("voice.about", { name: "ElevenLabs" })}>{t("voice.elevenlabsDesc")}</InfoTip>}
            {p === "local" && <InfoTip label={t("voice.about", { name: t("settings.ttsLocal") })}>{t(isWeb ? "voice.webWyomingDesc" : "voice.localDesc")}</InfoTip>}
          </div>
        ))}
      </div>
      <label className="od-stack" style={gap("var(--s-2)")}>
        <span className="small"><b>{t("voice.speed")}</b> <span className="muted">{speed.toFixed(1)}×</span></span>
        <input type="range" min={SPEED.min} max={SPEED.max} step={0.1} value={speed} onChange={(e) => pickSpeed(Number(e.target.value))} />
      </label>
      {accents && (
        <div className="od-stack" style={gap("var(--s-3)")}>
          <span id="tts-accent" className="small"><b>{t("voice.accent")}</b></span>
          <div className="seg" role="radiogroup" aria-labelledby="tts-accent">
            {accents.map((a) => {
              const on = (accent ?? accents[0]) === a;
              return <button key={a} role="radio" aria-checked={on} className={`btn ${on ? "btn-blue" : "btn-ghost"}`} onClick={() => pickAccent(a)}>{t(`voice.accent_${a}`)}</button>;
            })}
          </div>
        </div>
      )}
      <div className="od-stack sheet-actions" style={gap("var(--s-3)")}>
        <button className="btn btn-blue btn-block" disabled={(isWeb && !available.some(({ p }) => p === v)) || !ttsSpeaks(v, lang)}
          onClick={() => openSheet(<AssignVoicesSheet provider={v} lang={lang} onBack={back} />)}>{t("voice.assignVoices")}</button>
        {setup ? <SetupActions setup={setup} />
          : <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.close")}</button>}
      </div>
    </div>
  );
}

type VoiceDownload = {
  voice: LocalSpeechVoice;
  info: NonNullable<Awaited<ReturnType<typeof voiceDownloadInfo>>>;
};

function withVoice(draft: VoiceAssignments, voice: Voice, selected: LocalSpeechVoice | null): VoiceAssignments {
  if (!voice.characterId) return { ...draft, [voice.gender === "f" ? "femaleVoice" : "maleVoice"]: selected };
  const characterVoices = { ...draft.characterVoices };
  if (selected) characterVoices[voice.characterId] = selected;
  else delete characterVoices[voice.characterId];
  return { ...draft, characterVoices };
}

function rowVoice(draft: VoiceAssignments | null, voice: Voice) {
  if (!draft) return null;
  if (voice.characterId) return characterVoice(draft, voice.characterId);
  return voice.gender === "f" ? draft.femaleVoice : draft.maleVoice;
}

function AssignVoicesSheet({ provider, lang, onBack }: { provider: TtsProvider; lang: string; onBack: () => void }) {
  const { t, i18n } = useTranslation();
  const { toast, tutors } = useApp();
  const langName = useLangName();
  const listId = useId();
  const [draft, setDraft] = useState<VoiceAssignments | null>(null);
  const saved = useRef<VoiceAssignments | null>(null);
  const [voices, setVoices] = useState<LocalSpeechVoice[]>([]);
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const [confirmation, setConfirmation] = useState<VoiceDownload | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const download = useTtsDownload();
  const active = useRef(false);
  const catalogRequest = useRef(0);
  const previewRequest = useRef(0);
  const consent = useRef<((answer: boolean) => void) | null>(null);
  const restoreFocus = useRef<string | null>(null);
  const previewSpeech = useRef<number | null>(null);
  const bundled = provider === "kokoro" || provider === "piper";
  const rows = [
    { key: "female", label: t("voice.localVoiceFemale"), voice: { gender: "f" } satisfies Voice },
    { key: "male", label: t("voice.localVoiceMale"), voice: { gender: "m" } satisfies Voice },
    ...castOf(tutors).map(({ id, ch }) => ({ key: id, label: ch.name, voice: characterSpeech(ch, id) })),
  ];

  const loadVoices = async (showEmpty = false) => {
    const request = ++catalogRequest.current;
    const current = () => active.current && request === catalogRequest.current;
    setCatalogBusy(true); setStatus("");
    try {
      const found = await discoverTtsVoices(provider, lang);
      if (current()) {
        setVoices(found);
        if (showEmpty && !found.length) setStatus(t("voice.localNoVoices"));
      }
    } catch (e) {
      if (current()) setStatus(String(e));
    } finally {
      if (current()) setCatalogBusy(false);
    }
  };
  useEffect(() => {
    let live = true;
    active.current = true;
    getVoiceAssignments(provider, lang).then((value) => { if (live) { saved.current = value; setDraft(value); } })
      .catch((e) => { if (live) setStatus(String(e)); });
    // An abandoned setup should not start a second catalog request on a dev remount.
    queueMicrotask(() => { if (live) void loadVoices(); });
    return () => {
      live = false;
      active.current = false;
      ++catalogRequest.current;
      ++previewRequest.current;
      consent.current?.(false);
      consent.current = null;
      if (previewSpeech.current === speechToken()) stopSpeaking();
    };
  }, [provider, lang]);
  useEffect(() => {
    if (locked || confirmation || !restoreFocus.current) return;
    document.getElementById(restoreFocus.current)?.focus();
    restoreFocus.current = null;
  }, [locked, confirmation]);

  const catalog = useMemo(() => {
    const byKey = new Map<string, string>();
    const byValue = new Map<string, LocalSpeechVoice>();
    voices.forEach((voice) => {
      const name = [voice.name, voice.program, voice.speaker].filter(Boolean).join(" · ");
      let value = name;
      for (let suffix = 2; byValue.has(value); suffix++) value = `${name} (${suffix})`;
      byKey.set(localSpeechVoiceKey(voice), value);
      byValue.set(value, voice);
    });
    return { byKey, byValue };
  }, [voices]);
  const genderLabel = (gender?: LocalSpeechVoice["gender"]) =>
    gender ? `[${t(gender === "f" ? "tutorManage.genderF" : "tutorManage.genderM")}]` : "";
  const voiceOptions = Array.from(catalog.byValue, ([id, option]) => <option key={id} value={id}>
    {[id, option.label !== id && option.label, genderLabel(option.gender)].filter(Boolean).join(" ")}
  </option>);

  const answer = (yes: boolean) => {
    setConfirmation(null);
    consent.current?.(yes);
    consent.current = null;
  };
  const confirmDownload = async (request: VoiceDownload, key: string) => {
    if (!active.current) return false;
    restoreFocus.current = `${listId}-${key}`;
    setConfirmation(request);
    const yes = await new Promise<boolean>((resolve) => { consent.current = resolve; });
    if (!yes || !active.current) return false;
    await prepareTtsVoice(provider, lang, request.voice);
    return active.current;
  };
  const readyVoice = async (key: string, selected: LocalSpeechVoice, previous?: LocalSpeechVoice | null) => {
    if (previous && localSpeechVoiceKey(previous) === localSpeechVoiceKey(selected)) return true;
    const info = await voiceDownloadInfo(provider, lang, selected);
    return active.current && (!info || await confirmDownload({ voice: selected, info }, key));
  };
  const preview = async (label: string, key: string, voice: Voice) => {
    if (!draft) return;
    const request = ++previewRequest.current;
    setPlaying(key); setStatus("");
    try {
      const current = readVoiceAssignments(draft);
      if (bundled) {
        setLocked(true);
        try {
          const required = await previewVoiceDownload(provider, lang, current, voice);
          if (!active.current || (required && !await confirmDownload(required, key))) return;
        } finally {
          if (active.current) setLocked(false);
        }
      }
      const sample = previewTtsVoice(provider, lang, previewGreeting(lang), current, voice);
      previewSpeech.current = speechToken();
      await sample;
    } catch (e) {
      if (active.current && request === previewRequest.current) {
        setStatus(t("voice.previewFailed", { name: label, error: e instanceof Error ? e.message : String(e) }));
      }
    } finally {
      if (active.current && request === previewRequest.current) setPlaying(null);
    }
  };
  const edit = async (apply: (current: VoiceAssignments) => Promise<void>, errorMessage: (error: unknown) => string = String) => {
    if (!draft) return;
    setLocked(true); setStatus("");
    try {
      await apply(draft);
    } catch (e) {
      if (active.current) setStatus(errorMessage(e));
    } finally {
      if (active.current) setLocked(false);
    }
  };
  const save = () => edit(async (draft) => {
    const current = readVoiceAssignments(draft);
    if (bundled) for (const { key, voice } of rows) {
      const selected = rowVoice(current, voice);
      if (selected && !await readyVoice(key, selected, rowVoice(saved.current, voice))) return;
    }
    if (!active.current) return;
    await saveVoiceAssignments(provider, lang, current);
    if (!active.current) return;
    toast(t("voice.saved"));
    onBack();
  });
  const choose = (selected: LocalSpeechVoice, voice: Voice, key: string) => edit(async (draft) => {
    if ((!bundled || await readyVoice(key, selected, rowVoice(draft, voice))) && active.current) {
      setDraft(withVoice(draft, voice, selected));
    }
  }, (e) => t("voice.loadFailed", { name: selected.name, error: String(e) }));
  const row = (key: string, label: string, voice: Voice) => {
    const selected = rowVoice(draft, voice);
    const value = selected ? catalog.byKey.get(localSpeechVoiceKey(selected)) ?? selected.name : "";
    const browseLabel = t("voice.browseVoicesFor", { name: label });
    const fieldId = `${listId}-${key}`;
    const gender = genderLabel(catalog.byValue.get(value)?.gender);
    return <div key={key} className="od-row" style={gap("var(--s-3)")}>
      <div className="od-field od-fill">
        <label htmlFor={fieldId}><b>{label}</b></label>
        <div className="od-row" style={gap("var(--s-2)")}>
          <input id={fieldId} className="input od-fill" spellCheck={false} disabled={locked || !draft}
            aria-describedby={gender ? `${fieldId}-gender` : undefined}
            value={value} onChange={(e) => {
              const text = e.target.value;
              setStatus("");
              setDraft((current) => current && withVoice(current, voice, text ? catalog.byValue.get(text) ?? { name: text } : null));
            }} />
          {gender && <span id={`${fieldId}-gender`} className="muted small">{gender}</span>}
        </div>
      </div>
      <select className="select" style={{ width: "4rem" }} aria-label={browseLabel} title={browseLabel}
        disabled={locked || catalogBusy || !draft || !catalog.byValue.size}
        value={catalog.byValue.has(value) ? value : ""} onChange={(e) => {
          const choice = catalog.byValue.get(e.target.value);
          if (choice) void choose(choice, voice, key);
        }}>
        <option value="" disabled>{t("voice.chooseVoice")}</option>
        {voiceOptions}
      </select>
      <button className="icon-btn" aria-label={t("voice.previewVoice", { name: label })} aria-busy={playing === key}
        disabled={locked || !draft || playing === key} onClick={() => preview(label, key, voice)}><Icon name="chat" /></button>
    </div>;
  };

  if (confirmation) {
    const { voice, info } = confirmation;
    const titleId = `${listId}-download`;
    const megabytes = info.bytes !== null && info.bytes >= 1_000_000;
    const size = info.bytes === null ? t("voice.downloadSizeUnknown") : new Intl.NumberFormat(i18n.resolvedLanguage, {
      style: "unit", unit: megabytes ? "megabyte" : "kilobyte", maximumFractionDigits: 1,
    }).format(info.bytes / (megabytes ? 1_000_000 : 1_000));
    return <div className="od-stack" style={sheet} onKeyDown={(e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); answer(false); }
    }}>
      <h3 id={titleId} className="od-center">{t("voice.downloadConfirm", {
        name: voice.name, size: info.approximate && info.bytes !== null ? t("voice.downloadSizeApprox", { size }) : size,
      })}</h3>
      <div className="od-row sheet-actions" style={gap("var(--s-3)")}>
        <button className="btn btn-ghost" aria-describedby={titleId} onClick={() => answer(false)} autoFocus>{t("voice.downloadNo")}</button>
        <button className="btn btn-primary od-fill" aria-describedby={titleId} onClick={() => answer(true)}>{t("voice.downloadYes")}</button>
      </div>
    </div>;
  }
  return <div className="od-stack" style={sheet}>
    <h3 className="od-center">{t("voice.voicesForLanguage", { lang: langName(lang) })}</h3>
    <div className="od-row" style={gap("var(--s-3)")}>
      <p className="small muted od-fill">{t("voice.localVoiceHint")}</p>
      <button className="btn btn-ghost" aria-busy={catalogBusy} disabled={catalogBusy || locked}
        onClick={() => loadVoices(true)}>{t("voice.localLoadVoices")}</button>
    </div>
    {rows.slice(0, 2).map(({ key, label, voice }) => row(key, label, voice))}
    <p className="small muted">{t("voice.localVoiceAssignments")}</p>
    {rows.slice(2).map(({ key, label, voice }) => row(key, label, voice))}
    {bundled && download !== null && (
      <div className="od-stack" style={gap("var(--s-3)")} role="status">
        <div className="progress-track"><div className="progress-fill green" style={{ width: `${Math.round(download * 100)}%` }} /></div>
        <span className="muted small">{t("voice.downloading", { pct: Math.round(download * 100) })}</span>
      </div>
    )}
    {status && <p className="small" role="status" style={{ overflowWrap: "anywhere" }}>{status}</p>}
    <div className="od-row sheet-actions" style={gap("var(--s-3)")}>
      <button className="btn btn-ghost" onClick={onBack}>{t("sheet.cancel")}</button>
      <button className="btn btn-primary od-fill" disabled={locked || !draft} onClick={save}>{t("ai.save")}</button>
    </div>
  </div>;
}

const speechProtocolLabel = (p: CustomSttProtocol) => p === "wyoming" ? "settings.sttWyoming" : "voice.localOpenAiProtocol";

function SpeechProtocolField({ value, disabled, onChange }: {
  value: CustomSttProtocol; disabled: boolean; onChange: (protocol: CustomSttProtocol) => void;
}) {
  const { t } = useTranslation();
  return <label className="od-field"><b>{t("voice.localProtocol")}</b>
    <select className="input" value={value} disabled={disabled}
      onChange={(e) => onChange(e.target.value === "wyoming" ? "wyoming" : "openai")}>
      {(["openai", "wyoming"] as const).map((p) => <option key={p} value={p}>{t(speechProtocolLabel(p))}</option>)}
    </select>
  </label>;
}

/** Shared actions for speech connections. */
function ConnectionActions({ status, disabled, onTest, onSave, onCancel }: {
  status: { ok: boolean; msg: string } | null; disabled: boolean; onTest: () => void; onSave: () => void; onCancel: () => void;
}) {
  const { t } = useTranslation();
  return <>
    {status && <p className="small" role="status" style={{ color: status.ok ? "var(--green)" : "var(--red)", overflowWrap: "anywhere" }}>{status.msg}</p>}
    <div className="od-stack sheet-actions" style={gap("var(--s-3)")}>
      <div className="od-row" style={gap("var(--s-3)")}>
        <button className="btn btn-ghost" disabled={disabled} onClick={onTest}>{t("ai.test")}</button>
        <button className="btn btn-primary od-fill" disabled={disabled} onClick={onSave}>{t("ai.save")}</button>
      </div>
      <button className="btn btn-ghost btn-block" onClick={onCancel}>{t("sheet.cancel")}</button>
    </div>
  </>;
}

function useSpeechConnection(onSaved: () => void) {
  const { t } = useTranslation();
  const { toast } = useApp();
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const run = async (operation: () => Promise<void>, failed: (error: unknown) => string) => {
    setBusy(true);
    try {
      await operation();
    } catch (e) {
      if (active.current) setStatus({ ok: false, msg: failed(e) });
    } finally {
      if (active.current) setBusy(false);
    }
  };
  const test = (probe: () => Promise<string | void>, onFailure?: () => void) => {
    setStatus(null);
    return run(async () => {
      const issue = await probe();
      if (active.current) setStatus(issue ? { ok: false, msg: issue } : { ok: true, msg: t("voice.connected") });
    }, (e) => {
      onFailure?.();
      return `${t("ai.connectFailed")}: ${e instanceof Error ? e.message : String(e)}`;
    });
  };
  const save = (persist: () => Promise<void>, failed: (error: unknown) => string = String) => run(async () => {
    await persist();
    if (!active.current) return;
    toast(t("voice.saved"));
    onSaved();
  }, failed);
  return { active, busy, status, setStatus, run, test, save };
}

function ElevenSheet({ onSaved, onCancel }: { onSaved: () => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const { course } = useApp();
  const lang = course?.iso ?? "en";
  const [key, setKey] = useState("");
  const [keyError, setKeyError] = useState("");
  const { status, setStatus, busy, test, save } = useSpeechConnection(onSaved);
  const keyEdited = useRef(false);
  useEffect(() => {
    let live = true;
    getElevenKey().then((k) => { if (live && !keyEdited.current) setKey(k ?? ""); })
      .catch((e) => { if (live) setKeyError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, []);
  const saveKey = () => {
    const value = key.trim();
    if (!value) return;
    return save(async () => {
      if (keyEdited.current) await setElevenKey(value);
      await setSetting(TTS_KEY, "elevenlabs");
    });
  };
  const feedback = status ?? (keyError ? { ok: false, msg: keyError } : null);
  return (
    <div className="od-stack" style={sheet}>
      <h3 className="od-center">{t("settings.ttsElevenlabs")}</h3>
      <p className="small">{t("voice.elevenlabsDesc")}</p>
      <label className="od-field"><b>{t("voice.elevenKey")}</b><span className="muted small">{t("ai.apiKeyDesc")}</span>
        <input className="input" type="password" autoComplete="off" spellCheck={false} value={key} disabled={busy} onChange={(e) => {
          keyEdited.current = true; setKey(e.target.value); setStatus(null);
        }} />
      </label>
      <ConnectionActions status={feedback} disabled={busy || !key.trim()} onCancel={onCancel}
        onTest={() => test(() => testElevenSpeech(previewGreeting(lang), lang, key.trim(), ELEVEN_VOICES.f))} onSave={saveKey} />
    </div>
  );
}

function LocalTtsSheet({ onSaved, onCancel }: { onSaved: () => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const { course } = useApp();
  const lang = course?.iso ?? "en";
  type Protocol = LocalSpeechConfig["protocol"];
  const [protocol, setProtocol] = useState<Protocol>(isWeb ? "wyoming" : "openai");
  const [connections, setConnections] = useState<Partial<Record<Protocol, {
    original: LocalSpeechConfig; draft: LocalSpeechConfig;
  }>>>({});
  const { active, status, setStatus, busy, run, test, save } = useSpeechConnection(onSaved);
  const load = (original: LocalSpeechConfig) => {
    const { protocol } = original;
    setConnections((connections) => ({ ...connections, [protocol]: { original, draft: original } }));
    setProtocol(protocol);
  };
  useEffect(() => {
    let live = true;
    localTts(isWeb ? "wyoming" : undefined).then((saved) => {
      if (live) load(isWeb ? { ...saved, baseURL: "", model: "" } : saved);
    }).catch((e) => { if (live) setStatus({ ok: false, msg: String(e) }); });
    return () => { live = false; };
  }, []);

  const current = connections[protocol];
  const c = current?.draft ?? LOCAL_SPEECH_DEFAULTS;
  const locked = busy || !current;
  const valid = (cfg: LocalSpeechConfig) => isWeb ? cfg.protocol === "wyoming"
    : !!localSpeechEndpoint(cfg) && (cfg.protocol === "wyoming" || !!cfg.model.trim());
  const update = (change: Partial<LocalSpeechConfig>) => {
    if (!current) return;
    setConnections({ ...connections, [protocol]: { ...current, draft: { ...c, ...change } } });
    setStatus(null);
  };
  const changeProtocol = (next: Protocol) => {
    setStatus(null);
    if (connections[next]) return setProtocol(next);
    return run(async () => {
      const saved = await localTts(next);
      if (active.current) load(saved);
    }, String);
  };
  // An unchanged connection still owns its old defaults. Voice IDs from another server or protocol need a fresh assignment.
  const connection = (cfg: LocalSpeechConfig): LocalSpeechConfig => {
    const original = connections[cfg.protocol]?.original;
    const voices = original && localSpeechEndpoint(cfg) === localSpeechEndpoint(original)
      ? original : { femaleVoice: null, maleVoice: null, characterVoices: {}, useAllVoices: false };
    return { ...voices, baseURL: cfg.baseURL.trim(), protocol: cfg.protocol, model: cfg.model.trim() };
  };
  const saveConnection = () => save(async () => {
    const other = connections[protocol === "openai" ? "wyoming" : "openai"];
    const edited = other && (other.draft.baseURL.trim() !== other.original.baseURL.trim() || other.draft.model.trim() !== other.original.model.trim());
    const alternate = edited && valid(other.draft) ? connection(other.draft) : undefined;
    await saveLocalTts(connection(c), alternate);
    await setSetting(TTS_KEY, "local");
  });

  return (
    <div className="od-stack" style={sheet}>
      <h3 className="od-center">{t("settings.ttsLocal")}</h3>
      <p className="small">{t(isWeb ? "voice.webWyomingDesc" : "voice.localDesc")}</p>
      {isTauri && <SpeechProtocolField value={protocol} disabled={locked} onChange={changeProtocol} />}
      {!isWeb && c.protocol === "wyoming" && <p className="small muted">{t("voice.wyomingDesc")}</p>}
      {!isWeb && <label className="od-field"><b>{t("voice.localUrl")}</b>
        <input className="input" spellCheck={false} disabled={locked} value={c.baseURL}
          placeholder={c.protocol === "wyoming" ? "localhost:10200" : LOCAL_SPEECH_DEFAULTS.baseURL}
          onChange={(e) => update({ baseURL: e.target.value })} />
      </label>}
      {!isWeb && c.protocol === "openai" && <label className="od-field"><b>{t("voice.localModel")}</b>
        <input className="input" spellCheck={false} disabled={locked} value={c.model} placeholder={LOCAL_SPEECH_DEFAULTS.model}
          onChange={(e) => update({ model: e.target.value })} />
      </label>}
      <ConnectionActions status={status} disabled={locked || !valid(c)} onCancel={onCancel}
        onTest={() => test(() => testLocalSpeech(lang, previewGreeting(lang), connection(c)))} onSave={saveConnection} />
    </div>
  );
}

export function SttRow() {
  const { t } = useTranslation();
  const { openSheet, course } = useApp();
  const langName = useLangName();
  const [v, setV] = useState<SttProvider>("whisper");
  const [model, setModel] = useState<WhisperModel | null>(null);
  useEffect(() => { sttProvider().then(setV); if (isTauri) whisperModels().then(([c]) => setModel(c)).catch(() => {}); }, []);
  const better = course && WHISPER_FOR[course.iso];
  return (
    <div className="od-row" style={gap("var(--s-4)")}>
      <span className="od-field od-fill"><b>{t("settings.stt")}</b><span className="muted small">{t(sttName(v))}</span>
        {v === "whisper" && better && model && model !== better &&
          <span className="small" style={{ color: "var(--orange)" }}>{t("voice.whisperFor", { lang: langName(course.iso), name: t(`voice.whisper${cap(better)}`) })}</span>}</span>
      <HelpButton topic="mic" />
      <button className="btn btn-ghost" onClick={() => openSheet(<SttSheet initial={v} onChange={setV} />)}>{t("settings.change")}</button>
    </div>
  );
}

const STT = [
  { p: "whisper", icon: "lock", color: "var(--green)" },
  { p: "deepgram", icon: "bolt", color: "var(--blue)" },
  { p: "custom", icon: "spark", color: "var(--purple)" },
] as const;
const sttName = (p: SttProvider) => `settings.stt${cap(p)}`;
const sttDesc = (p: SttProvider) => `voice.${p}Desc`;

function openAiSttReady(c: CustomStt) {
  try {
    const url = new URL(transcribeUrl(c.baseURL));
    return !!c.model.trim() && (url.protocol === "https:" || url.protocol === "http:") &&
      url.pathname.endsWith("/v1/audio/transcriptions");
  } catch { return false; }
}

// Picking saves. Deepgram and a custom recognizer need their settings first: without them, picking opens the sheet;
// with them, the gear edits it.
export function SttSheet({ initial, onChange, setup }: { initial: SttProvider; onChange: (v: SttProvider) => void; setup?: SetupStep }) {
  const { t } = useTranslation();
  const { toast, openSheet, closeSheet } = useApp();
  const [v, setV] = useState(initial);
  const [hasKey, setHasKey] = useState(false);
  const [custom, setCustom] = useState<{ protocol: CustomSttProtocol | null; webRelay: boolean }>();
  useEffect(() => {
    if (isPhone) return;
    let live = true;
    getDeepgramKey().then((k) => { if (live) setHasKey(!!k); }).catch(() => {});
    Promise.all([customSttProtocol(), isWeb ? webWyomingAvailable("stt").catch(() => false) : false]).then(async ([saved, webRelay]) => {
      const protocol = isWeb && !webRelay ? "openai" : saved;
      const ready = protocol === "wyoming"
        ? webRelay || !!wyomingConfig(await getSetting(wyomingSetting("stt"))).address
        : openAiSttReady(await customStt());
      if (live) setCustom({ protocol: ready ? protocol : null, webRelay });
    }).catch(() => { if (live) setCustom({ protocol: null, webRelay: false }); });
    return () => { live = false; };
  }, []);
  const back = () => openSheet(<SttSheet initial={v} onChange={onChange} setup={setup} />);
  const configure = () => openSheet(<DeepgramSheet onSaved={() => { onChange("deepgram"); openSheet(<SttSheet initial="deepgram" onChange={onChange} setup={setup} />); }} onCancel={back} />);
  const configureCustom = () => openSheet(<CustomSttSheet webRelay={custom?.webRelay ?? false}
    onSaved={() => { onChange("custom"); openSheet(<SttSheet initial="custom" onChange={onChange} setup={setup} />); }} onCancel={back} />);
  const pick = async (next: SttProvider) => {
    if (next === v) return;
    if (next === "deepgram" && !hasKey) {
      if (!isPhone) return configure();
      toast(t("voice.deepgramOnComputer")); // the key lives on the computer; never ask for it here
    }
    if (next === "custom") {
      if (custom?.protocol) await selectCustomStt(custom.protocol);
      else if (isPhone) await selectCustomStt("openai");
      else return configureCustom();
    } else await selectSttProvider(next);
    resetSttReady();
    setV(next); onChange(next);
    toast(t("voice.saved"));
  };
  return (
    <div className="od-stack" style={sheet}>
      <SetupHeader setup={setup} />
      <h3 className="od-center">{t("settings.stt")}</h3>
      <div className="od-stack" style={gap("var(--s-3)")} role="radiogroup" aria-label={t("settings.stt")}>
        {STT.map(({ p, icon, color }) => (
          <div key={p} className={`voice-option${v === p ? " on" : ""}`}>
            <button role="radio" aria-checked={v === p} disabled={p === "custom" && !isPhone && !custom} onClick={() => pick(p)}>
              <span className="voice-icon" style={{ color }}><Icon name={icon} /></span>
              <span className="od-field od-fill"><b>{t(sttName(p))}</b><span className="muted small">{t(
                p === "custom" && custom?.protocol ? speechProtocolLabel(custom.protocol)
                  : p === "custom" && (isTauri || custom?.webRelay) ? "voice.customProtocols" : `voice.${p}Good`,
              )}</span></span>
            </button>
            {p === "deepgram" && hasKey && <button className="icon-btn" aria-label={t("voice.configure", { name: "Deepgram" })} onClick={configure}><Icon name="gear" /></button>}
            {p === "custom" && !isPhone && <button className="icon-btn" disabled={isWeb && !custom} aria-label={t("voice.configure", { name: t("settings.sttCustom") })} onClick={configureCustom}><Icon name="gear" /></button>}
            {p === "whisper" && !isWeb && <button className="icon-btn" aria-label={t("voice.configure", { name: "Whisper" })} onClick={() => openSheet(<WhisperSheet onBack={back} />)}><Icon name="gear" /></button>}
            <InfoTip label={t("voice.about", { name: t(sttName(p)) })}>{t(p === "custom" && (isTauri || custom?.webRelay) ? "voice.customProtocols" : sttDesc(p))}</InfoTip>
          </div>
        ))}
      </div>
      <div className="od-stack sheet-actions" style={gap("var(--s-3)")}>
        <button className="btn btn-blue btn-block" onClick={() => openSheet(<SttTrySheet provider={v} onBack={back} />)}><Icon name="mic" /> {t("voice.try")}</button>
        {setup ? <SetupActions setup={setup} />
          : <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.cancel")}</button>}
      </div>
    </div>
  );
}

const WHISPER: WhisperModel[] = ["base", "small", "turbo", "large"];
const cap = (x: string) => x[0].toUpperCase() + x.slice(1);
// Course languages the bundled base model hears poorly. Hungarian course sentences (macOS voice) passed the speech
// check 6/18 with base, 8/18 with small and 15/18 with turbo. ponytail: add a language once it is measured.
const WHISPER_FOR: Record<string, WhisperModel> = { hu: "turbo" };

/** Whisper model: the bundled one or a bigger download. Picking one downloads it if needed, then uses it. */
function WhisperSheet({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation();
  const { toast, course } = useApp();
  const langName = useLangName();
  const better = course && WHISPER_FOR[course.iso];
  const [cur, setCur] = useState<WhisperModel>("base");
  const [have, setHave] = useState<WhisperModel[]>([]);
  const [busy, setBusy] = useState<{ m: WhisperModel; pct: number } | null>(null);
  const [err, setErr] = useState("");
  const [ask, setAsk] = useState<WhisperModel | null>(null); // delete asked, waiting for the second tap
  useEffect(() => {
    if (!isTauri) return setErr(t("voice.whisperMissing")); // browser preview: no models to manage
    whisperModels().then(([c, h]) => { setCur(c); setHave(h); }).catch((e) => setErr(String(e)));
  }, []);
  const pick = async (m: WhisperModel) => {
    if (busy || m === cur) return;
    setErr("");
    try {
      if (m !== "base" && !have.includes(m)) {
        setBusy({ m, pct: 0 });
        await downloadWhisper(m, (pct) => setBusy({ m, pct }));
        setHave((h) => [...h, m]);
      }
      await pickWhisper(m);
      setCur(m);
      toast(t("voice.saved"));
    } catch (e) { setErr(String(e)); } // Tauri invoke rejects with strings
    finally { setBusy(null); }
  };
  const remove = async (m: WhisperModel) => {
    if (busy) return;
    setErr(""); setAsk(null);
    try {
      await removeWhisper(m);
      setHave((h) => h.filter((x) => x !== m));
      if (cur === m) setCur("base");
      toast(t("voice.whisperRemoved"));
    } catch (e) { setErr(String(e)); }
  };
  return (
    <div className="od-stack" style={sheet}>
      <h3 className="od-center">{t("voice.whisperModel")}</h3>
      <p className="small">{t("voice.whisperModelDesc")}</p>
      {better && cur !== better && <p className="small" style={{ color: "var(--orange)" }}>{t("voice.whisperFor", { lang: langName(course.iso), name: t(`voice.whisper${cap(better)}`) })}</p>}
      <div className="od-stack" style={gap("var(--s-3)")} role="radiogroup" aria-label={t("voice.whisperModel")}>
        {WHISPER.map((m, i) => (
          <Fragment key={m}>
            <div className={`voice-option${cur === m ? " on" : ""}`}>
              <button role="radio" aria-checked={cur === m} disabled={!!busy || !isTauri} onClick={() => pick(m)}>
                <Signal bars={i + 1} color="var(--green)" />
                <span className="od-field od-fill"><b>{t(`voice.whisper${cap(m)}`)}</b><span className="muted small">{t(`voice.whisper${cap(m)}Good`)}</span></span>
              </button>
              {have.includes(m) && <button className="icon-btn" aria-label={t("voice.whisperRemove", { name: t(`voice.whisper${cap(m)}`) })} disabled={!!busy} onClick={() => setAsk(ask === m ? null : m)}><Icon name="trash" /></button>}
            </div>
            {ask === m && (
              <div className="od-row" style={gap("var(--s-3)")} role="alert">
                <span className="small od-fill">{t("voice.whisperRemoveAsk", { name: t(`voice.whisper${cap(m)}`) })}</span>
                <button className="btn btn-ghost" onClick={() => setAsk(null)}>{t("sheet.cancel")}</button>
                <button className="btn btn-danger" onClick={() => remove(m)}>{t("profiles.delete")}</button>
              </div>
            )}
          </Fragment>
        ))}
      </div>
      {busy && (
        <div className="od-stack" style={gap("var(--s-3)")} role="status">
          <div className="progress-track"><div className="progress-fill green" style={{ width: `${Math.round(busy.pct * 100)}%` }} /></div>
          <span className="muted small">{t("voice.downloading", { pct: Math.round(busy.pct * 100) })}</span>
        </div>
      )}
      {err && <p className="small" role="status" style={{ color: "var(--red)", overflowWrap: "anywhere" }}>{err}</p>}
      <button className="btn btn-ghost btn-block" disabled={!!busy} onClick={onBack}>{t("voice.back")}</button>
    </div>
  );
}

/** Tries the saved recognizer: listens until the sheet closes and lists each utterance it heard. */
function SttTrySheet({ provider, onBack }: { provider: SttProvider; onBack: () => void }) {
  const { t } = useTranslation();
  const { course } = useApp();
  const lang = course?.iso ?? "en";
  const [heard, setHeard] = useState<string[]>([]);
  const [level, setLevel] = useState(0);
  const [speaking, setSpeaking] = useState(false);
  const [err, setErr] = useState("");
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let mic: Listener | undefined, gone = false;
    (async () => {
      // No recognizer still opens the mic, so the level bar shows the mic itself works.
      if (!(await sttReady())) setErr(t(provider === "deepgram" ? "voice.noKey" : provider === "custom" ? "voice.customMissing" : "voice.whisperMissing"));
      const l = await listen(lang, {
        level: setLevel,
        speech: () => setSpeaking(true),
        utterance: (x) => { setSpeaking(false); if (!isNoise(x)) setHeard((h) => [...h, x]); },
        error: (e) => { setSpeaking(false); setErr(e.message === NO_DEEPGRAM_KEY ? t("voice.deepgramOnComputer") : e.message); },
      });
      if (gone) l.stop(); else mic = l;
    })().catch((e) => setErr(e instanceof DOMException ? t("voice.micBlocked", { error: e.message }) : (e as Error).message)); // DOMException: getUserMedia
    return () => { gone = true; mic?.stop(); };
  }, [lang, provider]);
  useEffect(() => { list.current?.scrollTo(0, list.current.scrollHeight); }, [heard]);
  return (
    <div className="od-stack" style={sheet}>
      <h3 className="od-center">{t("voice.tryTitle", { name: t(sttName(provider)) })}</h3>
      <div className="od-row" style={gap("var(--s-4)")} role="status">
        <span className="voice-icon" style={{ color: err ? "var(--text-faint)" : "var(--red)" }}><Icon name="mic" /></span>
        <div className="progress-track od-fill"><div className="progress-fill green" style={{ width: `${Math.min(100, Math.round(level * 800))}%`, transition: "none" }} /></div>
      </div>
      <span className="muted small">{t(speaking ? "voice.hearing" : "voice.tryHint")}</span>
      <div ref={list} className="stt-heard">
        {heard.length ? heard.map((x, i) => <p key={i}>{x}</p>) : <p className="muted small">{t("voice.nothingYet")}</p>}
      </div>
      {err && <p className="small" role="status" style={{ color: "var(--red)", overflowWrap: "anywhere" }}>{err}</p>}
      <button className="btn btn-ghost btn-block" onClick={onBack}>{t("voice.back")}</button>
    </div>
  );
}

/** A custom recognizer with separate connection settings for each protocol. */
function CustomSttSheet({ webRelay, onSaved, onCancel }: { webRelay: boolean; onSaved: () => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const { course } = useApp();
  const lang = course?.iso ?? "en";
  const setting = wyomingSetting("stt");
  const listId = useId();
  const [protocol, setProtocol] = useState<CustomSttProtocol | null>(null);
  const [http, setHttp] = useState(CUSTOM_STT);
  const [wyoming, setWyoming] = useState({ address: "", name: "" });
  const [key, setKey] = useState<string | null>(null);
  const [names, setNames] = useState<string[]>([]);
  const { active, status, setStatus, busy, test, save } = useSpeechConnection(onSaved);

  useEffect(() => {
    let live = true;
    Promise.all([customSttProtocol(), customStt(), isTauri || webRelay ? getSetting(setting) : null])
      .then(([savedProtocol, savedHttp, savedWyoming]) => {
        if (!live) return;
        setHttp(savedHttp);
        setWyoming(wyomingConfig(savedWyoming));
        setProtocol(isTauri || webRelay ? savedProtocol : "openai");
      })
      .catch((e) => { if (live) setStatus({ ok: false, msg: String(e) }); });
    return () => { live = false; };
  }, [setting, webRelay]);
  useEffect(() => {
    if (protocol !== "openai" || key !== null) return;
    let live = true;
    getCustomSttKey().then((saved) => { if (live) setKey(saved ?? ""); })
      .catch((e) => { if (live) setStatus({ ok: false, msg: String(e) }); });
    return () => { live = false; };
  }, [protocol, key]);

  const cfg = { baseURL: http.baseURL.trim(), model: http.model.trim() };
  const address = webRelay ? undefined : wyomingAddress(wyoming.address) ?? undefined;
  const name = wyoming.name.trim();
  const locked = busy || protocol === null;
  const ready = protocol === "wyoming" ? webRelay || !!address : key !== null && openAiSttReady(cfg);

  const testConnection = () => {
    if (locked || !ready) return;
    if (protocol === "wyoming") return test(async () => {
      const choices = wyomingAsrNames(await describeWyoming("stt", address));
      if (!active.current) return;
      setNames(choices);
      if (!choices.length) return t("voice.wyomingUnavailable");
      if (name && !choices.includes(name)) return t("voice.wyomingUnknownName");
    }, () => setNames([]));
    if (key !== null) return test(async () => {
      // Pass even a blank draft so the connection test does not reuse the old stored key.
      await customTranscribe(wav16(new Float32Array(8000)), lang, cfg, key.trim()); // 0.5 s of silence
    });
  };
  const saveConnection = () => {
    if (locked || !protocol || !ready) return;
    setStatus(null);
    return save(async () => {
      if (protocol === "wyoming") await setSetting(setting, JSON.stringify({ address: address ?? "", name }));
      else {
        await saveCustomStt(cfg);
        await setCustomSttKey(key?.trim() || null);
      }
      await selectCustomStt(protocol);
      resetSttReady();
    });
  };
  const field = (k: keyof CustomStt, label: string, placeholder: string) => (
    <label className="od-field"><b>{label}</b>
      <input className="input" spellCheck={false} disabled={locked} value={http[k]} placeholder={placeholder}
        onChange={(e) => { setHttp({ ...http, [k]: e.target.value }); setStatus(null); }} />
    </label>
  );

  return (
    <div className="od-stack" style={sheet}>
      <h3 className="od-center">{t("settings.sttCustom")}</h3>
      {(isTauri || webRelay) && <SpeechProtocolField value={protocol ?? "openai"} disabled={locked}
        onChange={(value) => { setProtocol(value); setStatus(null); }} />}
      {protocol === "wyoming" ? <>
        <p className="small">{t(webRelay ? "voice.webWyomingDesc" : "voice.wyomingDesc")}</p>
        {!webRelay && <label className="od-field"><b>{t("ai.baseURL")}</b>
          <span className="muted small">{t("voice.wyomingAddressHint")}</span>
          <input className="input" spellCheck={false} disabled={locked} placeholder="localhost:10300"
            value={wyoming.address} onChange={(e) => {
              setWyoming({ ...wyoming, address: e.target.value }); setNames([]); setStatus(null);
            }} />
        </label>}
        <label className="od-field"><b>{t("voice.customModel")}</b>
          <span className="muted small">{t("voice.wyomingNameHint")}</span>
          <input className="input" spellCheck={false} disabled={locked} list={listId}
            value={wyoming.name} onChange={(e) => { setWyoming({ ...wyoming, name: e.target.value }); setStatus(null); }} />
          <datalist id={listId}>{names.map((name) => <option key={name} value={name} />)}</datalist>
        </label>
      </> : protocol === "openai" && <>
        <p className="small">{t("voice.customDesc")}</p>
        {field("baseURL", t("voice.customUrl"), "https://api.openai.com/v1")}
        {field("model", t("voice.customModel"), CUSTOM_STT.model)}
        <label className="od-field"><b>{t("voice.customKey")}</b>{isTauri && <span className="muted small">{t("voice.customKeyHint")}</span>}
          <input className="input" type="password" autoComplete="off" spellCheck={false} disabled={locked} value={key ?? ""}
            onChange={(e) => { setKey(e.target.value); setStatus(null); }} />
        </label>
      </>}
      <ConnectionActions status={status} disabled={locked || !ready} onTest={testConnection} onSave={saveConnection} onCancel={onCancel} />
    </div>
  );
}

/** The Deepgram key: test it, then save it and switch speech recognition to Deepgram. */
function DeepgramSheet({ onSaved, onCancel }: { onSaved: () => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const [key, setKey] = useState("");
  const { status, busy, test, save } = useSpeechConnection(onSaved);
  useEffect(() => { getDeepgramKey().then((k) => setKey(k ?? "")).catch(() => {}); }, []);

  const testKey = () => test(async () => {
    await deepgramTranscribe(wav16(new Float32Array(8000)), "en", key.trim()); // 0.5 s of silence
  });
  const saveKey = () => save(async () => {
    await setDeepgramKey(key.trim());
    await selectSttProvider("deepgram");
    resetSttReady();
  }, (error) => {
    const msg = error instanceof Error ? error.message : String(error);
    return msg === NO_DEEPGRAM_KEY ? t("voice.deepgramOnComputer") : msg;
  });
  return (
    <div className="od-stack" style={sheet}>
      <h3 className="od-center">{t("settings.sttDeepgram")}</h3>
      <p className="small">{t("voice.deepgramDesc")}</p>
      <label className="od-field"><b>{t("voice.deepgramKey")}</b><span className="muted small">{t("ai.apiKeyDesc")}</span>
        <input className="input" type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />
      </label>
      <ConnectionActions status={status} disabled={busy || !key.trim()} onTest={testKey} onSave={saveKey} onCancel={onCancel} />
    </div>
  );
}
