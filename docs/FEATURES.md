# Features

- **Structured courses:** English, Spanish, French, German, Turkish and Hungarian, A1 → C2, Dutch A1 to C1, and starter A1 courses in Italian, Portuguese, Romanian, Persian and Russian. Russian answers accept ё or е, and Russian A1 includes a present-tense conjugation drill. Generated Persian text and answers stay Persian, not Arabic: Arabic letter forms are folded and Arabic-only answers are dropped. 50+ steps per level, a harvest basket at the end of each unit and a checkpoint at the end of each level. Each unit has a guidebook in your own language, and a unit or level test lets you skip ahead.
- **Course badges:** the course picker marks courses a person has reviewed with a **Native speaker** or **Tutor** badge (with the reviewer and date on hover). Each card shows the flag with a landmark illustration. The first-course choice when creating a profile also shows a `~NN%` accuracy chip from automatic rule checks over sampled exercises with the recommended model; the percentage is approximate, not human grading.
- **AI-generated lessons:** translate, fill in the blank, match, listen, word bank, error correction and more. Lessons adapt to your recent mistakes, and a harder Mastery version turns a finished lesson gold.
- **Live lesson:** a video-call style lesson with one of six animated tutors who talks with you, with live captions. You can cut in while the tutor is speaking, or pause the microphone while you practise a sentence aloud. Open the practice panel to do exercises together while the tutor follows along.
- **Hands-free live lesson:** switch on **Hands-free** in the call bar and the lesson carries itself — say “repeat”, “slower”, “stop”, or ask what a word means, and the mic stays open between turns. Silence nudges keep the conversation going, the session ends itself after ten minutes (or when you say “stop”), and a short spoken recap of the session's corrections plays in your own language before the result. The touch controls stay one tap away when you switch it off.
- **Sprigo gets to know you:** after a conversation it keeps a few facts about you (interests, goals, what you find hard) and uses them in later lessons. You can see, edit or forget them, or turn memory off.
- **Speaking coach:** live lessons measure how you speak (response time, pauses, answer length, switching to your own language), the tutor adapts during the call, and your profile shows your progress. No audio is recorded.
- **Speaking:** speech recognition runs inside the app (whisper.cpp), with no extra service to install. Deepgram and any OpenAI-compatible transcription endpoint are optional alternatives, and **Try it** lets you check it with your own voice.
- **Natural voices:** besides the system voice, Piper (fast, local) and Kokoro (most natural, English only) run on your machine and are downloaded on first use.
- **Stories and roleplay:** chat or call characters in real-life scenes, and get corrections as you go. A rehearsal plays someone you actually need to talk to, with optional reference material — paste a job ad, an agenda or a plan, or pick a PDF — that the character knows as untrusted data.
- **Listening:** a two-voice dialogue with a comprehension quiz, and a graded 3–5 minute episode at your level with transcript, speed control (0.7×–1.2×) and questions. Episodes keep playing in the background with a mini-player while you move around the app; generated audio is cached in memory only.
- **Practice hub:** fix your mistakes, speaking and listening practice, your word list, Match Madness, a timed challenge, and the units, guidebooks and stories you saved.
- **Your garden:** a tree that grows with your lessons, stays green while you keep your streak (days of roots) and grows a fruit for every level you pass. Each level has its own landscape, from meadow to summit.
- **Gamification:** XP, coins, drops, daily quests, a shop, friends and a local league. Drops are optional: tap the drop counter to read what they are and turn them off, or turn them off and keep going when you run out. A **Game elements** switch in Settings turns the whole game layer off — coins, drops, harvest baskets, leagues, the shop and Mastery hide, and greenhouse items and XP boosts pause, while XP, roots and daily progress stay. Its gear opens the drops switch while game elements are on. You pick Playful or Plain once when you start, and can change it anytime. With game elements off, the rail's top card labels the course and days of roots it still shows.
- **Spri the moon rabbit:** the mascot greets you on the splash screen, sits beside the sidebar logo, cheers a passed lesson and comforts a failed one, and fills the new app icon.
- **Use it on your phone:** turn on **Settings → Use on your phone** and scan the code to open Sprigo in your phone's browser over [Tailscale](https://tailscale.com). Your data, speech recognition and Ollama stay on the computer, and the phone can't change the computer's AI, speech or voice settings. Details in [MOBILE.md](MOBILE.md).
- **Private by default:** your progress stays in a local SQLite database with daily backups, and API keys are kept in the system keychain. You can move the data folder (for example to a synced folder), or export and import it. Several profiles can share one computer, optionally with a PIN. With a cloud AI provider, Settings shows the tokens used per month.
- **Developer mode (desktop only):** tap the version in **Settings → Profile** seven times to reveal a hidden switch. Turned on, it writes local logs to `<dataDir>/logs`: one talk log per live lesson or chat (what was said, the prompt the model saw, where the time went) and a daily app log of warnings and errors, as JSONL you can read in the app, copy, or open in the data folder. No audio is ever written, API keys and token-shaped strings are redacted before a line is written, files are deleted after 14 days, and nothing leaves the computer. Turns taken through the phone companion are not logged.
- **Feedback and surveys:** send feedback from **Settings → Send feedback**, or open a GitHub issue. After three completed lessons, a one-time card on the Learn screen offers to share feedback (any action records it on the device; it stays away while a survey is active, with survey checks off, or while a sheet is open). An optional short survey can sit in the Learn rail (you can turn the check off in Settings); several are asked one after another, each with a skip button.
- Reminders, light and dark themes, and an interface in English, Turkish, German, French, Spanish, Hungarian or Russian.
- Automatic in-app updates.

## Screenshots

| Live lesson | Practice together |
| --- | --- |
| ![Live lesson](screenshots/live.jpg) | ![Practice together](screenshots/practice.jpg) |

| Lessons | Roleplay chat |
| --- | --- |
| ![Lesson](screenshots/lesson.jpg) | ![Roleplay](screenshots/roleplay.jpg) |

| AI provider | Text to speech |
| --- | --- |
| ![AI provider](screenshots/ai.jpg) | ![Text to speech](screenshots/voice.jpg) |
