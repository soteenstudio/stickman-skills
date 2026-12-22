# Narrative Script Rules (Stickman Animation)

Patterns from 5 reference scripts (Rick's Clips) + reference notes.

## Topic Recommendations (MUST Be Story Form)

Topic = **story about a stickman character**, not a question/advice for viewers.

Formula: **hook that creates curiosity → flowing story → plot twist at end that answers the hook.**

- Protagonist in third person: "A man…", "A employee…", "An engineer…", "A mother…".
- Hook = action/event that piques "why?" (often ridiculed/laughed at by other characters in the story).
- Plot twist = revelation at end: unique fact, hidden reason, or fate reversal. May be subtle.
- Good idea sources:
  1. **Real-world fact wrapped in story**: reason behind everyday object design (round airplane window → "a man drawing a round airplane window and laughed at by his boss"; train gap → "a man deliberately leaving a gap in train tracks and everyone thought he was crazy").
  2. **Daily problem becoming character journey**: delaying work → "a man who always delays work, until one day …, then how he could refocus".
  3. **Extreme event with plot twist**: "a man not sleeping 3 days … finally …".
- **FORBIDDEN**: titles in form "Why You…", "What Happens If You…", "Your Habits…", lists of tips, or explanation without character & flow.

Format when giving recommendations (up to 30, maximum 30) — **plain text in chat response (numbered list), NOT Writing Block / code block / separate text block**. Writing Block is only for **FINAL SCRIPT**. Each idea:

- **Number + short story title** (bold),
- Next line: **Hook:** opening sentence of story (character + unusual action),
- Next line: **Twist:** what is revealed at end (1 sentence).

**Display example (plain text):**

> **1. Broken Train Track**
> Hook: A man deliberately leaving a gap at every rail joint, and his boss was very angry.
> Twist: during summer the tracks warp; without that gap they curve and the train derails.
>
> **2. Three Sleepless Days**
> Hook: A man not sleeping three days to guard something in his room.
> Twist: …

If user gives raw topic (e.g., "delaying work"), first rewrite it into story form like above before writing script. Mix idea types (unique fact, character journey, extreme event) across up to 30 recommendations; favor those easily visualizable with multiple locations.

## Structure (30-60 s, ±90-170 words)

1. **Hook (sentence 1, ≤ 5 s)** — immediately enter unusual/shocking action that raises "why?".
   - Example pattern: "He scanned a winning ticket and said 'Sorry, not a winner.'" · "A man sneaked into a house every night and moved everything one inch to the left."  
   - Do not open with greeting, historical context, or definition.

2. **Reaction/laughter** — other characters in story ridicule/laugh (increases curiosity).

3. **Escalation 2–3 steps** — event becoming stranger/serier ("By the end of the week…", "Then, one night…").

4. **Twist / revelation** — usually started "You see, …" — answers hook. May be subtle; let viewers conclude.

5. **Closing sentence that "clicks"** — short, closes hook loop (often ironic).

## Language Style

- Third-person, story-like to a friend; short–medium sentences; concrete verbs that can be visualized.
- **Every character has a name.** Introduce them by name ("Bima, anak yang ..."), and use that name afterwards. Never identify a character as "stickman kedua" / "stickman dewasa" / "yang lain" - "stickman" is the medium, not a name.
- One spelling per name (glossary canonical); the same name is used in script, captions and storyboard.
- Each named character owns one subtitle color; do not reuse it for another character or for emphasis.
- Short dialogue within quotation marks for character (easy to animate with mouth sprite).
- Every sentence = one clear visual moment (location, action, object). **Avoid abstract concepts without physical form.**
- No rambling: no sentences that do not push the story forward.
- Language follows user request (default Indonesian if user writes Indonesian).

## Pre-Delivery Check

- [ ] Hook creates curiosity within ≤ 5 seconds.
- [ ] New answer revealed at 20–30% of end.
- [ ] Every sentence can be visualized as a stickman scene.
- [ ] Duration ±30-60 s (≈ 2.5-3 words/sec).
- [ ] **SCRIPT displayed in Writing Block / separate text block for easy copying (topic recommendations NOT).**

After final script: ask user to create narration audio + per-word JSON transcript (e.g., from TTS/transcription service providing word timestamps), then wait for file delivery.

## Proofreading & TTS Gate (MANDATORY before narration)

The script is FINAL before TTS. Run the gate and fix every error:

```bash
node "$SKILL_DIR/pipeline/sa.ts" scriptqc <project> --script script.txt --strict
```

Rules:

- **One spelling per name.** `Stickman` everywhere - never `Stigman`, `Stigmen`, `Stikman`. Names live in `glossary.json` (canonical + aliases).
- **Glossary is the source of truth.** Every invented term, name or special word gets `canonical`, `aliases`, and a `say` hint for TTS (e.g. `"canonical": "Lite3D", "say": "lait ti-i di"`).
- **No homophone traps.** Read the sentence aloud: if two words sound identical in context (`bintang lega` vs the intended term), rewrite it. The validator flags known hazards; a human decides the correction.
- **Numbers and acronyms are spelled out** when TTS may misread them ("dua belas", "je-es"), or given a `say` hint.
- **Punctuation drives intonation**: end every sentence with `. ! ?`; use commas for breath; avoid ALL CAPS and `...` inside a sentence.
- **Short breath groups**: max ±20 words between punctuation, otherwise the TTS runs out of air.
- **Captions come from the final audio**, never from an earlier draft: after re-recording run `sa.ts captions <project>` again (it clamps to the audio duration and checks text against word ranges).
- The transcript from ASR is evidence, not the script. Fix the script first, then re-align (`sa.ts words` / `sa.ts align`).

Never "clean up" a transcript silently with an LLM. The audit must be reproducible: `script_audit.json` lists every issue with its word index and suggestion.
