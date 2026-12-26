// Tutor video call: the tutor on the left, the learner's camera or profile on the right, a thin control bar below.
// Each event (speech, a typed message, silence, mic/cam toggles) gets one model reply; the rules live in src/tutor.ts.
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "./icons";
import { useApp } from "./store";
import { biomeVars } from "./biomes";
import { mark } from "./latency";
import { openTalk, noTalk } from "./talklog";
import { log, type TalkLog } from "./devlog";
import { sfx } from "./Lesson";
import { SPEED, speak, speakingWith, stopSpeaking } from "./tts";
import { routeCommand, timeLeft } from "./handsfreeCall";
import { listen, sttReady, type Listener } from "./stt";
import { FREE_CONTEXT, RECENT, baselineOf, learnerState, nextHint, summarize, type LearnerState, type Utterance } from "./speech";
import { Face, type FaceState } from "./face/Face";
import { Avatar } from "./screens/Profiles";
import { type Character, type CharacterId } from "./characters";
import { callRecap, judge, learnerFacts, loadPractice, rememberSession, storyCue, tutorTurn } from "./lessons";
import { courseName } from "./activities";
import { inlineName, remembersLearner } from "./tutors";
import { warmUp } from "./ai";
import { FILLER_MS, NOTES_MAX, currentUnit, filler, isNoise, mergeInput, partialSay, sentences, spokenText, typingSilenceDelay, type TutorEvent, type TutorMsg, type TutorReply } from "./tutor";
import { recordSession, today, xpMult } from "./progress";
import * as db from "./db";
import { PracticePanel } from "./PracticePanel";
import { Words } from "./Words";
import { PRACTICE_XP, answer, begin, currentItem, describePractice, expected, findTopic, needsJudge, next, openPractice, practiceTopics, type PracticeState, type Topic } from "./practice";
import { Done, Failed, Shell, useQuit, usePrewarm, type Result } from "./Talk";
import { scoreTurn, type TurnScore } from "./turnScore";
import { ScoreBadge, ScoreSummary } from "./ScoreBadge";
import type { ScoreItem } from "./scoreSummary";
import { dirOf, nativeDir } from "./textDir";

const BONUS_MS = 5 * 60_000; // a call this long earns +20 XP
const RESUME_MS = 400; // the mic waits this long after the tutor's last word before it listens again
const ECHO_MS = RESUME_MS; // an utterance starting this soon after playback may be the tutor's own voice (#32)
const GOODBYE_MS = 5_000; // hands-free "stop": the tutor's goodbye gets this long, then the call ends
const HANDS_FREE_MS = 10 * 60_000; // a hands-free session ends itself after ten minutes (#32)
const RECAP_MS = 8_000; // the recap model call's own budget (#32)
const RECAP_SPEECH_MS = 12_000; // and its speech, after that: two budgets, so a slow model can't eat the audio time

/** Mutable call state read by async callbacks (timers, the mic), so it lives in a ref, not in React state. */
type Call = {
  hist: TutorMsg[]; notes: string; last: TutorReply | null; queue: TutorEvent[]; fixes: string[];
  nudges: number; // silence events since the learner last said something
  draft: string; // what is typed in the chat box and not sent yet: a non-empty draft holds the silence timer (#279)
  fills: number; // fillers played, so each turn picks the next one
  running: boolean; over: boolean; opened: boolean; micOn: boolean; paused: boolean; failed: TutorEvent | null;
  cut: (() => void) | null; // stops the reply being spoken, when the learner talks over it (SPR-17)
  lastSay: string; // the whole tutor turn heard so far, so a hands-free "repeat" replays it (#32)
  handsfree: boolean; // hands-free mode: voice commands on, touch controls hidden (#32)
  echoes: boolean[]; // one echo flag per VAD start, shifted when its transcript lands (#32)
  muted: boolean; // the learner muted the mic by hand: hands-free never forces it back on
  asks: string[]; // "what does X mean" questions that wait for the tutor's current turn to finish
  spokeAt: number; // when the last spoken line ended, for the echo window (#32)
  wrapping: boolean; // the call is saying its recap and must not start another turn
  speaking: boolean; micStarting: boolean; camStarting: boolean; // the tutor is talking; a device start is in flight
  pr: PracticeState | null; pending: TutorEvent | null; pxp: number; // practice panel state; a practice event waiting for the tutor; practice XP
  judging: boolean; // the AI is checking word tiles in another order
  speech: Utterance[]; silences: number; // speech signals and silence nudges, saved as one row at the end (SPR-25)
  mood: { state: LearnerState; turns: number }; // the learner's state at the last turn, so its hint isn't repeated every turn (SPR-26)
};

export function TutorCall({ who, ch }: { who: CharacterId; ch: Character }) {
  const { t } = useTranslation();
  const { course, enrollment, profile, done, s, setS, gainXp, toast, ai, reloadRelationships } = useApp();
  const lang = course?.iso ?? "en";
  const levelDef = course && enrollment ? course.levels[enrollment.level] : undefined;
  const unit = levelDef ? currentUnit(levelDef, done) : undefined;
  usePrewarm(lang, ch.gender);
  useEffect(warmUp, []);
  const about = useMemo(() => (profile ? learnerFacts(profile.id) : Promise.resolve([])), [profile?.id]); // loaded once per call
  const cue = useMemo(() => storyCue(profile?.id, who, ch), [profile?.id]); // #225: the next unlocked moment, read once per call
  const usual = useMemo(() => (profile ? db.speechBaseline(profile.id).catch(() => null) : Promise.resolve(null)), [profile?.id]);

  const c = useRef<Call>({ hist: [], notes: "", last: null, queue: [], fixes: [], nudges: 0, draft: "", fills: 0, running: false, over: false, opened: false, micOn: false, paused: false, failed: null, cut: null, lastSay: "", handsfree: false, echoes: [], muted: false, asks: [], spokeAt: 0, wrapping: false, speaking: false, micStarting: false, camStarting: false, pr: null, pending: null, pxp: 0, judging: false, speech: [], silences: 0, mood: { state: "neutral", turns: 0 } }).current;
  const voiceGen = useRef(0); // which voice() call owns the mic: a cut line must not resume it during the next one
  const micOpen = useRef<Promise<boolean> | null>(null); // a mic start in flight: a second caller shares its result
  const autoEnd = useRef<ReturnType<typeof setTimeout>>(undefined); // the ten-minute hands-free timer (#32)
  const wrapCap = useRef<ReturnType<typeof setTimeout>>(undefined); // the recap's model or speech budget (#32)
  const byeTimers = useRef<{ cap?: ReturnType<typeof setTimeout>; tick?: ReturnType<typeof setInterval> }>({}); // goodbye
  const mic = useRef<Listener | null>(null);
  const cam = useRef<MediaStream | null>(null);
  const ring = useRef<HTMLElement>(null);
  const silence = useRef<ReturnType<typeof setTimeout>>(undefined);
  const started = useRef(Date.now());

  const [msgs, setMsgs] = useState<TutorMsg[]>([]);
  const chat = useRef<HTMLDivElement>(null);
  const [last, setLast] = useState<TutorReply | null>(null);
  const [thinking, setThinking] = useState(false);
  const [talking, setTalking] = useState(false);
  const [engine, setEngine] = useState<string>(""); // the voice engine of the line being spoken
  const [err, setErr] = useState("");
  const [showTr, setShowTr] = useState(false);
  const [micOn, setMicOn] = useState(false);
  const [micPaused, setMicPaused] = useState(false); // the learner held the mic: nothing is heard until they resume it
  const [handsfree, setHandsfree] = useState(false); // hands-free mode (#32): voice commands, no touch controls
  const [sttOk, setSttOk] = useState(false); // speech is ready: hands-free can't be turned on before this answers (#32)
  const [replay, setReplay] = useState(""); // a hands-free replay, captioned for a learner who reads rather than listens
  const [endsAt, setEndsAt] = useState(0); // when the hands-free session ends itself; 0 when no timer runs (#32)
  const [micBlock, setMicBlock] = useState<string | null>(null); // i18n key: why the mic can't be used
  const [camOn, setCamOn] = useState(false);
  const [camOk, setCamOk] = useState(true);
  const [drawer, setDrawer] = useState(false); // messages popup
  const [captions, setCaptions] = useState(false); // transcript of what was said
  const [text, setText] = useState("");
  const [now, setNow] = useState(Date.now());
  const [result, setResult] = useState<(Result & { fixes: string[] }) | null>(null);
  const [scores, setScores] = useState<Record<number, TurnScore>>({}); // per learner message index; numbers stay here
  const scored = useRef(new Set<number>()); // one scoring call per message, even when a failed turn is retried
  // Consent and the signed-in profile can change while a call runs (Settings): read them live, not from the turn's closure.
  const live = useRef({ scoreOn: s.scoreOn, profileId: profile?.id ?? null, enrollmentId: enrollment?.id ?? null });
  useEffect(() => { live.current = { scoreOn: s.scoreOn, profileId: profile?.id ?? null, enrollmentId: enrollment?.id ?? null }; });
  const want = useRef<number[]>([]); // learner message indices whose reply is still on its way
  const talkId = useMemo(() => crypto.randomUUID(), []); // this call's rows, so the end summary can read them back (#224)
  // Developer log (#232, step 4): this call's own JSONL file, with the latency marks and prompt traces of every turn.
  // Opened on mount, not in render (StrictMode renders twice), and closed on hang-up and on unmount.
  const talk = useRef<TalkLog>(noTalk);
  const { quit, askQuit } = useQuit(!result);
  const topics = useMemo(() => (course && enrollment ? practiceTopics(course, enrollment.level, done) : []), [course, enrollment, done]);
  const [pr, setPr] = useState<PracticeState | null>(null);
  const [prLoading, setPrLoading] = useState(false);
  const [prErr, setPrErr] = useState("");
  const prTopic = useRef<Topic | null>(null); // the topic being loaded or shown
  const setPractice = (p: PracticeState | null) => { c.pr = p; setPr(p); };

  const push = (m: TutorMsg) => { c.hist = [...c.hist, m]; setMsgs(c.hist); };
  /** Background scoring (#223): one call per learner line, never awaited by the reply or its speech. */
  const rate = (text: string, i: number, before?: string) => {
    if (!s.scoreOn || !course || !profile || !enrollment || scored.current.has(i)) return;
    const profileId = profile.id, enrollmentId = enrollment.id; // the turn's context, as it was when the turn started
    scored.current.add(i);
    // The learner can turn scores off in Settings mid-call: check again just before the call and when it lands.
    if (!live.current.scoreOn || live.current.profileId !== profileId) return;
    void scoreTurn({ text, target: courseName(course), native: profile.native_lang, level: enrollment.level, before, goal: enrollment.goal }).then((x) => {
      if (!x) return; // a failed score only leaves the line unrated
      if (!live.current.scoreOn || live.current.profileId !== profileId) return; // withdrawn or another profile: drop it
      setScores((m) => ({ ...m, [i]: x }));
      talk.current.event("score", { index: i, ...x }); // the line's text is already in its `turn`
      void db.saveTurnScore({ profileId, enrollmentId, source: "tutor", talkId, turnIndex: i, character: ch.name, text, score: x, goal: enrollment.goal }).catch(() => {});
    });
  };
  /** Rate the learner lines whose reply just arrived: after tutorTurn, never awaited, so speech is not delayed. */
  const rateTurns = (ats: number[]) => {
    if (!ats.length) return;
    for (const i of ats) {
      const m = c.hist[i];
      if (m) rate(m.text, i, c.hist.slice(0, i).reverse().find((x) => x.from === "tutor")?.text);
    }
    want.current = want.current.filter((i) => !ats.includes(i));
  };
  const clearSilence = () => clearTimeout(silence.current);
  const armSilence = () => {
    clearSilence();
    const sec = c.micOn && !c.over && !c.failed && !c.paused ? typingSilenceDelay(c.last, c.nudges, c.draft) : null;
    if (sec) silence.current = setTimeout(() => {
      if (c.draft.trim()) return; // a draft arrived meanwhile: the timer is held, not fired (#279)
      c.nudges++; c.silences++;
      const stuck = !!c.pr && !!currentItem(c.pr) && !c.pr.last;
      fire(stuck ? { kind: "practice_stuck" } : { kind: "silence", seconds: sec });
    }, sec * 1000);
  };

  /** `started` gets the time the audio begins, or runs at the end if it never did. `speed` slows a hands-free replay.
   *  `track` appends the line to this turn's `lastSay` (a filler is not part of the turn); only the voice generation
   *  that still owns the mic resets the speaking state, so a cut line never resumes it during the next one (#32). */
  const voice = async (line: string, started?: (at: number) => void, speed?: number, track = true) => {
    if (!line.trim() || c.over) return;
    const gen = ++voiceGen.current;
    if (track) c.lastSay = c.lastSay ? `${c.lastSay} ${line}` : line;
    let fired = false;
    const go = (at = performance.now()) => { if (!fired) { fired = true; setEngine(speakingWith() ?? ""); started?.(at); } };
    c.speaking = true; mic.current?.pause(s.bargeIn); setTalking(true); // the mic would hear the tutor; with barge-in it only listens harder
    try { await speak(line, lang, { gender: ch.gender, kokoro: ch.kokoroVoice }, go, speed); } catch { /* the caption still shows it */ }
    finally {
      go(); // a piece cut before its audio began still reaches the caption/history (#32)
      if (gen !== voiceGen.current) return; // a newer line owns the mic and the caption; this one is over
      c.speaking = false; setTalking(false);
      c.spokeAt = performance.now();
      // The speakers are still ringing out when playback ends: resumed at once, the mic heard the tutor's last words
      // as the learner's (a second "hello"). ponytail: fixed 400 ms, measure the output latency if a headset still echoes.
      setTimeout(() => { if (gen === voiceGen.current && !c.speaking && !c.paused) mic.current?.resume(); }, RESUME_MS);
    }
  };

  /** Speaks a reply's sentences as they stream in (SPR-13): the first at once, the ones that came meanwhile as one piece.
   *  The caption grows as each piece starts playing. A filler (SPR-16) plays only before the first sentence, and the reply
   *  waits for it to finish; it is not captioned and not part of the history. */
  const speaker = () => {
    const q: string[] = [];
    let busy: Promise<void> | null = null, at = -1, cut = false;
    c.cut = () => {
      cut = true; q.length = 0;
      if (at >= 0) { c.hist = c.hist.map((m, i) => (i === at ? { ...m, cut: true } : m)); setMsgs(c.hist); }
    };
    const caption = (piece: string, t: number) => {
      if (at < 0) { mark("audio", t); push({ from: "tutor", text: piece, via: "voice" }); at = c.hist.length - 1; setThinking(false); return; }
      c.hist = c.hist.map((m, i) => (i === at ? { ...m, text: `${m.text} ${piece}` } : m)); setMsgs(c.hist);
    };
    const drain = async () => {
      while (q.length && !c.over && !cut) { const piece = q.splice(0).join(" "); await voice(piece, (t) => caption(piece, t)); }
      busy = null;
    };
    return {
      add: (line: string) => { if (cut) return; q.push(line); busy ??= drain(); },
      filler: (line: string) => { if (!busy && at < 0 && !cut) busy = voice(line, undefined, undefined, false).then(drain); }, // a filler is not part of the turn "repeat" replays
      end: () => busy ?? Promise.resolve(),
    };
  };

  /** One event → one reply, spoken while it streams. False when the model call failed. */
  const step = async (e: TutorEvent) => {
    if (!course || !enrollment || !profile || !unit) return false;
    if (e.kind.startsWith("practice_") && e.kind !== "practice_done" && !c.pr) return true; // the panel was closed meanwhile
    if (e.kind === "practice_read" && c.pr?.stage !== "reading") return true; // the learner moved on before the text was read
    const screen = c.pr; // what the learner was looking at when they spoke
    setThinking(true); setErr("");
    // The learner lines this reply answers (a merged turn can be several); captured before the await, since typing
    // during it queues more lines for the next reply.
    const ats = e.kind === "user_said" || e.kind === "user_typed" ? [...want.current] : [];
    const sp = speaker();
    c.lastSay = ""; // a new turn: "repeat" replays what the tutor says from here on (#32)
    setReplay("");
    let n = 0; // sentences handed to the speaker
    const onText = (raw: string) => {
      if (c.over) return false;
      const p = partialSay(raw), got = sentences(p.text, p.closed);
      for (; n < got.length; n++) { if (!n) mark("say"); sp.add(got[n]); }
      if (n) clearTimeout(slow);
      return n > 0;
    };
    const waiting = e.kind === "user_said" || e.kind === "user_typed" || e.kind === "practice_answer"; // the learner expects an answer
    const slow = waiting ? setTimeout(() => {
      const line = filler(lang, c.fills++);
      talk.current.event("slow", { kind: e.kind, afterMs: FILLER_MS, filler: line }); // the reply is late: the filler covers it
      sp.filler(line);
    }, FILLER_MS) : undefined;
    try {
      const facts = await about;
      const said = c.speech.filter((u) => u.words > 0);
      const mood = nextHint(c.mood, learnerState(said, (await usual) ?? baselineOf(said.slice(0, -RECENT))));
      c.mood = mood.prev;
      mark("req");
      const r = await tutorTurn({ course, level: enrollment.level, native: profile.native_lang, about: facts, coach: mood.hint, cue: await cue }, ch, unit, c.hist, c.notes, e, describePractice(c.pr, topics), onText);
      mark("llm");
      if (c.over) return true;
      rateTurns(ats);
      c.notes = r.notes.slice(0, NOTES_MAX); c.last = r; c.failed = null;
      if (r.correction.trim()) c.fixes.push(r.correction.trim());
      sentences(r.say, true).slice(n).forEach(sp.add); // the tail, or all of it if `say` came last
      setLast(r); setShowTr(false); setThinking(false);
      talk.current.event("reply", { who: "tutor", say: r.say, translation: r.translation, action: r.action, answer: r.answer, correction: r.correction, notesCount: r.notes.length });
      if (r.action === "start_practice") practiceOpen(false);
      if (r.action === "stop_practice") practiceClose();
      // `answer` only relays what the learner said; on app events the model sometimes invents a "next" and skips a step.
      // If the screen changed meanwhile (Next, a click), the answer was for the old one.
      const a = c.pr && c.pr === screen && (e.kind === "user_said" || e.kind === "user_typed") ? r.answer.trim() : "";
      const moveOn = a.toLowerCase() === "next";
      if (a && !moveOn) answerField(a);
      await sp.end();
      if (moveOn && c.pr === screen) answerField(a); // after the tutor has closed the step, not while it is still talking about it
      // The tutor has announced the reading; the app reads it aloud, then the tutor asks if it was understood.
      if (e.kind === "practice_item" && screen?.stage === "reading" && c.pr === screen && screen.set) { await voice(screen.set.reading.text); fire({ kind: "practice_read" }); }
      // The tutor has explained the answer: on to the next exercise, unless the learner already pressed Next.
      if (e.kind === "practice_answer" && c.pr === screen) advance();
      if (r.action === "end") finish();
      return true;
    } catch (x) {
      want.current = want.current.filter((i) => !ats.includes(i)); // no reply came: do not rate these lines on a later turn
      c.failed = e; setErr((x as Error).message); setThinking(false);
      talk.current.event("error", { kind: e.kind, message: (x as Error).message });
      return false;
    } finally {
      clearTimeout(slow); c.cut = null;
    }
  };

  /** Runs events one at a time; a waiting practice event goes first, learner input that arrived meanwhile is merged into one event. */
  const run = async (first: TutorEvent) => {
    c.running = true; clearSilence();
    // A queued "what does X mean" is a question the learner asked: it goes before the rest and is never dropped (#32).
    const nextAsk = (): TutorEvent | null => { const word = c.asks.shift(); return word ? { kind: "what_means", word } : null; };
    let e: TutorEvent | null = first;
    while (e && !c.over && (await step(e))) { e = nextAsk() ?? c.pending ?? mergeInput(c.queue.splice(0)); c.pending = null; }
    c.running = false;
    armSilence();
  };
  const fire = (e: TutorEvent) => {
    if (c.over || c.wrapping) return;
    // What the app itself asked for (mic, cam, practice, silence), as it happened: learner lines have their `turn`.
    if (e.kind !== "user_said" && e.kind !== "user_typed") talk.current.event("event", e);
    if (!c.running) return void run(e);
    if (e.kind === "user_said" || e.kind === "user_typed") c.queue.push(e);
    else if (e.kind.startsWith("practice_")) c.pending = e; // ponytail: only the latest practice event waits; the screen already shows the rest
    // silence and toggles while busy are dropped
  };
  const input = (kind: "user_said" | "user_typed", said: string, echo = false) => {
    if (isNoise(said)) { if (!c.running) armSilence(); return; }
    c.nudges = 0;
    const text = said.trim();
    // Hands-free (#32): a command is meta, not speech, so it never becomes a learner turn (no history, no scoring).
    // An utterance whose VAD start was under the tutor's voice takes today's path: it may be the tutor's own words.
    const heard = echo && kind === "user_said";
    const route = routeCommand(text, { handsfree: c.handsfree, echo: heard, speaking: c.speaking, busy: c.running, lastSay: c.lastSay });
    if (route.action !== "turn") {
      talk.current.event("command", route.action === "replay" ? { action: route.action, slow: route.slow }
        : route.action === "ask" ? { action: route.action, word: route.word } : { action: route.action, echo: heard });
      switch (route.action) {
        case "end": return sayGoodbye();
        case "ask": return askWhat(route.word);
        case "replay":
          setReplay(route.line); // the replay is spoken too: caption it, in case the first line went by
          return void voice(route.line, undefined, route.slow ? SPEED.slow : undefined, false).then(armSilence);
        case "drop": if (!c.running) armSilence(); return; // never a learner turn, and the call must not go quiet
      }
    }
    if (kind === "user_said") { c.draft = ""; setText(""); } // a voice answer supersedes a typed draft: keep the timer in step (#279)
    const via = kind === "user_said" ? "voice" : "text";
    push({ from: "me", text, via });
    const i = c.hist.length - 1;
    // `stt` keeps what the mic heard when trimming changed it, so a transcript can be matched against its turn.
    talk.current.event("turn", { who: "learner", index: i, via, text, ...(said === text ? {} : { stt: said }) });
    want.current.push(i); // scored after its reply arrives
    fire({ kind, text: said.trim() });
    if (c.over) want.current = want.current.filter((x) => x !== i); // dropped because the call ended: nothing will answer it
  };
  const retry = () => { const e = c.failed; c.failed = null; setErr(""); if (e) fire(e); };

  const practiceOpen = (byButton: boolean) => {
    if (c.pr) return;
    setPrErr(""); prTopic.current = null; setPractice(openPractice());
    if (byButton) fire({ kind: "practice_opened" });
  };
  const practiceClose = () => { setPractice(null); setPrLoading(false); setPrErr(""); prTopic.current = null; };
  const chooseTopic = async (tp: Topic) => {
    if (!course || !enrollment || !profile || c.pr?.stage !== "topics" || prTopic.current) return;
    prTopic.current = tp; setPrLoading(true); setPrErr("");
    try {
      const set = await loadPractice(enrollment.id, { course, level: tp.level, native: profile.native_lang }, tp.unit);
      if (c.over || c.pr?.stage !== "topics" || prTopic.current !== tp) return;
      setPractice(begin(c.pr, set));
      fire({ kind: "practice_item" });
    } catch (x) { if (prTopic.current === tp) setPrErr((x as Error).message); }
    finally { if (prTopic.current === tp) setPrLoading(false); }
  };
  const retryTopic = () => { const tp = prTopic.current; prTopic.current = null; if (tp) void chooseTopic(tp); };
  /** A click or a spoken answer on the exercise on screen; answers that match no option are ignored. */
  const submit = async (given: string) => {
    const st = c.pr, it = st && currentItem(st);
    if (!st || !it || c.judging) return;
    let judged: boolean | undefined;
    if (it.kind === "bank" && needsJudge(it, given, lang) && course && profile) {
      c.judging = true;
      // A failed AI call is not a wrong answer: nothing is graded, the learner just answers again.
      try { judged = (await judge({ course, level: prTopic.current?.level ?? enrollment?.level ?? "A1", native: profile.native_lang }, it.prompt, expected(it), given)).correct; }
      catch (e) { log.warn("judge", "failed", e); toast(t("lesson.checkFailed")); return; }
      finally { c.judging = false; }
      if (c.pr !== st) return; // the panel moved on meanwhile
    }
    const after = answer(st, given, judged, lang);
    if (!after.last || after === st) return;
    setPractice(after); c.nudges = 0;
    if (after.last.correct) c.pxp += PRACTICE_XP;
    // Reading questions make no sense without their text, so only warm-up exercises go to the mistakes review.
    else if (enrollment && st.stage === "warmup") db.addMistake(enrollment.id, it).catch(() => {}); // ponytail: a lost mistake row only weakens later review
    sfx(after.last.correct ? "ok" : "bad");
    fire({ kind: "practice_answer", ...after.last });
  };
  const advance = () => {
    if (!c.pr || c.pr.stage === "topics") return; // a late reply after the panel was reopened
    c.queue.length = 0; // input queued for the old screen would be graded against the new one; it stays in the history
    const n = next(c.pr);
    if (n.stage === "done") { practiceClose(); return fire({ kind: "practice_done", score: n.score, total: n.total }); }
    setPractice(n); fire({ kind: "practice_item" });
  };
  /** The tutor's `answer` field: a topic title, "next", or the learner's spoken answer. */
  const answerField = (a: string) => {
    const st = c.pr!;
    if (st.stage === "topics") { const tp = findTopic(topics, a, lang); if (tp) void chooseTopic(tp); }
    else if (a.toLowerCase() === "next") { if (st.stage === "reading" || st.stage === "discussion") advance(); }
    else void submit(a);
  };

  /** Starts listening; false when it could not, so a caller that needs it (hands-free) can leave its mode off.
   *  A start already in flight is shared, never opened twice. */
  const micStart = (announce: boolean) => {
    micOpen.current ??= (async (): Promise<boolean> => {
      c.micStarting = true;
      try {
        const m = await listen(lang, {
          utterance: (x, m) => {
            if (m) { c.speech.push(m); talk.current.event("speech", m); }
            const heard = c.echoes.shift() ?? false; // the VAD start's echo flag travels with its own transcript (#32)
            input("user_said", x, heard);
          },
          speech: () => {
            // The VAD start happened under the tutor's voice or just after playback: this utterance may be the tutor heard
            // through the speakers, so it is never a command (#32). One flag per utterance: a transcript can land after
            // the next utterance has already started.
            c.echoes.push(c.speaking || performance.now() - c.spokeAt < ECHO_MS);
            clearSilence(); // the learner started talking: no nudge mid-sentence
            if (c.speaking && s.bargeIn) { c.cut?.(); stopSpeaking(); } // ...over the tutor: the tutor stops (SPR-17)
          },
          level: (r) => ring.current?.style.setProperty("--level", String(Math.min(1, r * 10))),
          error: (x) => { talk.current.event("error", { where: "stt", message: x.message }); toast(x.message); if (!c.running) armSilence(); },
        }, s.speechOn ? profile?.native_lang : undefined); // voice analysis off: nothing measured, saved or adapted to
        if (c.over) { void m.stop(); return false; }
        c.paused = false; setMicPaused(false); // a new listener starts listening, however the last one was left
        if (c.speaking) m.pause(s.bargeIn); // turned on mid-speech: the tutor's voice would be heard
        mic.current = m; c.micOn = true; setMicOn(true);
        if (announce) fire({ kind: "mic", on: true });
        else if (!c.running) armSilence();
        return true;
      } catch { setMicBlock("tutor.micDenied"); return false; }
      finally { c.micStarting = false; }
    })().finally(() => { micOpen.current = null; });
    return micOpen.current;
  };
  const micStop = () => {
    c.micOn = false; setMicOn(false); c.paused = false; setMicPaused(false); clearSilence();
    c.echoes.length = 0; // VAD starts from the stopped listener must not mark later utterances (#32)
    ring.current?.style.setProperty("--level", "0");
    const m = mic.current; mic.current = null;
    return m?.stop();
  };
  const toggleMic = () => {
    if (micOn) { c.muted = true; void micStop(); fire({ kind: "mic", on: false }); }
    else { c.muted = false; void micStart(true); }
  };

  /** Holds the mic so practising a sentence aloud doesn't reach the tutor; resuming hands it back (barge-in still on). */
  const hold = () => {
    c.paused = !c.paused; setMicPaused(c.paused);
    if (c.paused) { mic.current?.pause(); clearSilence(); ring.current?.style.setProperty("--level", "0"); }
    else if (c.speaking && s.bargeIn) { mic.current?.resume(); mic.current?.pause(true); } // resumed mid-speech: strict listen, so only clearly speaking cuts in
    else if (c.speaking) mic.current?.pause(); // resumed mid-speech: the tutor's voice would be heard
    else mic.current?.resume();
  };

  /** The ten-minute timer only runs while hands-free is on; turning the mode off gives the time back (#32). */
  const armAutoEnd = () => {
    clearTimeout(autoEnd.current);
    autoEnd.current = setTimeout(finish, HANDS_FREE_MS);
    setEndsAt(Date.now() + HANDS_FREE_MS);
  };
  const disarmAutoEnd = () => { clearTimeout(autoEnd.current); autoEnd.current = undefined; setEndsAt(0); };

  /** Hands-free (#32): voice commands on, and the touch controls the mode doesn't need go away. The learner's own mute
   *  stays respected; a mic that was never opened is tried once, and a failed start leaves the mode off with a toast. */
  const toggleHandsfree = async () => {
    if (c.handsfree) {
      c.handsfree = false; setHandsfree(false); disarmAutoEnd();
      talk.current.event("handsfree", { on: false });
      return;
    }
    c.handsfree = true; setHandsfree(true);
    talk.current.event("handsfree", { on: true });
    setDrawer(false);
    if (c.pr) practiceClose(); // its panel would have no close button once hands-free hides it
    if (!c.micOn && !c.muted) {
      const ok = await micStart(false);
      if (!ok) {
        c.handsfree = false; setHandsfree(false);
        talk.current.event("handsfree", { on: false, failed: "mic" });
        toast(t("tutor.micDenied"));
        return;
      }
    }
    if (!c.handsfree) return; // switched off while the mic opened: the mode stays off and no ten-minute timer starts
    armAutoEnd();
    armSilence();
  };

  const camStop = () => { cam.current?.getTracks().forEach((x) => x.stop()); cam.current = null; setCamOn(false); };
  const toggleCam = async () => {
    if (cam.current) { camStop(); return fire({ kind: "cam", on: false }); }
    if (c.camStarting) return;
    c.camStarting = true;
    try {
      const st = await navigator.mediaDevices.getUserMedia({ video: true });
      if (c.over) return void st.getTracks().forEach((x) => x.stop());
      cam.current = st; setCamOn(true); fire({ kind: "cam", on: true });
    }
    catch { setCamOk(false); }
    finally { c.camStarting = false; }
  };

  /** The call is over: stop the devices, record the result, show the end screen. */
  const endCall = () => {
    if (c.over) return;
    c.over = true; c.wrapping = false; want.current = [];
    clearTimeout(autoEnd.current); setEndsAt(0);
    clearTimeout(wrapCap.current); wrapCap.current = undefined;
    clearTimeout(byeTimers.current.cap); clearInterval(byeTimers.current.tick); byeTimers.current = {};
    void micStop(); camStop(); stopSpeaking();
    talk.current.close(); // the call is over: write what the log still holds (scoring may still land, and is dropped)
    const mine = c.hist.filter((m) => m.from === "me").length;
    const clean = Math.max(0, mine - c.fixes.length);
    const xp = (mine * 5 + clean * 5 + c.pxp + (Date.now() - started.current >= BONUS_MS ? 20 : 0)) * xpMult(s);
    if (xp) { setS((s) => recordSession(s, { xp, gems: 0, kind: "practice" }, today())); gainXp(xp); }
    if (profile && xp) void db.addCharacterXp(profile.id, who, xp)
      .then((rel) => {
        if (rel?.leveledUp) toast(t("roleplay.levelUp", { name: ch.name, level: rel.level }));
        return reloadRelationships(); // the card's ring and "New" mark read this
      })
      .catch(() => {}); // #225: background, never delays the end screen
    sfx("done");
    setResult({ xp, gems: 0, fixes: [...c.fixes] });
    if (profile && c.speech.length) void db.saveSpeechSession(profile.id, enrollment?.id ?? null, summarize(c.speech, c.silences), { ...FREE_CONTEXT, mode: "tutor", topicFamiliarity: "prepared" }, null, who).catch(() => {});
    if (profile && remembersLearner(ch)) void rememberSession(profile.id, profile.native_lang, "tutor", inlineName(ch), c.hist.map((m) => ({ from: m.from === "me" ? "me" : "other", text: m.text })), who)
      .then((n) => { if (n) toast(t("memory.saved", { count: n })); });
  };

  /** Waits for the tutor's current speech to end (or `ms`), then silences it once, so the recap starts from silence and
   *  never cuts a goodbye mid-word (#32). */
  const settleSpeech = async (ms: number) => {
    c.cut?.(); // no further sentence of the turn starts while the recap waits
    const until = performance.now() + ms;
    while (c.speaking && performance.now() < until) await new Promise((ok) => { setTimeout(ok, 100); });
    stopSpeaking(); // once, deliberately: the goodbye may have ended or hit its cap, either way the recap starts clean
  };

  /** The hands-free end (#32): the session's corrections said aloud in the learner's native language, then the result.
   *  The model call and its speech have separate budgets (8 s, then 12 s), so a slow model never eats the audio time and
   *  nothing holds the end screen; a failed call still leaves the corrections on it. */
  const wrapUp = async () => {
    c.wrapping = true;
    c.queue.length = 0; c.pending = null; c.asks.length = 0;
    void micStop();
    wrapCap.current = setTimeout(endCall, RECAP_MS);
    let line = "";
    try { line = await callRecap(profile?.native_lang ?? "en", c.fixes); }
    catch (e) { log.warn("tutor", "the spoken recap failed; the end screen still lists the corrections", e); }
    clearTimeout(wrapCap.current); wrapCap.current = undefined;
    if (c.over) return;
    if (!line) return endCall();
    await settleSpeech(GOODBYE_MS); // the goodbye gets to finish (or its own cap fires) before the recap speaks
    if (c.over) return;
    wrapCap.current = setTimeout(endCall, RECAP_SPEECH_MS);
    try { await voice(line, undefined, undefined, false); } catch { /* the end screen's list is the fallback */ }
    clearTimeout(wrapCap.current); wrapCap.current = undefined;
    endCall();
  };

  /** Ends the call: in hands-free with corrections, after the spoken recap; otherwise at once. */
  const finish = () => {
    if (c.over || c.wrapping) return;
    if (c.handsfree && c.fixes.length) return void wrapUp();
    endCall();
  };
  /** Hands-free "stop": the tutor says a short goodbye first, then the call ends — capped, so a late or failed reply
   *  can never keep the learner on the line (#32). */
  const sayGoodbye = () => {
    if (c.over) return;
    let done = false;
    const stop = () => {
      if (done) return; done = true;
      clearTimeout(byeTimers.current.cap); clearInterval(byeTimers.current.tick); byeTimers.current = {};
      finish();
    };
    byeTimers.current.cap = setTimeout(stop, GOODBYE_MS);
    byeTimers.current.tick = setInterval(() => { if (!c.running && !c.speaking) stop(); }, 100);
    c.queue.length = 0; c.asks.length = 0; // the goodbye is the last turn: queued input goes with the call
    void micStop(); // and nothing new can be heard while it is said
    if (c.running) c.pending = { kind: "voice_stop" }; else fire({ kind: "voice_stop" });
  };
  /** A "what does X mean" asked while the tutor is busy: queued for its own turn, never dropped, never a learner turn. */
  const askWhat = (word: string) => {
    if (c.running) { c.asks.push(word); return; }
    fire({ kind: "what_means", word });
  };
  const end = () => (c.hist.some((m) => m.from === "me") || c.pxp ? finish() : quit());

  useEffect(() => {
    c.over = false; // StrictMode mounts twice: the first cleanup must not end the call
    talk.current = openTalk(talkId, {
      source: "tutor", character: ch.name, course: course?.name, level: enrollment?.level,
      native: profile?.native_lang, provider: ai?.provider, model: ai?.model,
    });
    if (!c.opened) {
      c.opened = true;
      sttReady().then((ok) => {
        setSttOk(ok); // hands-free waits for this answer before it can be turned on (#32)
        if (ok && s.speakOn) return micStart(false);
        setMicBlock(ok ? "stt.off" : "stt.unavailable");
      });
      fire({ kind: "start" });
    }
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearInterval(tick); clearTimeout(autoEnd.current); clearTimeout(wrapCap.current); clearTimeout(byeTimers.current.cap); clearInterval(byeTimers.current.tick); c.over = true; clearSilence(); void mic.current?.stop(); mic.current = null; camStop(); stopSpeaking(); talk.current.close(); };
  }, []);
  // New messages, or the list just opened: show the newest at the bottom.
  useEffect(() => { chat.current?.scrollTo(0, chat.current.scrollHeight); }, [msgs, drawer]);

  const faceState: FaceState = thinking ? "thinking" : talking ? "talking" : "idle";
  const micLabel = t(micOn ? "tutor.micOff" : "tutor.micOn"), camLabel = t(camOn ? "tutor.camOff" : "tutor.camOn");
  const holdLabel = t(micPaused ? "tutor.resumeListening" : "tutor.pauseListening");
  // Captions show only each side's latest line, on its own card: the face stays visible, and a learner who missed it has to ask.
  const spoken = msgs.filter((m) => m.via === "voice" && spokenText(m)); // ponytail: the tutor only speaks for now; a "message" action would add tutor lines to `typed`
  const lastTutor = spoken.filter((m) => m.from === "tutor").pop(), lastMine = spoken.filter((m) => m.from === "me").pop();
  const lastMineAt = lastMine ? msgs.lastIndexOf(lastMine) : -1;
  const typed = msgs.filter((m) => m.via === "text"); // ponytail: the tutor only speaks for now; a "message" action would add tutor lines to `typed`
  const latestMe = msgs.filter((m) => m.from === "me").pop(); // the tutor's last correction is about this line
  const scoreItems: ScoreItem[] = Object.entries(scores)
    .map(([i, score]) => {
      const m = msgs[+i];
      return { turn: +i, text: m?.text ?? "", score, corrected: !!m && m === latestMe && !!last?.correction.trim() };
    })
    .filter((x) => x.text);
  const send = () => { if (text.trim()) { c.draft = ""; input("user_typed", text); setText(""); } };
  const prLabel = t(pr ? "tutor.practiceClose" : "tutor.practice");
  const capLabel = t(captions ? "tutor.transcriptOff" : "tutor.transcriptOn");
  const hfWhy = micBlock ?? (sttOk ? null : "tutor.micChecking"); // the hands-free toggle's reason, when it can't be used
  let body: React.ReactNode, footer: React.ReactNode;
  if (result) {
    body = <>
      <Done title={t("tutor.done")} r={result} />
      {result.fixes.length > 0 && <div className="call-fixes">
        <h3>{t("tutor.corrections")}</h3>
        {result.fixes.map((f, i) => <p key={i} className="call-fix small" dir={nativeDir(profile?.native_lang)}><Icon name="spark" /> {f}</p>)}
      </div>}
      <ScoreSummary items={scoreItems} />
    </>;
    footer = <><span /><button className="btn btn-primary" onClick={quit}>{t("lesson.end")}</button></>;
  } else {
    body = err ? <Failed msg={err} retry={retry} quit={quit} /> : (
      <div className={`call-grid${pr ? " practice-open" : ""}`} style={enrollment ? biomeVars(enrollment.level) : undefined}>
        {pr && <PracticePanel pr={pr} topics={topics} loading={prLoading} error={prErr} lang={lang} native={profile?.native_lang}
          onTopic={(tp) => void chooseTopic(tp)} onAnswer={submit} onNext={advance} onHint={() => fire({ kind: "practice_stuck" })}
          onRetry={retryTopic} onClose={practiceClose} />}
        <section className="call-pane tutor" aria-label={ch.name}>
          <Face spec={ch.face} color={ch.color} label={ch.name} state={faceState} scene={who} image={ch.avatar} sceneImage={ch.scene} art={ch.art} />
          <b className="call-name">{ch.name}</b>
          {talking && engine && <small className="muted small" role="status">{t("ai.speakingWith", { engine: t(`voice.engine.${engine}`) })}</small>}
          {last?.correction.trim() && <p className="call-fix small" dir={nativeDir(profile?.native_lang)}><Icon name="spark" /> {last.correction}</p>}
          {captions && lastTutor && !replay && <div className="call-transcript" lang={lang} aria-live="polite">
            <button className="call-line" onClick={() => setShowTr((v) => !v)}><span dir={dirOf(lang)}><Words text={spokenText(lastTutor)} lang={lang} /></span>{showTr && last?.translation && <small dir={nativeDir(profile?.native_lang)}>{last.translation}</small>}</button>
          </div>}
          {replay && <div className="call-transcript" lang={lang} dir={dirOf(lang)} aria-live="polite">
            <p className="call-line">{replay}</p>
          </div>}
        </section>
        <section className="call-pane me" ref={ring} aria-label={profile?.name}>
          {camOn
            ? <video className="call-video" autoPlay muted playsInline ref={(el) => { if (el && el.srcObject !== cam.current) el.srcObject = cam.current; }} />
            : profile && <Avatar p={profile} size={96} />}
          {profile && <b className="call-name">{profile.name}</b>}
          {captions && lastMine && <div className="call-transcript" lang={lang}>
            <p className="call-line" dir={dirOf(lang)}>{spokenText(lastMine)}</p>
            {scores[lastMineAt] && <ScoreBadge score={scores[lastMineAt]} corrected={lastMine === latestMe && !!last?.correction.trim()} />}
          </div>}
        </section>
        {drawer && <section className="call-drawer" aria-label={t("tutor.message")}>
          <div className="od-row call-drawer-head">
            <h3>{t("tutor.message")}</h3>
            <button className="btn btn-ghost" onClick={() => setDrawer(false)} aria-label={t("tutor.hideMessages")} data-tip={t("tutor.hideMessages")}><Icon name="down" /></button>
          </div>
          <div className="chat" ref={chat}>
            {typed.length ? typed.map((m) => {
              const i = msgs.lastIndexOf(m);
              return (
                <div key={i} className="bubble me" lang={lang}>
                  <span dir={dirOf(lang)}>{m.text}</span>
                  {scores[i] && <ScoreBadge score={scores[i]} corrected={m === latestMe && !!last?.correction.trim()} />}
                </div>
              );
            }) : <p className="small muted">{t("tutor.noMessages")}</p>}
          </div>
          <form className="od-row" style={{ "--od-gap": "var(--s-3)" } as React.CSSProperties} onSubmit={(e) => { e.preventDefault(); send(); }}>
            <input className="input od-fill" lang={lang} dir={dirOf(lang) && "auto"} value={text} autoFocus aria-label={t("roleplay.message")} placeholder={t("tutor.placeholder")}
              onChange={(e) => { setText(e.target.value); c.draft = e.target.value; if (!c.running) armSilence(); }} />
            <button className="btn btn-primary" type="submit" disabled={!text.trim()} aria-label={t("tutor.send")} data-tip={t("tutor.send")}><Icon name="send" /></button>
          </form>
        </section>}
      </div>
    );
    footer = (
      <div className="call-bar" style={enrollment ? biomeVars(enrollment.level) : undefined}>
        {handsfree && <p className="call-hint small muted">
          {t(micOn ? "tutor.handsfreeHint" : "tutor.handsfreeMuted")}
          {endsAt > 0 ? ` · ${t("tutor.handsfreeLeft", { time: timeLeft(endsAt, now) })}` : ""}
        </p>}
        <button className={`call-btn${handsfree ? " on" : ""}`} disabled={!!hfWhy} onClick={toggleHandsfree} aria-pressed={handsfree}
          aria-label={hfWhy ? `${t("tutor.handsfree")} — ${t(hfWhy)}` : t("tutor.handsfree")} data-tip={hfWhy ? t(hfWhy) : t("tutor.handsfree")}><Icon name="headphones" /></button>
        {!handsfree && <>
          <button className={`call-btn${drawer ? " on" : ""}`} onClick={() => setDrawer((d) => !d)} aria-pressed={drawer} aria-expanded={drawer} aria-label={t("tutor.message")} data-tip={t("tutor.message")}><Icon name="chat" /></button>
          <button className={`call-btn${captions ? " on" : ""}`} onClick={() => setCaptions((v) => !v)} aria-pressed={captions} aria-label={capLabel} data-tip={capLabel}><Icon name="captions" /></button>
          <button className={`call-btn${pr ? " on" : ""}`} onClick={() => (pr ? practiceClose() : practiceOpen(true))} aria-pressed={!!pr} aria-label={prLabel} data-tip={prLabel}><Icon name="book" /></button>
        </>}
        <button className={`call-btn${micOn ? " on" : " off"}`} disabled={!!micBlock} onClick={toggleMic} aria-pressed={micOn} aria-label={micLabel} data-tip={micBlock ? t(micBlock) : micLabel}><Icon name="mic" /></button>
        {!handsfree && <button className={`call-btn${micPaused ? " on" : " off"}`} disabled={!micOn} onClick={hold} aria-pressed={micPaused} aria-label={holdLabel} data-tip={holdLabel}><Icon name={micPaused ? "play" : "pause"} /></button>}
        <button className={`call-btn${camOn ? " on" : " off"}`} disabled={!camOk} onClick={toggleCam} aria-pressed={camOn} aria-label={camLabel} data-tip={camOk ? camLabel : t("tutor.camDenied")}><Icon name={camOn ? "video" : "camera-off"} /></button>
        <button className="call-btn end" onClick={end} aria-label={t("tutor.end")} data-tip={t("tutor.end")}><Icon name="phone" /></button>
      </div>
    );
  }
  return <Shell label={ch.name} progress={result ? 100 : Math.min(100, ((now - started.current) / BONUS_MS) * 100)} onClose={askQuit} body={body} footer={footer} />;
}
