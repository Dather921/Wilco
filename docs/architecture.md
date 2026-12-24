**English** · [简体中文](architecture.zh-CN.md) · [Wilco](../README.md)

# How a recording becomes a task

Wilco keeps track of the draft, what the user wants done, any clarification, and which task the user means. Codex executes the task in its own thread. The user can start another recording while that work is in progress.

```mermaid
flowchart TD
    A[Click to record or use the local wake word] --> B[Microphone PCM]
    B --> C[Optional speaker filter]
    C --> D[Local segmentation and transcription]
    D -->|Partial transcript| E[Recording window]
    D -->|Segment text| F[Text model and editing tools]
    F -->|Revisions| E
    F --> G[Draft and task instructions]
    G -->|End recording| H{What does the user want?}
    H -->|Dictation only| I[Recording history]
    H -->|Missing details| J[Clarification]
    J -->|Answer and finish| G
    H -->|Clear request| K[Dispatcher]
    K --> L[Start or continue a task]
    L --> M[Codex app-server]
    M -->|Progress, approvals and results| N[Tasks and floating panel]
    N -->|Optional| O[Local speech playback]
    N -->|Approve or deny| M
```

## From audio to a draft

Electron manages the windows, tray, and local processes. The recorder sends mono 16 kHz PCM. When wake detection is enabled, sherpa-onnx listens locally for the wake word. After speaker enrollment, VoxLock extracts speech using the reference sample and CAM++ checks the speaker match. Voice approvals use an independent speaker check. The running process holds the enrollment in memory. [Recording entry point](../desktop/main.cjs) · [Speaker filtering](../desktop/local-speaker.cjs)

The local recognition service detects speech with Silero VAD. It splits long utterances into overlapping chunks and trims repeated prefixes. Partial results can change, so the recording window updates from successive snapshots. For completed segments, the editor supplies earlier text and task context to the configured text model and applies structured edits. [Segmentation](../infra/voice-services/streaming.py) · [Transcription](../infra/voice-services/asr_service.py) · [Editor](../src/voice-editor.mjs)

Consider a request to change the time to nine and draft a notice without sending it. The time belongs in the draft, writing the notice is the task, and keeping it as a draft constrains delivery. Wilco preserves all three. If essential details are missing when recording ends, it asks a question and associates the answer with that request. An explicit instruction to look something up or read it first can trigger early preparation when the read-only conditions are met. [Editing tools](../src/editor-tools.mjs) · [Dispatcher](../src/work-dispatcher.mjs)

## Continuing a task

| Situation | Behavior |
| --- | --- |
| Independent goals | Each gets a separate task. Tasks can run concurrently, although some steps may queue for shared resources or the execution backend. |
| A follow-up to an existing goal | Wilco resolves the task and passes the new instructions to the adapter. The adapter saves the thread ID and attempts to resume the thread when the execution settings are compatible. |
| Missing details or pending approval | Wilco displays a question. Each approval goes back to the execution request for the corresponding task. |
| Completion | Wilco saves the result and updates the task panel. If playback is enabled, spoken updates play in sequence. |

The desktop release uses native Codex mode. Wilco starts `codex app-server --stdio` and exchanges requests and events over local process pipes. Codex uses its own login, tools, sandbox, and approval settings. The desktop entry point registers Codex only. The source tree also contains a Pi adapter and regression tests. [Adapter registry](../src/agent-adapters.mjs) · [Codex executor](../src/codex-executor.mjs) · [Speech queue](../src/task-speech.mjs)

## Processes and data

| Component | Inputs and outputs |
| --- | --- |
| Electron and the local Node.js service | Windows communicate through preload scripts and local endpoints. The service manages sessions, tasks, history, and tool call validation. |
| Recognition and playback workers | The workers bind to `127.0.0.1` on ports `19877` and `19878` respectively. Wilco checks each process ID and role at startup. Recognition and playback select devices independently. Both prefer a discrete Vulkan GPU and can fall back to CPU. |
| Configured text provider | The provider receives text, editing instructions, and relevant context. It returns edits, clarification requests, or task actions. Task context can include titles, status, pending questions, and result excerpts. |
| Storage | SQLite stores tasks. Electron safeStorage protects the text model key on Windows. See the [user guide](usage.md) for the data locations. |

[Speech workers](../desktop/public-speech.cjs) · [Context construction](../src/quick-context.mjs) · [Task storage](../src/store.mjs) · [Settings](../src/settings.mjs)
