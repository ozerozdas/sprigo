# Plan: step-by-step profile creation (Q2 from the UI polish plan)

Decided 2026-12-29: split the first-run profile form into one question per screen. Branch: `feature/ui-polish`
(continue there; do not push). Two milestones, each committed on its own, each with `pnpm test`, `pnpm build`
and `pnpm test:e2e` green.

## Today

- `src/screens/Profiles.tsx:58` `ProfileForm({ initial, onDone })`. Without `initial` it creates a profile; with
  `initial` it edits one (Settings → Edit profile, `src/screens/Settings.tsx:631`, in a sheet).
- Create mode fields, in order: Name (required, max 24) + Colour (default `COLORS[0]`), App language
  (`i18n.changeLanguage`, applies at once), Native language (`NATIVE`, default from UI language), First course
  (radio cards, default first course ≠ native), Learning goal (`LearningGoalPicker`, default `everyday`),
  PIN (optional, 4 digits). Submit: `createProfile(p, courseIso, goal)` in `src/store.tsx:253`.
- Rendered by `ProfileGate` (`Profiles.tsx:202`) inside a `.card`, under the page heading
  "Create your profile" (`profiles.welcome`) or `profiles.newTitle`. `onDone` (Cancel) only when other profiles exist.
- e2e: 18 specs each define their own `onboard()` that fills Name, picks a course in the "First course" radiogroup
  and clicks "Create profile": a11y, app, cefr (course by name), courseBadges, devlogs, feedback, flow, handsfree,
  learningGoal (also picks a goal and asserts the Everyday default), listening, mic (inline, not a helper),
  notes, quickNote, reference, relationship, tutor-repo, tutors, wrapped. Also: `courseBadges.spec.ts:43,63`
  inspect the course picker; `csp.spec.ts:60` and `dev-state.spec.ts:30-54` only wait for the heading.
  No shared helper exists; `e2e/fixtures/test.ts` is the shared base.

## Milestone A — shared e2e helper, no app change

A1. New `e2e/fixtures/profile.ts`:

```ts
import { expect, type Page } from "./test";

export type NewProfile = { name?: string; course?: string | RegExp; exactCourse?: boolean; goal?: string };

/** Fills the new-profile form and creates the profile. The only place specs know the form's shape. */
export async function createProfile(page: Page, { name = "Ada", course = /Spanish/, exactCourse, goal }: NewProfile = {}) {
  await expect(page.getByRole("heading", { name: "Create your profile" })).toBeVisible();
  await page.getByLabel("Name").fill(name);
  await page.getByRole("radiogroup", { name: "First course" }).getByRole("radio", { name: course, exact: exactCourse }).click();
  if (goal) await page.getByRole("radiogroup", { name: "Learning goal" }).getByRole("radio", { name: goal }).click();
  await page.getByRole("button", { name: "Create profile" }).click();
}
```

A2. In each of the 18 specs replace only the fill-and-create lines with `await createProfile(page, …)`
(keep each spec's `page.goto("/")` and everything after the click). cefr passes `{ course: courseName, exactCourse: true }`;
learningGoal keeps its Everyday-default assertion before calling `createProfile(page, { goal })`.
Specs that do not wait for the heading today (cefr, feedback, handsfree, mic, notes, quickNote) now do; that is fine.

A3. Acceptance: no file under `src/` changed; `pnpm test:e2e` 124 passed; `grep -l '"Create profile"' e2e/*.spec.ts`
lists no spec. Commit: `e2e: one shared createProfile helper for the new-profile form`.

## Milestone B — the wizard (create mode only; edit mode stays one form)

B1. `src/screens/Profiles.tsx`: split `ProfileForm` create mode into steps. Keep one `<form>` and all state where
it is; render only the current step's fields. Steps:

| # | id | Content | Next enabled when |
|---|----|---------|-------------------|
| 1 | `you` | Avatar + Name + Colour | name trimmed non-empty |
| 2 | `language` | App language select + Native language select | always |
| 3 | `course` | First course radio cards (or `profiles.noCourses`) | a course is chosen |
| 4 | `goal` | `LearningGoalPicker` | always (default everyday) |
| 5 | `pin` | PIN input, then the "Create profile" primary button | PIN empty or 4 digits |

- Above the fields: `<p className="muted small">` "Step {{n}} of {{total}}" (`profiles.step`) and
  `<div className="progress-track"><div className="progress-fill green" style={{ width }} /></div>`
  (existing classes, `Update.tsx:77`), plus an `<h2 tabIndex={-1}>` step title that receives focus on every step
  change (`useEffect` on step) so screen readers announce it.
- Buttons: steps 1–4 a primary "Next" (`profiles.next`); steps 2–5 a ghost "Back" (`profiles.back`) that keeps all
  values; existing Cancel (`onDone`) stays on every step when present.
- Enter: the form's `onSubmit` advances when not on the last step (only if that step is valid), creates on the last.
- The Name input keeps `autoFocus` on step 1 only.
- Edit mode (`initial` set) renders exactly as today: no steps, no progress.

B2. Locales: add `profiles.step` ("Step {{n}} of {{total}}"), `profiles.next` ("Next"), `profiles.back` ("Back"),
and step titles `profiles.stepYou` ("What should we call you?"), `profiles.stepLanguage` ("Your languages"),
`profiles.stepCourse` ("What do you want to learn?"), `profiles.stepGoal` ("Why are you learning?"),
`profiles.stepPin` ("Lock your profile?") to `en.json` and `tr.json` (Turkish written properly), and the English text
to the other locales (`src/locales.test.ts` requires the same key set). Check `next`/`back` keys do not already
exist under another namespace before adding (reuse if they do).

B3. `e2e/fixtures/profile.ts`: walk the steps — fill Name, Next, Next (languages untouched), pick course, Next,
optional goal, Next, Create profile. No spec file changes except: `courseBadges.spec.ts` (go to the course step
before inspecting the picker: Name, Next, Next) and `learningGoal.spec.ts` (its Everyday-default check moves after
reaching the goal step; give the helper an optional `beforeGoal?: () => Promise<void>` hook rather than duplicating
the walk).

B4. New tests in `e2e/app.spec.ts` (or a new `e2e/profileWizard.spec.ts`):
- Next is disabled on step 1 until a name is typed; Enter in Name advances to step 2.
- Back from step 4 to step 1 keeps name, course and goal.
- Focus lands on each step heading; "Step 3 of 5" is shown.
- axe has no violations on each step (follow `a11y.spec.ts` style).
- Edit profile from Settings still shows the single form with Save.

B5. Acceptance: `pnpm test`, `pnpm build`, `pnpm test:e2e` all pass; manual check at 390px and desktop: one
question per screen, no layout jump of the card, dark theme readable. Commit:
`Profiles: create a profile one question per screen`.

## Out of scope
- Changing where a new profile lands (stays `#settings` without AI; see UI polish step 8).
- Edit-profile sheet layout, PIN sheet, profile picker.
- Any new dependency or stepper component library.

## Risks
- `i18n.changeLanguage` on step 2 re-renders labels mid-flow; the helper must not change language.
- Specs that match `page.getByLabel("Name")` elsewhere (tutor forms) are untouched because the helper is only
  used for the profile form.
