# Chorus

**Ask once. Compare every answer.**

Chorus is a desktop app for people who already use the official AI chat websites and want a smoother way to compare them.

With Chorus, you can send one question to **ChatGPT, Claude, Gemini, Kimi, DeepSeek, and Z.ai at the same time**, then read the answers side by side in one clean window.

[中文说明](README.zh.md)

---

## Why Chorus exists

If you subscribe to more than one AI service, everyday use gets repetitive fast:

- Copy the same prompt into several browser tabs
- Wait for each answer separately
- Jump back and forth to compare them
- Lose time repeating simple follow-up work

Chorus removes that friction without asking you to abandon the tools you already use.

Chorus helps you get more value from the AI services you already pay for.

---

## What makes Chorus different

Most multi-model tools try to replace the official AI websites. Chorus does the opposite.

- **Minimal-invasive**: Chorus works with the official chat websites instead of replacing them.
- **Plug-and-play**: sign in to the websites you already use, then start comparing answers.
- **100% data ownership**: your chats still live on the official services you use.
- **Familiar experience**: each message goes to the same default model and workflow you already know on that website.
- **Easy exit**: if you stop using Chorus, your conversations are still available on the official sites.

Chorus is an **enhancement layer**, not a lock-in platform.

---

## At a glance

<table>
  <tr>
    <td width="50%">
      <img src="assets/app-layout-en.png" alt="Chorus app layout" />
      <p><strong>Clean desktop layout</strong><br/>See your providers, conversation history, and active workspace in one place.</p>
    </td>
    <td width="50%">
      <img src="assets/app-add-model-en.png" alt="Adding AI services in Chorus" />
      <p><strong>Add the services you already use</strong><br/>Turn providers on and off without changing your existing accounts or habits.</p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="assets/app-query-en.png" alt="Side-by-side AI answers in Chorus" />
      <p><strong>Compare answers side by side</strong><br/>Ask one research question and immediately see where the models agree, differ, or miss key points.</p>
    </td>
    <td width="50%">
      <img src="assets/app-followup-en.png" alt="Following up with one provider in Chorus" />
      <p><strong>Continue with one model when needed</strong><br/>Open a focused follow-up chat while keeping the link to the official conversation and its context.</p>
    </td>
  </tr>
</table>

---

## What you can do

- Ask one question and get multiple answers at once
- Compare tone, depth, structure, and reasoning across providers
- Continue the conversation with one provider after the first comparison
- Keep a local record of prompts and responses for convenience
- Rename or hide chats in the sidebar without disrupting the official chat history

This is especially useful for research-style questions, decision-making, writing, planning, and fact-checking across multiple AI services.

---

## How Chorus works

Chorus opens and operates the **official AI chat websites** for you in the background.

- You log in with your normal accounts
- Chorus reuses those signed-in sessions
- Your passwords are **not stored** by Chorus
- Your chats still belong to the official services you use

Chorus also keeps a local copy of prompts and responses so the desktop app stays convenient to use. That local data is yours. You can manage it however you want, and you are not trapped inside Chorus.

---

## Before you start

You will need:

- A Mac
- [Node.js 18 or newer](https://nodejs.org/)
- At least one AI chat account you can sign in to, such as ChatGPT, Claude, Gemini, Kimi, DeepSeek, or Z.ai

Chorus is currently developed and tested on **macOS**. Windows and Linux are not officially supported yet.

---

## Installation

If you are not used to the Terminal, that is fine. The commands below can be copied exactly as written.

### 1. Download the project

```bash
git clone https://github.com/TokenBlade/chorus.git
cd chorus
```

### 2. Install the app's dependencies

```bash
npm install
```

This step downloads the pieces Chorus needs in order to run on your computer.

### 3. Launch Chorus

```bash
npm start
```

On first launch, Chorus may take a little longer because it builds the app before opening it.

---

## First-time setup

When Chorus opens for the first time:

1. Enable the AI services you want to use.
2. Sign in to the official websites when Chorus opens them.
3. Return to the app and send your first prompt.

After that, Chorus reuses your local signed-in sessions so you usually do not need to log in every time.

---

## Everyday use

1. Choose the AI services you want to ask.
2. Type your prompt.
3. Press **Cmd+Enter** to send it.
4. Compare the answers side by side.
5. Click one result if you want to continue the conversation with that provider only.

Example prompt for testing:

`Should humanity impose limits on the development of artificial intelligence? Give the strongest arguments for and against.`

---

## Capture Board and synthesis

Chorus can also become a local capture layer for the conversations you have in its Chromium window.

- **Capture Board** (default view) shows six provider slots per turn: captured / manual / capturing / parse failed / missing, with character counts and source.
- Chorus records matching ChatGPT/Claude/DeepSeek/Kimi/Z.ai network responses in the background. Gemini remains manual for now.
- **Manual capture**: copy an answer in Chromium and press **Cmd+Shift+9**; Chorus archives it under the visible provider's thread. You can also click **Paste** on a slot.
- The **Answers** toggle shows the original side-by-side reader.
- **Synthesize** builds a five-part synthesis (consensus, disagreements, unique insights, combined answer, uncertainties) from the turn's answers, with `[A]`-style citations back to the source messages.
- Synthesis can run through a **web session** (ChatGPT/Claude/Gemini, without an API key) or a **local Ollama-compatible model** (default `http://127.0.0.1:11434`). Results can be copied, edited, exported as Markdown, and regenerated. While a web synthesis is running, Chorus sends to that provider wait for it to finish (up to 10 minutes).
- Raw captures are stored locally (bodies over 2 MB spill to files) and expire after 30 days by default; normalized answers stay until you delete them from the Capture Board (deleting an answer removes the normalized copy and its citations; the original raw body expires with the retention window). Nothing is uploaded by Chorus itself.

---

## Supported AI services

| Service | Official website |
| --- | --- |
| ChatGPT | chat.openai.com |
| Claude | claude.ai |
| Gemini | gemini.google.com |
| Kimi | kimi.com |
| DeepSeek | chat.deepseek.com |
| Z.ai | chat.z.ai |

---

## Frequently asked questions

### Do I need API keys?

No. Chorus is designed for people who use the official chat websites.

### Do I need new subscriptions?

No extra Chorus subscription is required. You only need access to the AI services you already use.

### Does Chorus replace the official websites?

No. Chorus is intentionally restrained. It improves the experience of using multiple official AI websites together.

### Does Chorus store my passwords?

No. Chorus uses your signed-in browser sessions but does not store your credentials.

### Where are captured conversations stored?

On your machine, in Chorus's app data directory (SQLite plus a `captures/` folder for large raw bodies). Nothing is uploaded by Chorus itself. Raw bodies expire after 30 days by default; you can delete individual captured answers from the Capture Board.

### What happens if I stop using Chorus?

Your chats remain on the official AI websites you used. Chorus does not create lock-in.

---

## For developers

If you are working on the codebase itself:

### Run in development mode

```bash
npm run dev
```

### Build from source

```bash
npm run build
```

The built app is written to `out/`.

### Run tests and type checks

```bash
npm test
npm run typecheck
```

### Replay raw captures

After changing a wire parser you can re-run it over stored raw responses (no need to chat again):

```bash
npm run replay:captures -- --db "/path/to/Chorus/app.db" --provider kimi --since 2026-11-01 --dry-run
```

`better-sqlite3` is compiled for Electron's ABI, so the script runs through `ELECTRON_RUN_AS_NODE=1 electron`; `--dry-run` opens the database read-only.

---

## License

Apache License 2.0. See [LICENSE](LICENSE).
