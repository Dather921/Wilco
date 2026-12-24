<p align="center">
  <img src="desktop/assets/icon.png" width="84" alt="Wilco">
</p>

<h1 align="center">Wilco</h1>
<p align="center"><strong>An open-source voice interface for AI agents.</strong></p>

**English** · [简体中文](README.zh-CN.md)

Dictate a thought, correct it out loud, and decide what happens next. Keep the text as a note or ask Codex to act on it. Later, you can pick up the same task with another voice instruction.

**Windows x64 · 0.11.0-rc.4 · Apache-2.0**

[Download Wilco for Windows](https://github.com/Dather921/Wilco/releases/tag/v0.11.0-rc.4) · [User guide](docs/usage.md)

Choose English or Simplified Chinese in setup. You can set the display and dictation languages separately.

## Try one recording

Click **Start dictation** or press **Ctrl+Alt+D**. With voice activation enabled, say your wake phrase. The English default is “Hello Wilco”.

| Say this | What happens |
| --- | --- |
| We have a meeting tomorrow at nine thirty. | Wilco adds the meeting to your draft. |
| Change nine thirty to nine. | The meeting time changes in the earlier sentence. |
| Write a meeting notice. Give me a draft only. | Wilco keeps the request with the corrected details. |
| Finish dictation. | Wilco hands the task to Codex. Follow progress and approvals in the floating panel. |

For a note, skip the third line and copy the text from **Dictations**. To revise the notice later, say “Shorten that meeting notice to three sentences. Keep the time. Finish dictation.”

## Get started

1. **Choose a shortcut.** The default is Ctrl+Alt+D. You can change it in **Shortcut**.
2. **Connect a text model.** In **Agent**, enter your API key, select or type a model name, and click **Test connection**. Choose a model with tool calling from DeepSeek, Zhipu GLM, Alibaba Cloud Model Studio, Kimi, OpenAI, or a custom OpenAI-compatible endpoint.
3. **Choose local speech models.** Fun-ASR Nano and Qwen3-TTS 1.7B together download about 2.40 GB. You can also choose Qwen3-ASR, switch to 0.6B speech synthesis, turn playback off, or import files from a folder.
4. **Set your wake and finish phrases.** Select your microphone and speakers. Try the one-time guided recording with your chosen phrases or shortcut. The rewrite step sends practice text to your selected model. Practice drafts are discarded and never dispatched.
5. **Run tasks with Codex.** Install and sign in to Codex on this PC, then choose a working folder in **Agent**. Codex uses its own account, tools, and permissions. It is the execution backend available in this desktop release.

See the [user guide](docs/usage.md) for setup, speaker enrollment, offline imports, and troubleshooting.

## While you work

- **Edit by voice.** Correct a slip, replace a phrase, or delete a sentence. If the request needs clarification, Wilco can ask after you finish dictating.
- **Follow up.** Independent tasks can run concurrently. Mention the task or file name to help Wilco find the original Codex thread.
- **Check progress.** The floating panel shows updates and requests for approval. Open **Tasks** for full results or **Dictations** for dictated text.
- **Filter nearby voices.** Enable **Only listen to me** under **Audio & wake**. Enrollment lasts for the current app session.

## Where your data goes

Wake detection, speaker filtering, transcription, and speech synthesis run locally. Your text model receives transcript text and relevant context, which can include previous text, task summaries, and information you asked Wilco to look up. Codex uses its own configuration to access models, files, and tools. Each service manages its own account and billing.

## Build from source

On Windows x64 with Node.js 24 and npm, run the core tests from the repository root.

```powershell
npm ci
npm test
```

The full desktop app also needs native Windows components and a speech runtime. See the [build guide](docs/build.md) for setup and packaging, [architecture](docs/architecture.md) for the path from speech to a task, and [contributing](CONTRIBUTING.md) to report a problem or propose a change.

## License

Wilco source code is available under the [Apache License 2.0](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for dependencies, model weights, and reference audio.
