**English** · [简体中文](usage.zh-CN.md) · [Wilco](../README.md)

# Using Wilco for the first time

You need a Windows x64 PC, a microphone, and access to a text model that supports tool calling. To run tasks, sign in to Codex on the same PC. If you have the desktop app, open Settings. If you have the source code, start with the [build guide](build.md).

The app currently uses Simplified Chinese. This guide pairs the labels you see with their English meanings. For the guided exercise and voice commands, speak the Chinese phrases.

## Try dictation

1. Choose the recording shortcut. The default is Ctrl+Alt+D. If another application uses it, press a different key combination in the shortcut field.
2. Open **任务助手** (Task assistant). Choose a provider, check the API endpoint, and enter the corresponding API key. Click **获取模型** (Fetch models) or **手动填写** (Enter manually), then **测试连接** (Test connection). The test sends a short tool call request. Your provider may charge for it.
3. In **语音模型** (Speech models), choose recognition and playback options. Click **下载并使用** (Download and use). To start with an 891 MB download, choose Fun-ASR Nano and **关闭播报** (Turn off playback).
4. In **声音与唤醒** (Audio and wake word), select your microphone and speakers. You can disable **说“你好助手”唤醒** (Wake on “你好助手”) if you prefer to click to start recording.
5. Choose two distinct phrases of 4–12 Chinese characters. On the final page say your wake phrase, use the shortcut, or click **点击开始** (Start). Read the highlighted sentence and pause after each step. Finish with your configured end phrase and click **完成** (Finish). This exercise appears only during first-run setup.

| Step | Read this aloud | Check the result |
| --- | --- | --- |
| Dictate | 明天上午九点半在三楼开会。 | The draft mentions a meeting tomorrow at 9:30 a.m. on the third floor. |
| Correct | 把九点半改成九点。 | The draft now has a single meeting time of 9 a.m. |
| Finish | 好，就这样。 | The exercise recognizes the end phrase. |

## From a draft to a task

Click **开始录入** (Start recording) and speak when the waveform appears. Try each row as a separate recording. End each one with **好，就这样**.

| Goal | Say this in Mandarin | Where to check |
| --- | --- | --- |
| Keep a note | 这周完成了首页改版，下周做访谈。把下周改成下周三。 | Open **录入记录** (Recordings). Check that the interviews are set for next Wednesday. |
| Start a task | 这周完成了首页改版，下周三做访谈。请据此写一封给团队的邮件，只给我草稿。 | Follow the progress in the floating panel. Open **任务** (Tasks) to read the email draft. |
| Revise that task | 继续刚才那封周报邮件，把第二段缩短到两句。 | Find the updated second paragraph in the same task. |
| Start independent work | 另开一个任务，帮我列一份访谈提纲。 | Switch between the email and interview outline in the floating panel. |

If Wilco asks what to do with a time and place, try “写成会议通知，只保留草稿。好，就这样。” This requests a meeting notice as a draft. For an approval request, check the task, operation, and path, then choose a response using the buttons. Click a task with a linked thread to open it in Codex.

Closing the main window leaves Wilco in the system tray. The tray menu lets you open tasks, recordings, or settings, and quit Wilco.

## Permissions and the floating window

For new tasks **替我批准** (Review for me) asks Codex to assess escalations automatically in workspace-write mode. **由我批准** sends approval requests to you. You can also inherit the local Codex settings or select full access. Full access permits file and network operations without individual approval. Existing tasks keep their original mode.

Click **悬浮窗模式** to hide the main window and open the floating panel. Return using the tray. The model settings display the selected devices. A normal uninstall removes the managed speech weights and partial downloads. Upgrades keep the weights. User history and external import folders are separate.

## When other people are speaking

Under **声音与唤醒**, open **只听我说** (Listen only to me). Read the displayed sentence for about six seconds in a quiet place. Test the result with a short recording. Echoes, noise, and overlapping voices can cause missed words or unwanted speech. Review sensitive actions before approving them. Enroll again after quitting and reopening Wilco.

## Speech models and offline imports

| Role | Option | Required file | Approx. download |
| --- | --- | --- | ---: |
| Recognition | Fun-ASR Nano | `Fun-ASR-Nano-2512-Q8_0.gguf` | 891 MB |
| Recognition | Qwen3-ASR | `Qwen3-ASR-0.6B-Q8_0.gguf` | 850 MB |
| Playback | Qwen3-TTS 1.7B | `qwen-talker-1.7b-base-Q4_K_M.gguf` | 1,219 MB |
| Playback | Qwen3-TTS 0.6B | `qwen-talker-0.6b-base-Q8_0.gguf` | 993 MB |
| Shared by both playback options | Audio codec | `qwen-tokenizer-12hz-Q8_0.gguf` | 291 MB |

Wilco tries ModelScope, HF Mirror, and Hugging Face in order. For offline import, place the recognition file and any playback files together in one folder, then click **从文件夹导入** (Import from folder). Include the codec if you enable playback. Check the exact revisions, file sizes, and SHA-256 digests in the [model manifest](../desktop/speech-models.cjs). Other quantizations can fail verification even if renamed.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Models appear in the list but the connection test fails | Check that the model supports OpenAI-compatible tool calls and required tool selection. Use HTTPS for remote endpoints. For a local service, replace `PORT` in `http://127.0.0.1:PORT/v1` with the service’s port number. |
| No text appears | Check Windows microphone access, the selected device, and the input level in Windows. If speaker filtering is on, enroll again. |
| Speech models fail to start | Quit duplicate instances, check available memory and local ports 19877 and 19878. Try recognition with playback off, then try the smaller voice model. |
| Editing works but tasks fail | Check your local Codex login, the working folder, and pending approvals. The connection test covers the text model used for editing. |

## Personal data

A fresh installation stores settings and history in `%APPDATA%\Wilco\profile` by default. Upgrades and installations with `VWA_CONFIG_DIR` set may use a different location. The default working folder is `Wilco` under Windows Documents. Change it in **任务助手**.

- `app-settings.json` stores preferences and the text model key protected by your Windows account. Enter the key again if you change accounts.
- `models` holds downloaded speech models. `data` includes the task database, drafts, and runtime records. Quit Wilco from the tray before backing up the profile.
- Audio processing runs locally. Editing, clarification, and task summaries may send text, earlier drafts, and task context to your chosen provider. Codex manages its own threads, credentials, and tool history. When reporting a problem, use a fictional example and keep the profile private.

[Back to Wilco](../README.md)
