# LazyCoder: a Socratic coding-interview coach (Chrome extension)

LazyCoder sits in Chrome's side panel next to a LeetCode or NeetCode problem and plays the interviewer. It asks you to clarify the problem, explain your approach and test your code. When you're stuck, it answers with a sharper question, never with the answer, unless you ask to see the solution.

It runs on **free models**: Groq (default), Google Gemini or OpenRouter free accounts, or a model on your own GPU with Ollama. It also has a step-by-step **code visualizer** with diagrams and line-by-line explanations.

**Sites:** leetcode.com, leetcode.cn and neetcode.io. On NeetCode the editor's code is read from the screen (NeetCode doesn't expose its editor API), so notes show in the dock card instead of under a line, and Run/Submit results are detected on a best-effort basis.

## Features

**LazyCoder watches your editor, and talks to you inside it.** It reads the LeetCode problem and your code as you type, so there's nothing to attach. You don't need the side panel open. A small LazyCoder dock sits in the top-right corner of the code editor: start a mode there, see the timer, and read LazyCoder's latest message. When LazyCoder has something to say about a specific line, a note appears right under that line, pushing the code below it down. Each note has **[Answer] [Hint] [Dismiss]**, so you can reply without leaving the editor. The side panel shows the same conversation with the full history, the help ladder and the debrief. LazyCoder also notices when you submit and reads LeetCode's verdict.

**It coaches like a professional interviewer.** Every time you answer one of its questions, it opens with a verdict (**Correct.**, **Partially correct.** or **Not quite.**) and says why, with the exact value or the counterexample. If you say "I don't know" or "tell me the answer", it answers *that* question and then moves on, instead of asking you another question. Its questions are interview-grade and use real technical vocabulary: exact time and space complexity, invariants, edge cases (empty input, duplicates, overflow at max constraints), input variations (sorted, streaming) and trade-offs between approaches. If you ask for the code ("can you give the remaining code?"), it completes *your* code (same names, slips fixed) and explains it. In Learn mode it shows small fill-in-the-blank lines (`nums[left], nums[right] = ___`) so you can work out the rest.

**On the page edge:** a small LazyCoder tab sits on the right edge of LeetCode pages. **?** opens the side panel, the diagram button opens the code visualizer, the eye shows or hides LazyCoder in the editor, and the gear opens settings. Drag the grip at the top to move it up or down; it remembers the spot. A green dot means a session is running, and a blinking amber dot means LazyCoder is thinking.

**Code visualizer:** press **Alt+Shift+V** on a LeetCode problem or in the panel, or click **Visualize my code** in the panel or the diagram button on the edge tab. A new tab runs your current code step by step on a small input (pick **Example 1, 2, …** from the problem, or **✎ Custom** and type your own, then **Trace my code** or Ctrl+Enter): the running line is highlighted, and the state shows variables plus diagrams for arrays with pointer arrows, hash maps and sets, stacks and queues, grids and DP tables, linked lists, binary trees and the call stack. Play, pause, step with ← →, or drag the slider. Click any line of your code, or turn on **Explain line by line** (or press **E**). It shows what each line does under the running line, the line evaluated with the current values (e.g. `(8 - 1) * min(8, 7) → 49`), and a card listing exactly what that step changed (variables, cells, pointers, map entries, pushes and pops). Click any line of your code to read its explanation and jump to the step where it runs. The model simulates the code, so a trace can contain mistakes; check anything odd with LeetCode's Run.

**In the editor:** the bar has a mode switcher (Learn or Interview, at any time), the timer, Ask, Hint and Panel buttons, and **×** to hide it. Every message has a reply box, quick replies ("I'm not sure", "Show me this line", "What's the next step?") and a **×** to close it. Code blocks have a **Copy** button. In the side panel, every LazyCoder message has **↩ Reply**, so you can answer a specific earlier question. LazyCoder also reacts when you press **Run** and a sample test fails. After the extension updates, refresh any LeetCode tab that was already open.

**Choose Learn or Interview** when you start, or just type a question (or tap *Explain this problem*, *Suggest an approach*, *Time & space complexity*) to start with it. The chips under the input pick which provider answers first. You can switch at any time from the selector in the panel header.

| Mode | What LazyCoder does |
|---|---|
| **1 · Learn** | A guided tutorial for that problem. It explains the problem with an example and builds the idea step by step: brute force, the key insight, the right data structure. Then you write the code. Each time you pause, it reads the lines you just wrote. It says specifically what they get right ("line 3, `seen = {}`, is what makes each lookup O(1)"), gently flags a bug if there is one, and asks a question that makes you think about the next step ("What should you check before storing `num`?"). It never writes your next line for you. |
| **2 · Interview** | A real interview in two phases. While you solve, it asks you to clarify and explain your plan, then asks one pointed question when you pause after a meaningful edit: *"Why did you start `j` at `i + 1`?"*, *"If you changed `<=` to `<`, which input breaks?"* It stays quiet on trivial edits, and once it has asked something it waits for your answer. After you submit, it interviews you on your solution: walk-through, exact complexity, edge cases, an alternative, a follow-up variant. If the verdict isn't Accepted, it leads you to the failing case. |

**What stays the same in every mode:**
- **"I'm stuck"** moves one step up a help ladder: Nudge, then Targeted, then Concept. Every step is still a question. In Learn mode the button is called "Explain more" and gives more concrete explanations instead.
- **Show solution** is the only way to get full code, and it asks you to confirm first.
- **Timer** against a typical slot (Easy 20 min, Medium 35, Hard 50), plus a check-in offer after a quiet spell.
- **End & debrief** gives you the outcome, what you got on your own, where you needed help, interview signal, and what to practice next, with stats (time, stuck presses, most help used, submissions).
- **One saved session per problem.** You can also **paste a problem** from any site; for those you paste your code too.

## Setup

1. Open `chrome://extensions` (Chrome 116 or later, or Edge, Brave or Arc).
2. Turn on **Developer mode**, click **Load unpacked**, and select the folder you cloned this repository into. The settings page opens automatically.
3. Pick a model provider (both are free), then click **Test connection** and **Save**.
4. Open a problem such as https://leetcode.com/problems/two-sum/, click the LazyCoder toolbar icon (or press `Alt+Shift+P`), then **Start interview**.

### Option A: OpenRouter free models (default, easiest)

1. Sign up at https://openrouter.ai. No card is needed.
2. Create a key at https://openrouter.ai/settings/keys and paste it into LazyCoder's settings.

Default model: `nvidia/nemotron-3-ultra-550b-a55b:free`. It is an open-weight reasoning model with 550B total parameters, of which 55B are active per token. If it's busy, OpenRouter falls back automatically to `google/gemma-4-31b-it:free` and then `openrouter/free`. Free endpoints are rate-limited and may log prompts, so don't paste anything private.

Free model IDs on OpenRouter change often. If a model stops working, pick another one ending in `:free` from https://openrouter.ai/models?q=free and enter it under **Model**.

### Option B: Ollama on your own GPU (private, no account)

1. Install Ollama from https://ollama.com/download.
2. Allow the extension to connect to it. Run this once in PowerShell, then quit and restart Ollama:

   ```powershell
   setx OLLAMA_ORIGINS "chrome-extension://*"
   ```

3. Download the model. It's about 7 GB and fits an 8 GB GPU such as an RTX 4060:

   ```powershell
   ollama pull gemma4:12b-it-qat
   ```

4. In LazyCoder's settings, choose **Ollama**.

With 16 GB of VRAM or more, `qwen3.8:27b` or `gemma4:31b` give stronger coaching. Enter the name under **Model** after pulling it.

### Option C: any other OpenAI-compatible server

Examples include Groq, Together, LM Studio, vLLM and llama.cpp server. Amazon Bedrock should also work through its OpenAI-compatible endpoint with a Bedrock API key; this is untested and is billed per token, not free. Choose **Other OpenAI-compatible endpoint** and enter the base URL (ending in `/v1`), a key if one is needed, and the model ID. Chrome will ask for permission to contact that host.

## Settings

| Setting | Default | Notes |
|---|---|---|
| Provider | OpenRouter | OpenRouter, Ollama, or a custom endpoint |
| Model | `nvidia/nemotron-3-ultra-550b-a55b:free` | Any model ID the provider serves |
| Fallback models | `google/gemma-4-31b-it:free, openrouter/free` | OpenRouter only. Keep them `:free` |
| Thinking | medium | OpenRouter reasoning models; the reasoning stays hidden |
| Check-in offer | 6 min | 0 turns it off |
| Watch my LeetCode editor | on | Off means you paste your code manually |
| Seconds between automatic comments | 45 | Interview mode. Learn mode uses this or 25, whichever is shorter. Raise it if LazyCoder interrupts too often or hits rate limits |

## Tuning the coach

All prompting lives in [`lib/prompts.js`](lib/prompts.js):

- `INTERVIEWER_PROMPT`: the persona, the interview stages, the Socratic rules and the definition of each ladder level.
- `MODES` and `MODE_PLAYBOOKS`: what each mode does. Edit these to change how Learn and Interview behave.
- `coachState()`: a note the extension adds at the top of each user message, inside a `<coach_state>` block. It gives the mode, the hint level, what triggered the turn (message, edit, submission, "I'm stuck", and so on) and whether the solution may be shown. The help ladder is enforced here, so the model can't escalate on its own. The code is added in an `<editor>` block only when it has changed, the latest change in an `<edit>` block, and LeetCode's verdict in a `<submission>` block.
- `debriefRequest()`: the end-of-session summary format.
- `TARGET_MINUTES`: the time slot for each difficulty.

Smaller open models drift more often. If one starts explaining solutions too early, tighten the "Socratic rule" section of the prompt or move to a bigger model.

## Project layout

```
manifest.json          MV3 manifest (side panel, storage, scripting; LeetCode, OpenRouter and local Ollama hosts)
background.js          opens the side panel from the toolbar icon; opens settings on first install
sidepanel/             chat UI, timer, help ladder, debrief
options/               provider, model and behavior settings
lib/prompts.js         all prompts (edit here)
lib/llm.js             streaming client for OpenAI-compatible /chat/completions (SSE); strips <think> blocks
lib/settings.js        defaults and provider presets
lib/engine.js          the coach itself, running in the background service worker (works with the panel closed)
content/bridge.js      relays messages between the LeetCode page and the engine
content/inline.js      in-editor dock and line notes (runs in the page so it can use the Monaco editor)
lib/page.js            reads title, difficulty, statement, live editor code and the submission verdict from LeetCode
lib/markdown.js        small, HTML-escaping Markdown renderer
icons/
```

## How the live features work

- The panel reads the LeetCode tab about every 3 seconds. It uses `chrome.scripting.executeScript` in the page's main context so it can read the Monaco editor model.
- **Live questions** fire only when all of these are true: you've stopped typing for about 7 seconds; the change since LazyCoder last looked is at least about 25 characters of real code; at least the configured gap has passed since the last automatic question; and you aren't typing in the chat box. The model can still decline to ask (it replies `[[pass]]`), and then nothing is shown.
- **Submissions** are detected when LeetCode switches to `/submissions/<id>/` and shows a verdict such as Accepted or Wrong Answer. A result that was already on screen when the session started is ignored. If LazyCoder misses one, press **I've submitted** (Interview mode).

## Troubleshooting

- **"Open a problem on leetcode.com, or paste one" while you're on a problem:** click ↻ in the panel header, or reload the tab.
- **"Editor not visible":** keep the LeetCode problem open in a tab. It doesn't need to be the active tab. Reload the tab if the editor was opened before the extension was installed.
- **Live questions too frequent:** raise "seconds between live questions" in settings, or switch to Learn mode.
- **Rate-limited (429) on OpenRouter:** free models have per-minute limits. Wait a minute, or add more `:free` fallback models.
- **Ollama "blocked the extension" (403):** `OLLAMA_ORIGINS` isn't set, or Ollama wasn't restarted after you set it.
- **Ollama "couldn't reach":** start the Ollama app, or run `ollama serve`.
- **The model gives away answers:** use a bigger model or turn thinking up. Prompt tuning is in `lib/prompts.js`.


## Free-model limits (OpenRouter)
Free models allow about 20 requests a minute and about 50 a day on an account with no credits. A one-time $10 credit raises that to about 1,000 a day, and free models still cost nothing. If you hit the per-minute limit, LazyCoder waits and retries on its own. If you hit the daily limit, it says so and pauses the automatic comments on your edits. Interview and Learn send a request each time you pause typing, so they use up the limit fastest. Turn on "Thinking before replying" only if you don't mind slower replies; if a reply takes over 35 s, LazyCoder retries with thinking off.

## Backup providers (Groq, Gemini)
In settings, under **Backup providers**, paste free keys for Groq (console.groq.com/keys) and/or Gemini (aistudio.google.com/api-keys). If the main provider runs out of free requests, is busy, or can't take a request, LazyCoder switches to the next one mid-conversation and leaves a short note in the chat. A provider that hit its limit is skipped for a minute, or for an hour after a daily limit. Each provider's limit counts per account (Gemini: per project), so extra keys from the same account don't add requests.
