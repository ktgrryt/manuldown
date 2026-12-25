[English](./transcription.md) / [日本語](./transcription.ja.md)

# Local Live Transcription

In desktop VS Code, ManulDown transcribes microphone and system audio locally in real time. Audio and transcripts stay on your machine and are never sent over the network.

## Usage

Open the **Transcription** panel from the toolbar microphone button, `Cmd+Option+R` / `Ctrl+Alt+R`, or `/record`, then choose an audio input to start recording:

- **Microphone**: Microphone input only
- **System audio**: System output audio only
- **Microphone + system audio**: Both inputs, labeled **Mic** and **System** separately

Pause, resume, or stop from the panel or Command Palette (one active recording per window).

## Details

- **Offline model**: Downloads the runtime and default **base** model on first use (SHA-256 verified), then runs completely offline. On macOS, processing uses the GPU (Metal) to keep CPU usage minimal, falling back to CPU when no usable GPU is available; Windows and Linux use the CPU.
- **Model management**: Switch models via `manulDown.transcription.model` (`tiny` 74 MiB, `base` 141 MiB, `small` 465 MiB, `medium` 1.43 GiB). Download or delete cached models from Settings or the Command Palette.
- **Live updates**: The first words appear after about 2 seconds so you can confirm audio is being captured; after that, the transcript updates roughly every 4 seconds. Continuous speech stays grouped into one entry for up to about 30 seconds and starts a new entry after a pause of about 2.5 seconds.
- **Copy & history**: Select utterances to copy, or view and delete past recordings from **Recording history**.
- **Auto-save**: Completed transcripts auto-save to `manulDown.transcription.directory` (default: `transcripts/${documentName}/YYYYMMDD-HHmmss.md`, following `manulDown.dateFormat`; toggle via `manulDown.transcription.autoSave`).
- **Recording reminder**: Shows a confirmation dialog after 120 minutes by default to help prevent leaving recording running (`manulDown.transcription.reminderMinutes`; set to `0` to disable).

## Platform Requirements

| Platform | Requirements |
| --- | --- |
| macOS 13.3+ (Apple Silicon / Intel) | Allow **Microphone** and (for system audio) **Screen & System Audio Recording** in Privacy & Security; Xcode Command Line Tools for initial helper build |
| Windows 10/11 (x64 / ARM64) | Allow desktop microphone access; Windows `tar`, .NET Framework 4.x compiler, and Microsoft Visual C++ runtime |
| Ubuntu-compatible Linux (x64 / ARM64) | whisper.cpp libraries, `/usr/bin/ffmpeg` with PulseAudio, PulseAudio / PipeWire-Pulse; `/usr/bin/pactl` with monitor sink for system audio |

## Privacy Notice

Audio and transcripts are processed locally only. Notify participants and obtain any required permissions before recording (the pre-recording notice dialog can be toggled via `manulDown.security.showRecordingNotice`).
