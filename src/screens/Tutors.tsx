// Custom tutor management (#167 M4): write, edit, import and delete the tutors that sit beside the built-in cast.
// Opened from Roleplay; every change goes through db + store.reloadTutors so the pickers see it at once.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../icons";
import { useApp } from "../store";
import * as db from "../db";
import { openLink } from "../Help";
import { log } from "../devlog";
import { loadKokoro, sayWithKokoro } from "../tts";
import { Face, type FaceState } from "../face/Face";
import {
  KOKORO_VOICES, TUTOR_AVATAR_MAX, TUTOR_NAME_MAX, TUTOR_PERSONA_MAX, TUTOR_SCENE_MAX, TUTOR_TOPIC_GOAL_MAX, TUTOR_TOPICS_MAX,
  TUTOR_FORMAT, isTutorBundle, parseTutorAny, toCharacter, tutorFileName, tutorPackageOf, tutorSlug, TUTOR_FACE,
  type CustomTutor, type TutorImport, type TutorOrigin,
} from "../tutors";
import { TUTOR_PACKAGE_MAX, isSvgDataUrl, prepareTutorAssets, svgDataUrl } from "../tutorArt";
import { TutorRepoError, versionChange, type RepoErrorKind } from "../tutorRepo";
import {
  checkTutorUpdate, discoverRepo, fetchTutorUpdate, importRepoTutor, loadRepoPreviews,
  type FetchedRepoTutor, type RepoDiscovery,
} from "../tutorRepoClient";
/** Kokoro speaks English only: the voice preview is a short English line whatever course is open. */
/** Community tutor repos tag themselves `sprigo-tutor` on GitHub; Discover sends learners there. */
const DISCOVER_URL = "https://github.com/topics/sprigo-tutor";
const VOICE_SAMPLE = "Hello! Nice to meet you. How are you today?";
const gap = (g = "var(--s-5)") => ({ "--od-gap": g }) as React.CSSProperties;

type TopicRow = { id: string | null; goal: string };

/** A stable topic id from its goal: ASCII letters and digits, starting with a letter, unique in the form. */
function topicId(goal: string, used: ReadonlySet<string>, index: number): string {
  const base = goal.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "").replace(/^[^a-z]+/, "").slice(0, 28) || `topic${index + 1}`;
  let id = base, n = 2;
  while (used.has(id) || id === "free") id = `${base.slice(0, 29)}${n++}`;
  return id;
}

/** Rows the form holds: a saved topic keeps its id (talk ids may already be remembered), a new one gets one on save. */
function topicsOf(rows: TopicRow[]): { id: string; goal: string }[] {
  const used = new Set(rows.flatMap((r) => (r.id ? [r.id] : [])));
  return rows.map((r, i) => {
    const id = r.id ?? topicId(r.goal, used, i);
    used.add(id);
    return { id, goal: r.goal.trim() };
  });
}

function Errors({ errors }: { errors: string[] }) {
  const { t } = useTranslation();
  if (!errors.length) return null;
  return (
    <div role="alert" className="small" style={{ color: "var(--red)", textAlign: "left" }}>
      <b>{t("tutorManage.errors")}</b>
      <ul style={{ margin: "var(--s-3) 0 0", paddingLeft: "var(--s-6)" }}>{errors.map((e) => <li key={e}>{e}</li>)}</ul>
    </div>
  );
}

/** A file input that turns a PNG or WebP into the data URL the package stores. */
function ImageField({ label, max, value, onChange, onProblem }: {
  label: string; max: number; value: string | undefined; onChange: (url: string | undefined) => void; onProblem: (msg: string) => void;
}) {
  const { t } = useTranslation();
  const pick = useRef<HTMLInputElement>(null);
  const file = (f: File) => {
    if (f.size > max) return onProblem(t("tutorManage.fileTooLarge", { size: `${Math.round(max / 1024)} KB` }));
    const r = new FileReader();
    r.onload = () => onChange(String(r.result));
    r.onerror = () => onProblem(t("tutorManage.imageFailed"));
    r.readAsDataURL(f);
  };
  return (
    <div className="od-field" style={gap("var(--s-3)")}>
      <b>{label}</b>
      <input ref={pick} type="file" accept="image/png,image/webp" aria-label={label} hidden
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) file(f); }} />
      <span className="od-row" style={gap("var(--s-3)")}>
        <button type="button" className="btn btn-ghost" aria-label={`${label}: ${t(value ? "tutorManage.changeImage" : "tutorManage.chooseImage")}`}
          onClick={() => pick.current?.click()}>
          {t(value ? "tutorManage.changeImage" : "tutorManage.chooseImage")}
        </button>
        {value && <>
          <img src={value} alt="" style={{ width: 44, height: 44, objectFit: "cover", borderRadius: "var(--r-sm)" }} />
          <button type="button" className="btn btn-ghost" aria-label={t("tutorManage.clearImage", { label })} onClick={() => onChange(undefined)}>
            <Icon name="x" />
          </button>
        </>}
      </span>
    </div>
  );
}

/** An SVG art field on a tutor whose art comes from its imported package: shown, never edited here. */
function LockedArt({ label }: { label: string }) {
  const { t } = useTranslation();
  return (
    <div className="od-field" style={gap("var(--s-3)")}>
      <b>{label}</b>
      <span className="od-row" style={gap("var(--s-3)")}>
        <Icon name="lock" /><span className="muted small">{t("tutorManage.artLocked")}</span>
      </span>
    </div>
  );
}

/** Create (no `initial`) or edit a tutor. Face is TUTOR_FACE unless the tutor already had one, so there is no editor for it. */
function TutorForm({ initial }: { initial?: db.Tutor }) {
  const { t } = useTranslation();
  const { profile, closeSheet, openSheet, reloadTutors, toast } = useApp();
  const [name, setName] = useState(initial?.name ?? "");
  const [gender, setGender] = useState<"f" | "m">(initial?.gender ?? "f");
  const [color, setColor] = useState(initial?.color ?? "#2f80ed");
  const [voice, setVoice] = useState(initial?.kokoroVoice ?? "af_heart");
  const [persona, setPersona] = useState(initial?.persona ?? "");
  const [rows, setRows] = useState<TopicRow[]>(initial ? initial.topics.map((x) => ({ id: x.id, goal: x.goal })) : [{ id: null, goal: "" }]);
  const [avatar, setAvatar] = useState<string | undefined>(initial?.avatar);
  const [scene, setScene] = useState<string | undefined>(initial?.scene);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<number | null>(null); // the Kokoro model downloading for the voice preview
  const [testing, setTesting] = useState(false);
  const hasSvgArt = !!initial?.art || isSvgDataUrl(initial?.scene ?? ""); // art comes from the package and stays locked
  const voices = KOKORO_VOICES.filter((v) => v[1] === gender);
  const ownVoice = !voices.includes(voice as (typeof KOKORO_VOICES)[number]) && voice[1] === gender;

  const changeGender = (g: "f" | "m") => {
    setGender(g);
    if (voice[1] !== g) setVoice(g === "f" ? "af_heart" : "am_michael");
  };
  // The preview must play the selected Kokoro voice even when the device speaks with another provider or accent.
  const listen = async () => {
    if (preview !== null || testing) return;
    setPreview(0);
    try {
      await loadKokoro(setPreview); // a first use downloads the model, as picking Kokoro in Settings does
      setPreview(null);
      setTesting(true);
      await sayWithKokoro(VOICE_SAMPLE, voice);
    } catch (e) {
      toast(t("voice.loadFailed", { name: "Kokoro", error: (e as Error).message }));
    } finally {
      setPreview(null);
      setTesting(false);
    }
  };
  const setRow = (i: number, goal: string) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, goal } : r)));
  const save = async () => {
    if (!profile || busy) return;
    setBusy(true);
    const fields = {
      name, gender, color, kokoroVoice: voice, persona, topics: topicsOf(rows),
      ...(initial?.face ? { face: initial.face } : {}),
      ...(initial?.story ? { story: initial.story } : {}), // the form does not edit moments; an edit must not drop them
    };
    const pkg: TutorImport = hasSvgArt
      ? {
          ...fields, format: TUTOR_FORMAT, id: initial?.origin?.id ?? tutorSlug(name), version: initial?.origin?.version ?? "1.0.0",
          art: {
            ...(initial?.art ? { character: svgDataUrl(initial.art) } : {}),
            ...(initial?.scene ? { scene: initial.scene } : {}),
          },
        }
      : { ...fields, ...(avatar ? { avatar } : {}), ...(scene ? { scene } : {}) };
    const parsed = parseTutorAny(pkg);
    if (!parsed.ok) { setErrors(parsed.errors); setBusy(false); return; }
    try {
      if (initial) await db.updateTutor(profile.id, initial.id, parsed.tutor);
      else await db.createTutor(profile.id, parsed.tutor, "local");
      await reloadTutors();
      openSheet(<TutorsSheet />);
      toast(t(initial ? "tutorManage.updated" : "tutorManage.created"));
    } catch (e) {
      log.error("save tutor", "failed", e);
      setErrors([t("tutorManage.saveFailed")]);
      setBusy(false);
    }
  };

  return (
    <div className="od-stack tutor-form" style={{ ...gap("var(--s-5)"), textAlign: "left" }}>
      <h3 className="od-center">{t(initial ? "tutorManage.editTitle" : "tutorManage.newTitle")}</h3>
      <div className="od-row" style={gap("var(--s-4)")}>
        <Face spec={initial?.face ?? TUTOR_FACE} color={color} size={56} label={name || t("tutorManage.title")} image={avatar}
          art={initial?.art} sceneImage={hasSvgArt ? initial?.scene : undefined} />
        <label className="od-field od-fill" style={gap("var(--s-3)")}>
          <b>{t("tutorManage.name")}</b>
          <input className="input" value={name} maxLength={TUTOR_NAME_MAX} required autoFocus onChange={(e) => setName(e.target.value)} />
        </label>
      </div>
      <div className="od-row" style={gap("var(--s-4)")}>
        <label className="od-field od-fill" style={gap("var(--s-3)")}>
          <b>{t("tutorManage.gender")}</b>
          <select className="select" value={gender} onChange={(e) => changeGender(e.target.value as "f" | "m")}>
            <option value="f">{t("tutorManage.genderF")}</option>
            <option value="m">{t("tutorManage.genderM")}</option>
          </select>
        </label>
        <label className="od-field" style={gap("var(--s-3)")}>
          <b>{t("tutorManage.color")}</b>
          <input className="input" type="color" value={color} onChange={(e) => setColor(e.target.value)} style={{ width: 64, padding: "var(--s-2)" }} />
        </label>
      </div>
      <div className="od-field" style={gap("var(--s-3)")}>
        <b>{t("tutorManage.voice")}</b>
        <div className="od-row" style={gap("var(--s-3)")}>
          <select className="select od-fill" aria-label={t("tutorManage.voice")} value={voice} onChange={(e) => setVoice(e.target.value)}>
            {voices.map((v) => <option key={v} value={v}>{voiceLabel(v)}</option>)}
            {ownVoice && <option value={voice}>{voice}</option>}
          </select>
          {!db.isCompanion && ( // Kokoro runs out of memory in the phone's Safari, so Settings does not offer it there either
            <button type="button" className="btn btn-ghost" disabled={preview !== null || testing} aria-busy={preview !== null || testing} onClick={listen}>
              {t("voice.listen")}
            </button>
          )}
        </div>
        {preview !== null && <span className="muted small" role="status">{t("voice.downloading", { pct: Math.round(preview * 100) })}</span>}
      </div>
      <label className="od-field" style={gap("var(--s-3)")}>
        <b>{t("tutorManage.persona")}</b>
        <textarea className="input" value={persona} maxLength={TUTOR_PERSONA_MAX} rows={5} style={{ minHeight: 110, resize: "vertical" }}
          placeholder={t("tutorManage.personaPlaceholder")} onChange={(e) => setPersona(e.target.value)} />
        <span className="muted small" style={{ textAlign: "right" }}>{t("tutorManage.personaCount", { chars: persona.length, max: TUTOR_PERSONA_MAX })}</span>
      </label>
      <div className="od-field" style={gap("var(--s-3)")}>
        <b>{t("tutorManage.topics")}</b>
        {rows.map((r, i) => (
          <div className="od-row" key={i} style={gap("var(--s-3)")}>
            <label className="od-field od-fill" style={gap("var(--s-2)")}>
              <span className="muted small">{t("tutorManage.topicLabel", { n: i + 1 })}</span>
              <input className="input" value={r.goal} maxLength={TUTOR_TOPIC_GOAL_MAX} onChange={(e) => setRow(i, e.target.value)} />
            </label>
            {rows.length > 1 && (
              <button type="button" className="btn btn-ghost" aria-label={t("tutorManage.removeTopic", { n: i + 1 })}
                onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}><Icon name="x" /></button>
            )}
          </div>
        ))}
        {rows.length < TUTOR_TOPICS_MAX && (
          <button type="button" className="btn btn-ghost" onClick={() => setRows((rs) => [...rs, { id: null, goal: "" }])}>+ {t("tutorManage.addTopic")}</button>
        )}
      </div>
      {hasSvgArt ? (
        <>
          {initial?.art && <LockedArt label={t("tutorManage.characterArt")} />}
          {initial?.scene && <LockedArt label={t("tutorManage.sceneArt")} />}
        </>
      ) : (
        <>
          <ImageField label={t("tutorManage.avatar")} max={TUTOR_AVATAR_MAX} value={avatar} onChange={setAvatar} onProblem={(m) => setErrors((es) => [...es, m])} />
          <ImageField label={t("tutorManage.scene")} max={TUTOR_SCENE_MAX} value={scene} onChange={setScene} onProblem={(m) => setErrors((es) => [...es, m])} />
        </>
      )}
      <Errors errors={errors} />
      <button className="btn btn-primary btn-block" disabled={busy} onClick={() => save()}>{t(initial ? "tutorManage.save" : "tutorManage.create")}</button>
      <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.cancel")}</button>
    </div>
  );
}

function DeleteTutorSheet({ tutor }: { tutor: db.Tutor }) {
  const { t } = useTranslation();
  const { profile, closeSheet, openSheet, reloadTutors, toast } = useApp();
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    if (!profile || busy) return;
    setBusy(true);
    try {
      await db.deleteTutor(profile.id, tutor.id);
      await reloadTutors();
      openSheet(<TutorsSheet />);
      toast(t("tutorManage.deleted", { name: tutor.name }));
    } catch (e) {
      log.error("delete tutor", "failed", e);
      toast(t("tutorManage.deleteFailed"));
      setBusy(false);
    }
  };
  return (
    <div className="od-stack" style={{ ...gap("var(--s-4)"), textAlign: "left" }}>
      <h3 className="od-center">{t("tutorManage.deleteTitle", { name: tutor.name })}</h3>
      <p>{t("tutorManage.deleteWarn")}</p>
      <button className="btn btn-danger btn-block" disabled={busy} onClick={remove}>{t("tutorManage.delete")}</button>
      <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.cancel")}</button>
    </div>
  );
}

/** A parsed package is safe to store; the learner still confirms they chose to bring this content in. */
function ImportTutorSheet({ pkg, file, assets, origin }: {
  pkg: TutorImport; file: string; assets?: { character?: string; scene?: string }; origin?: Partial<TutorOrigin>;
}) {
  const { t } = useTranslation();
  const { profile, closeSheet, openSheet, reloadTutors, toast } = useApp();
  const [responsible, setResponsible] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const preview: CustomTutor = isTutorBundle(pkg)
    ? {
        id: "custom:preview", name: pkg.name, gender: pkg.gender, color: pkg.color, kokoroVoice: pkg.kokoroVoice, persona: pkg.persona,
        topics: pkg.topics, ...(pkg.face ? { face: pkg.face } : {}), ...(pkg.story ? { story: pkg.story } : {}),
        ...(assets?.character ? { art: assets.character } : {}), ...(assets?.scene ? { scene: assets.scene } : {}),
      }
    : { ...pkg, id: "custom:preview" };
  const animated = !!assets?.character || isSvgDataUrl(assets?.scene ?? "");
  const [demoState, setDemoState] = useState<FaceState>("idle");
  useEffect(() => {
    if (!animated || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let talking = false;
    const timer = window.setInterval(() => { talking = !talking; setDemoState(talking ? "talking" : "idle"); }, 1400);
    return () => clearInterval(timer);
  }, [animated]);
  const run = async () => {
    if (!profile || !responsible || busy) return;
    setBusy(true);
    try {
      await db.createTutor(profile.id, pkg, "imported", origin);
      await reloadTutors();
      openSheet(<TutorsSheet />);
      toast(t("tutorManage.importedToast", { name: pkg.name }));
    } catch (e) {
      log.error("import tutor", "failed", e);
      setErrors([t("tutorManage.importFailed")]);
      setBusy(false);
    }
  };
  const ch = toCharacter(preview);
  return (
    <div className="od-stack" style={{ ...gap("var(--s-4)"), textAlign: "left" }}>
      <h3 className="od-center">{t("tutorManage.importTitle")}</h3>
      <div className="card od-row" style={gap("var(--s-4)")}>
        <Face spec={ch.face} color={ch.color} size={animated ? 72 : 48} label={pkg.name} image={preview.avatar} sceneImage={preview.scene}
          art={preview.art} state={animated ? demoState : "idle"} demo={animated && demoState === "talking"} />
        <span className="od-field od-fill"><b>{pkg.name}</b><span className="muted small">{file}</span></span>
      </div>
      <p className="small" style={{ margin: 0 }}>{pkg.persona}</p>
      <ul className="small" style={{ margin: 0, paddingLeft: "var(--s-6)" }}>{pkg.topics.map((x) => <li key={x.id}>{x.goal}</li>)}</ul>
      <label className="od-row" style={{ ...gap("var(--s-3)"), alignItems: "flex-start", fontWeight: 700 }}>
        <input type="checkbox" checked={responsible} onChange={(e) => setResponsible(e.target.checked)} style={{ marginTop: "var(--s-2)" }} />
        <span>{t("tutorManage.importConfirm")}</span>
      </label>
      <Errors errors={errors} />
      <button className="btn btn-primary btn-block" disabled={!responsible || busy} onClick={run}>{t("tutorManage.importAction")}</button>
      <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.cancel")}</button>
    </div>
  );
}

function ImportErrors({ errors }: { errors: string[] }) {
  const { t } = useTranslation();
  const { closeSheet } = useApp();
  return (
    <div className="od-stack" style={{ ...gap("var(--s-4)"), textAlign: "left" }}>
      <h3 className="od-center">{t("tutorManage.importInvalid")}</h3>
      <Errors errors={errors} />
      <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.close")}</button>
    </div>
  );
}

const REPO_ERROR_KEYS: Record<RepoErrorKind, string> = {
  unsupported: "tutorManage.repoErrUnsupported",
  invalidSource: "tutorManage.repoErrNoSource",
  notFound: "tutorManage.repoErrNotFound",
  rateLimit: "tutorManage.repoErrRateLimit",
  tooLarge: "tutorManage.repoErrTooLarge",
  network: "tutorManage.repoErrNetwork",
  invalidIndex: "tutorManage.repoErrInvalidIndex",
  invalidManifest: "tutorManage.repoErrInvalidManifest",
  invalidArt: "tutorManage.repoErrInvalidArt",
};

/** A localized repo import/update error plus any detail lines (Zod paths, art contract messages). */
function RepoErrorText({ error }: { error: unknown }) {
  const { t } = useTranslation();
  const kind = error instanceof TutorRepoError ? error.kind : "network";
  const details = error instanceof TutorRepoError ? error.details : [];
  return (
    <div role="alert" className="small" style={{ color: "var(--red)", textAlign: "left" }}>
      <b>{t(REPO_ERROR_KEYS[kind])}</b>
      {details.length > 0 && (
        <ul style={{ margin: "var(--s-3) 0 0", paddingLeft: "var(--s-6)" }}>{details.map((d) => <li key={d}>{d}</li>)}</ul>
      )}
    </div>
  );
}

/** A parsed package can be stored; the learner still confirms once for the whole batch. */
function RepoImportSheet({ items }: { items: FetchedRepoTutor[] }) {
  const { t } = useTranslation();
  const { profile, closeSheet, openSheet, reloadTutors, toast } = useApp();
  const [responsible, setResponsible] = useState(false);
  const [saved, setSaved] = useState<number[]>([]);
  const [failures, setFailures] = useState<{ index: number; name: string; error: unknown }[]>([]);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (!profile || !responsible || busy || !items.length) return;
    setBusy(true);
    setFailures([]);
    const done = new Set(saved);
    const nextFailures: { index: number; name: string; error: unknown }[] = [];
    for (let i = 0; i < items.length; i++) {
      if (done.has(i)) continue;
      const item = items[i];
      try {
        await db.createTutor(profile.id, item.pkg, "imported", item.origin);
        done.add(i);
        setSaved([...done].sort((a, b) => a - b));
      } catch (e) {
        log.error("import repo tutors", "failed", e);
        nextFailures.push({ index: i, name: item.pkg.name, error: e });
      }
    }
    if (nextFailures.length) {
      setFailures(nextFailures);
      if (done.size) await reloadTutors();
      setBusy(false);
      return;
    }
    await reloadTutors();
    openSheet(<TutorsSheet />);
    toast(items.length === 1
      ? t("tutorManage.importedToast", { name: items[0].pkg.name })
      : t("tutorManage.importedCountToast", { count: items.length }));
  };
  return (
    <div className="od-stack" style={{ ...gap("var(--s-4)"), textAlign: "left" }}>
      <h3 className="od-center">{t("tutorManage.importTitle")}</h3>
      {items.map((item, i) => {
        const pkg = item.pkg;
        const ch = toCharacter({
          id: `custom:preview-${i}`, name: pkg.name, gender: pkg.gender, color: pkg.color, kokoroVoice: pkg.kokoroVoice,
          persona: pkg.persona, topics: pkg.topics, ...(pkg.face ? { face: pkg.face } : {}), ...(pkg.story ? { story: pkg.story } : {}),
          ...(item.assets.character ? { art: item.assets.character } : {}), ...(item.assets.scene ? { scene: item.assets.scene } : {}),
        });
        return (
          <div key={i} className="od-stack" style={gap("var(--s-2)")}>
            <div className="card od-row" style={gap("var(--s-4)")}>
              <Face spec={ch.face} color={ch.color} size={56} label={pkg.name} art={item.assets.character} sceneImage={item.assets.scene} />
              <span className="od-field od-fill">
                <b>{pkg.name}</b>
                <span className="muted small">{t("tutorManage.repoVersion", { version: pkg.version })}</span>
              </span>
            </div>
            <p className="small" style={{ margin: 0 }}>{pkg.persona}</p>
            <ul className="small" style={{ margin: 0, paddingLeft: "var(--s-6)" }}>{pkg.topics.map((x) => <li key={x.id}>{x.goal}</li>)}</ul>
          </div>
        );
      })}
      <label className="od-row" style={{ ...gap("var(--s-3)"), alignItems: "flex-start", fontWeight: 700 }}>
        <input type="checkbox" checked={responsible} onChange={(e) => setResponsible(e.target.checked)} style={{ marginTop: "var(--s-2)" }} />
        <span>{t("tutorManage.importConfirm")}</span>
      </label>
      {saved.length > 0 && failures.length > 0 && (
        <p className="small" style={{ margin: 0 }}>
          {t("tutorManage.repoSavedPartial", { names: saved.map((i) => items[i].pkg.name).join(", ") })}
        </p>
      )}
      {failures.map((f) => (
        <div key={f.index} className="od-stack" style={gap("var(--s-3)")}>
          <p className="small" style={{ margin: 0, fontWeight: 700 }}>{t("tutorManage.repoFailedFor", { name: f.name })}</p>
          {f.error instanceof TutorRepoError
            ? <RepoErrorText error={f.error} />
            : <Errors errors={[f.error instanceof Error && f.error.message ? f.error.message : t("tutorManage.saveFailed")]} />}
        </div>
      ))}
      {failures.length > 0 && (
        <button className="btn btn-primary btn-block" disabled={busy || !responsible} onClick={() => void run()}>{t("tutorManage.repoRetry")}</button>
      )}
      {!failures.length && (
        <button className="btn btn-primary btn-block" disabled={!responsible || busy} onClick={() => void run()}>{t("tutorManage.importAction")}</button>
      )}
      <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.cancel")}</button>
    </div>
  );
}

/** Manual update for a repo tutor: check the source version, show `v1.0.0 → v1.1.0`, confirm (with a warning when
 *  the learner edited it), then save the new bundle into the same row so its id, chats and memory are kept. */
function UpdateTutorSheet({ tutor }: { tutor: db.Tutor }) {
  const { t } = useTranslation();
  const { profile, closeSheet, openSheet, reloadTutors, toast } = useApp();
  const [phase, setPhase] = useState<"checking" | "error" | "current" | "available" | "updating">("checking");
  const [error, setError] = useState<unknown>(null);
  const [next, setNext] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [attempt, setAttempt] = useState(0);
  const origin = tutor.origin;
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await checkTutorUpdate(origin);
        if (!alive) return;
        setNext(r.manifest.version);
        setPhase(versionChange(origin?.version, r.manifest.version).changed ? "available" : "current");
      } catch (e) {
        if (!alive) return;
        setError(e);
        setPhase("error");
      }
    })();
    return () => { alive = false; };
  }, [origin, attempt]);
  const apply = async () => {
    if (!profile || phase !== "available") return;
    setPhase("updating");
    try {
      const fetched = await fetchTutorUpdate(origin);
      await db.updateTutor(profile.id, tutor.id, fetched.pkg, { origin: fetched.origin, customized: false });
      await reloadTutors();
      openSheet(<TutorsSheet />);
      toast(t("tutorManage.updatedToast", { name: fetched.pkg.name, version: fetched.pkg.version }));
    } catch (e) {
      if (e instanceof TutorRepoError) {
        setError(e);
        setPhase("error");
        return;
      }
      log.error("update tutor", "failed", e);
      setErrors([t("tutorManage.saveFailed")]);
      setPhase("available");
    }
  };
  const heading = <h3 className="od-center">{t("tutorManage.updateTitle", { name: tutor.name })}</h3>;
  if (phase === "checking") {
    return (
      <div className="od-stack" style={{ ...gap("var(--s-4)"), textAlign: "left" }}>
        {heading}
        <p className="small" role="status" style={{ margin: 0 }}>{t("tutorManage.updateChecking")}</p>
        <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.cancel")}</button>
      </div>
    );
  }
  if (phase === "updating") {
    return (
      <div className="od-stack" style={{ ...gap("var(--s-4)"), textAlign: "left" }}>
        {heading}
        <p className="small" role="status" style={{ margin: 0 }}>{t("tutorManage.updating")}</p>
      </div>
    );
  }
  if (phase === "error") {
    return (
      <div className="od-stack" style={{ ...gap("var(--s-4)"), textAlign: "left" }}>
        {heading}
        <RepoErrorText error={error} />
        <Errors errors={errors} />
        <button className="btn btn-primary btn-block" onClick={() => {
          setPhase("checking"); setError(null); setErrors([]); setNext(""); setAttempt((n) => n + 1);
        }}>{t("tutorManage.repoRetry")}</button>
        <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.close")}</button>
      </div>
    );
  }
  if (phase === "current") {
    return (
      <div className="od-stack" style={{ ...gap("var(--s-4)"), textAlign: "left" }}>
        {heading}
        <p className="small" style={{ margin: 0 }}>{t("tutorManage.updateUpToDate", { version: next || origin?.version || "" })}</p>
        <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.close")}</button>
      </div>
    );
  }
  return (
    <div className="od-stack" style={{ ...gap("var(--s-4)"), textAlign: "left" }}>
      {heading}
      <p style={{ margin: 0 }}><b>{t("tutorManage.updateVersion", { from: origin?.version ?? "", to: next })}</b></p>
      <p className="small" style={{ margin: 0 }}>{t("tutorManage.updateDesc")}</p>
      {origin?.customized && <p role="alert" className="small" style={{ margin: 0, color: "var(--red)" }}>{t("tutorManage.updateCustomizedWarn")}</p>}
      <Errors errors={errors} />
      <button className="btn btn-primary btn-block" disabled={!profile} onClick={apply}>{t("tutorManage.updateAction")}</button>
      <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.cancel")}</button>
    </div>
  );
}

/** Repo tab of the import sheet: parse a GitHub repo/folder or manifest URL, list its tutors with previews, then
 *  download the selected ones and hand them to the consent sheet. */
function RepoTab() {
  const { t } = useTranslation();
  const { openSheet } = useApp();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState<"find" | "import" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [importError, setImportError] = useState<{ name: string; error: unknown } | null>(null);
  const [result, setResult] = useState<RepoDiscovery | null>(null);
  const [previews, setPreviews] = useState<Record<string, string | undefined>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const find = async () => {
    if (busy || !url.trim()) return;
    setBusy("find"); setError(null); setImportError(null); setResult(null); setSelected(new Set()); setPreviews({});
    try {
      const found = await discoverRepo(url);
      setResult(found);
      void loadRepoPreviews(found.tutors, (manifestUrl, art) => {
        setPreviews((p) => ({ ...p, [manifestUrl]: art }));
      });
    } catch (e) {
      setError(e);
    } finally {
      setBusy((b) => (b === "find" ? null : b));
    }
  };
  const toggle = (id: string) => setSelected((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });
  const importSelected = async () => {
    if (!result || busy || !selected.size) return;
    setBusy("import"); setError(null); setImportError(null);
    let current: { manifest: { name: string } } | null = null;
    try {
      const items: FetchedRepoTutor[] = [];
      for (const c of result.tutors) {
        if (!selected.has(c.manifestUrl)) continue;
        current = c;
        items.push(await importRepoTutor(result.source, c));
      }
      openSheet(<RepoImportSheet items={items} />);
    } catch (e) {
      setImportError({ name: current?.manifest.name ?? "", error: e });
      setBusy(null);
    }
  };
  return (
    <div className="od-stack" style={{ ...gap("var(--s-4)"), textAlign: "left" }}>
      <label className="od-field" style={gap("var(--s-3)")}>
        <b>{t("tutorManage.repoUrl")}</b>
        <input className="input" type="url" inputMode="url" placeholder={t("tutorManage.repoUrlPlaceholder")} value={url}
          disabled={busy === "find"} onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void find(); } }} />
      </label>
      <p className="muted small" style={{ margin: 0 }}>{t("tutorManage.repoPublic")}</p>
      <button type="button" className="btn btn-primary btn-block" disabled={!url.trim() || busy === "find"} onClick={() => void find()}>
        {busy === "find" ? t("tutorManage.repoFinding") : t("tutorManage.repoFind")}
      </button>
      {error != null && <RepoErrorText error={error} />}
      {importError && (
        <div className="od-stack" style={gap("var(--s-3)")}>
          <p className="small" style={{ margin: 0, fontWeight: 700 }}>{t("tutorManage.repoFailedFor", { name: importError.name })}</p>
          <RepoErrorText error={importError.error} />
          <p className="muted small" style={{ margin: 0 }}>{t("tutorManage.repoNothingSaved")}</p>
        </div>
      )}
      {result && (result.tutors.length ? (
        <div className="od-stack" style={gap("var(--s-3)")}>
          <b>{t("tutorManage.repoFound")}</b>
          {result.tutors.map((c) => {
            const id = c.manifestUrl, checked = selected.has(id), art = previews[id];
            const version = t("tutorManage.repoVersion", { version: c.manifest.version });
            return (
              <label key={id} className="card od-row" style={{ ...gap("var(--s-3)"), padding: "var(--s-3) var(--s-4)", cursor: "pointer" }}>
                <input type="checkbox" checked={checked} onChange={() => toggle(id)} aria-label={`${c.manifest.name} ${version}`} />
                <Face spec={c.manifest.face ?? TUTOR_FACE} color={c.manifest.color} size={art ? 56 : 36} label={c.manifest.name} art={art} />
                <span className="od-field od-fill" style={{ minWidth: 0 }}>
                  <b>{c.manifest.name}</b>
                  <span className="muted small">{version}</span>
                </span>
              </label>
            );
          })}
          <button type="button" className="btn btn-primary btn-block" disabled={!selected.size || busy !== null} onClick={() => void importSelected()}>
            {busy === "import" ? t("tutorManage.repoImporting") : t("tutorManage.repoImportSelected", { count: selected.size })}
          </button>
        </div>
      ) : (
        <p className="muted small" style={{ margin: 0 }}>{t("tutorManage.repoNoTutors")}</p>
      ))}
    </div>
  );
}

/** Import entry: a sheet with two tabs, a local JSON file or a public repo/manifest URL. */
function ImportTabsSheet() {
  const { t } = useTranslation();
  const { closeSheet, openSheet, toast } = useApp();
  const [tab, setTab] = useState<"file" | "repo">("file");
  const pick = useRef<HTMLInputElement>(null);
  const read = async (f: File) => {
    if (f.size > TUTOR_PACKAGE_MAX) return toast(t("tutorManage.fileTooLarge", { size: `${TUTOR_PACKAGE_MAX / 1024 / 1024} MB` }));
    let json: unknown;
    try { json = JSON.parse(await f.text()); } catch { return toast(t("tutorManage.invalidJson")); }
    const parsed = parseTutorAny(json);
    if (!parsed.ok) return openSheet(<ImportErrors errors={parsed.errors} />);
    if (!isTutorBundle(parsed.tutor)) return openSheet(<ImportTutorSheet pkg={parsed.tutor} file={f.name} />);
    const prepared = prepareTutorAssets(parsed.tutor.art);
    if (!prepared.ok) return openSheet(<ImportErrors errors={prepared.errors} />);
    openSheet(<ImportTutorSheet pkg={parsed.tutor} assets={prepared} file={f.name} />);
  };
  return (
    <div className="od-stack" style={{ ...gap("var(--s-4)"), textAlign: "left" }}>
      <h3 className="od-center">{t("tutorManage.importTitle")}</h3>
      <div className="tabs" role="tablist" aria-label={t("tutorManage.importTitle")}>
        <button type="button" role="tab" id="tutor-import-file-tab" aria-selected={tab === "file"} aria-controls="tutor-import-file"
          onClick={() => setTab("file")}>{t("tutorManage.importTabFile")}</button>
        <button type="button" role="tab" id="tutor-import-repo-tab" aria-selected={tab === "repo"} aria-controls="tutor-import-repo"
          onClick={() => setTab("repo")}>{t("tutorManage.importTabRepo")}</button>
      </div>
      <div id="tutor-import-file" role="tabpanel" aria-labelledby="tutor-import-file-tab" hidden={tab !== "file"}
        className="od-stack" style={gap("var(--s-4)")}>
        <p className="small" style={{ margin: 0 }}>{t("tutorManage.importFileHint")}</p>
        <button type="button" className="btn btn-primary btn-block" onClick={() => pick.current?.click()}><Icon name="import" /> {t("tutorManage.importChooseFile")}</button>
        <input ref={pick} type="file" accept=".json,application/json" aria-label={t("tutorManage.importFile")} hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) read(f).catch((err) => { log.error("import tutor", "failed", err); toast(t("tutorManage.importFailed")); });
          }} />
      </div>
      <div id="tutor-import-repo" role="tabpanel" aria-labelledby="tutor-import-repo-tab" hidden={tab !== "repo"}
        className="od-stack" style={gap("var(--s-4)")}>
        <RepoTab />
      </div>
      <span className="rp-actions">
        <button type="button" className="btn btn-ghost" onClick={() => void openLink(DISCOVER_URL)}><Icon name="compass" /> {t("tutorManage.discover")}</button>
        <button type="button" className="btn btn-ghost" onClick={closeSheet}>{t("sheet.close")}</button>
      </span>
    </div>
  );
}

/** The row's ⋯ menu: export, edit or delete. Same menu markup and styles as the profile gate. */
function TutorMenu({ tutor }: { tutor: db.Tutor }) {
  const { t } = useTranslation();
  const { openSheet, toast } = useApp();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  }, [open]);
  const exportTutor = async () => {
    setOpen(false);
    const json = JSON.stringify(tutorPackageOf(tutor), null, 2), file = tutorFileName(tutor.name);
    try {
      if (db.isTauri) {
        const to = await (await import("@tauri-apps/plugin-dialog")).save({ defaultPath: file, filters: [{ name: "JSON", extensions: ["json"] }] });
        if (!to) return;
        await (await import("@tauri-apps/api/core")).invoke("write_text", { path: to, text: json });
      } else {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
        a.download = file;
        a.click();
        URL.revokeObjectURL(a.href);
      }
      toast(t("tutorManage.exported", { name: tutor.name }));
    } catch (e) {
      log.error("export tutor", "failed", e);
      toast(t("tutorManage.exportFailed"));
    }
  };
  return (
    <div className="menu-wrap" style={{ flexShrink: 0 }} ref={wrap} onBlur={(e) => wrap.current?.contains(e.relatedTarget) || setOpen(false)}>
      <button className="btn btn-ghost" aria-label={t("tutorManage.more", { name: tutor.name })} aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen((o) => !o)}><Icon name="dots" /></button>
      {open && (
        <div className="menu" role="menu" onMouseDown={(e) => e.preventDefault()}
          onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } }}>
          {tutor.origin?.kind && (
            <button role="menuitem" className="menu-item" autoFocus aria-label={t("tutorManage.updateName", { name: tutor.name })}
              onClick={() => { setOpen(false); openSheet(<UpdateTutorSheet tutor={tutor} />); }}>{t("tutorManage.update")}</button>
          )}
          <button role="menuitem" className="menu-item" autoFocus={!tutor.origin?.kind} onClick={exportTutor}>{t("tutorManage.export")}</button>
          <button role="menuitem" className="menu-item" onClick={() => { setOpen(false); openSheet(<TutorForm initial={tutor} />); }}>{t("tutorManage.edit")}</button>
          <button role="menuitem" className="menu-item danger" onClick={() => { setOpen(false); openSheet(<DeleteTutorSheet tutor={tutor} />); }}>{t("tutorManage.delete")}</button>
        </div>
      )}
    </div>
  );
}

/** The tutor list: create, import, edit and delete; the same sheet returns after each change. */
export function TutorsSheet() {
  const { t } = useTranslation();
  const { tutors, closeSheet, openSheet } = useApp();
  return (
    <div className="od-stack" style={{ ...gap("var(--s-4)"), textAlign: "left" }}>
      <h3 className="od-center">{t("tutorManage.title")}</h3>
      <p className="small" style={{ margin: 0 }}>{t("tutorManage.desc")}</p>
      {!tutors.length && <p className="muted small" style={{ margin: 0 }}>{t("tutorManage.empty")}</p>}
      {tutors.map((tutor) => (
        <div key={tutor.id} className="card od-row" style={{ ...gap("var(--s-4)"), padding: "var(--s-3) var(--s-4)" }}>
          <Face spec={tutor.face ?? TUTOR_FACE} color={tutor.color} size={36} label={tutor.name} image={tutor.avatar} art={tutor.art} />
          <span className="od-field od-fill" title={`${tutor.name}${tutor.topics[0] ? ` · ${tutor.topics[0].goal}` : ""}`} style={{ minWidth: 0 }}>
            <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              <b>{tutor.name}</b>
              {tutor.topics[0] && <span className="muted small"> · {tutor.topics[0].goal}</span>}
            </span>
            {tutor.source === "imported" && (
              <span className="soon-tag" style={{ justifySelf: "start", maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {t("tutorManage.imported")}
              </span>
            )}
          </span>
          <TutorMenu tutor={tutor} />
        </div>
      ))}
      <button className="btn btn-primary btn-block" onClick={() => openSheet(<TutorForm />)}>+ {t("tutorManage.create")}</button>
      <span className="rp-actions">
        <button className="btn btn-ghost" onClick={() => openSheet(<ImportTabsSheet />)}><Icon name="import" /> {t("tutorManage.import")}</button>
        <button className="btn btn-ghost" onClick={() => void openLink(DISCOVER_URL)}><Icon name="compass" /> {t("tutorManage.discover")}</button>
      </span>
      <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.close")}</button>
    </div>
  );
}

/** "af_heart" → "Heart (af_heart)": Kokoro ids are lang+gender prefix, then the voice's name. */
const voiceLabel = (id: string) => { const n = id.split("_").slice(1).join(" "); return n ? `${n[0].toUpperCase()}${n.slice(1)} (${id})` : id; };
