**English** · [简体中文](usage.zh-CN.md) · [Wilco](../README.md)

# Using Wilco for the first time

You need a Windows x64 PC, a microphone, and access to a text model that supports tool calling. To run tasks, sign in to Codex on the same PC. If you have the desktop app, open Settings. If you have the source code, start with the [build guide](build.md).

Choose English or Simplified Chinese in setup. You can change the display language later. Set the dictation language separately under **Audio & wake**. Your drafts and task history keep their original wording.

## Try dictation

1. Choose the recording shortcut. The default is Ctrl+Alt+D.
2. Under **Agent**, choose a provider, check the API endpoint and enter your API key. Click **List models** or **Enter manually**, then **Test connection**. The test sends a short tool call request. Your provider may charge for it.
3. In **Speech models**, choose recognition and playback options. Click **Download and use**. For an 850 MB download, choose Qwen3-ASR and set playback to **Off**.
4. In **Audio & wake**, select your microphone, speakers and dictation language. Wake phrases can use 2–5 English words in the pronunciation dictionary or 4–12 Chinese characters. Use a different end phrase in your dictation language. The English defaults are “Hello Wilco” and “Finish dictation”.
5. Say the wake phrase, use the shortcut, or click **Start practice**. Pause after each sentence. Practice sends text to your model for editing and discards the preview at the end. Click **Finish** to enter the workspace.

| Step | Read this aloud | Check the result |
| --- | --- | --- |
| Dictate | We have a meeting tomorrow at nine thirty. | The draft contains the 9:30 meeting. |
| Correct | Change nine thirty to nine. | The draft now has a single meeting time of 9. |
| Optional edit | Add that we’ll meet on the third floor. | The same draft includes the location. |
| Finish | Finish dictation. | The exercise recognizes your end phrase. |

## From a draft to a task

Click **Start dictation** and speak when the waveform appears. Try each row as a separate recording. End each one with **Finish dictation** or your configured phrase.

| Goal | Say this | Where to check |
| --- | --- | --- |
| Keep a note | We finished the homepage this week. Interviews are next week. Change next week to next Wednesday. | Check **Dictations** for the corrected date. |
| Start a task | We finished the homepage this week. Interviews are next Wednesday. Draft a team email with that update. | Open **Tasks** to read the email draft. |
| Revise that task | Shorten the second paragraph of that team email to two sentences. | Find the updated paragraph in the same task. |
| Start independent work | Start a separate task and write an interview outline. | Switch between the email and outline in the floating panel. |

If Wilco asks what to do with a time and place, try “Write a meeting notice. Draft only. Finish dictation.” For an approval request, check the task, operation and path before choosing your response. Click a task with a linked thread to open it in Codex.

Closing the main window leaves Wilco in the system tray. The tray menu lets you open tasks, recordings, or settings, and quit Wilco.

## Permissions and the floating window

For new tasks **Auto-review** asks Codex to assess escalations automatically in workspace-write mode. **Ask me** sends approval requests to you. You can also inherit the local Codex settings or select full access. Full access permits file and network operations without individual approval. Existing tasks keep their original mode.

Click **Floating window** to hide the main window and open the floating panel. Return using the tray. The model settings display the selected devices. A normal uninstall removes the managed speech weights and partial downloads. Upgrades keep the weights. User history and external import folders are separate.

## When other people are speaking

Under **Audio & wake**, open **Only listen to me**. Read the displayed sentence for about six seconds in a quiet place. Test the result with a short recording. Echoes, noise, and overlapping voices can cause missed words or unwanted speech. Review sensitive actions before approving them. Enroll again after quitting and reopening Wilco.

## Speech models and offline imports

| Role | Option | Required file | Approx. download |
| --- | --- | --- | ---: |
| Recognition | Fun-ASR Nano | `Fun-ASR-Nano-2512-Q8_0.gguf` | 891 MB |
| Recognition | Qwen3-ASR | `Qwen3-ASR-0.6B-Q8_0.gguf` | 850 MB |
| Playback | Qwen3-TTS 1.7B | `qwen-talker-1.7b-base-Q4_K_M.gguf` | 1,219 MB |
| Playback | Qwen3-TTS 0.6B | `qwen-talker-0.6b-base-Q8_0.gguf` | 993 MB |
| Shared by both playback options | Audio codec | `qwen-tokenizer-12hz-Q8_0.gguf` | 291 MB |

Wilco tries ModelScope, HF Mirror, and Hugging Face in order. For offline import, place the recognition file and any playback files together in one folder, then click **Import from folder**. Include the codec if you enable playback. Check the exact revisions, file sizes, and SHA-256 digests in the [model manifest](../desktop/speech-models.cjs). Other quantizations can fail verification even if renamed.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Models appear in the list but the connection test fails | Check that the model supports OpenAI-compatible tool calls and required tool selection. Use HTTPS for remote endpoints. For a local service, replace `PORT` in `http://127.0.0.1:PORT/v1` with the service’s port number. |
| No text appears | Check Windows microphone access, the selected device, and the input level in Windows. If speaker filtering is on, enroll again. |
| Speech models fail to start | Quit duplicate instances, check available memory and local ports 19877 and 19878. Try recognition with playback off, then try the smaller voice model. |
| Editing works but tasks fail | Check your local Codex login, the working folder, and pending approvals. The connection test covers the text model used for editing. |

## Personal data

A fresh installation stores settings and history in `%APPDATA%\Wilco\profile` by default. Upgrades and installations with `VWA_CONFIG_DIR` set may use a different location. The default working folder is `Wilco` under Windows Documents. Change it in **Agent**.

- `app-settings.json` stores preferences and the text model key protected by your Windows account. Enter the key again if you change accounts.
- `models` holds downloaded speech models. `data` includes the task database, drafts, and runtime records. Quit Wilco from the tray before backing up the profile.
- Audio processing runs locally. Editing, clarification, and task summaries may send text, earlier drafts, and task context to your chosen provider. Codex manages its own threads, credentials, and tool history. When reporting a problem, use a fictional example and keep the profile private.

[Back to Wilco](../README.md)
