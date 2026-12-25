[English](./transcription.md) / [日本語](./transcription.ja.md)

# ローカルでのリアルタイム文字起こし

デスクトップ版 VS Code で、マイクや PC 内部音声をローカル環境のみでリアルタイム文字起こしできます。音声や文字起こし内容は外部へ送信されません。

## 使い方

ツールバーのマイクボタン、`Cmd+Option+R` / `Ctrl+Alt+R`、または `/record` から **Transcription** パネルを開き、入力ソースを選んで録音を開始します。

- **Microphone**: マイク音声のみ
- **System audio**: PC 内部音声のみ
- **Microphone + system audio**: マイクと PC 内部音声の両方（**Mic** / **System** を分けて記録）

一時停止・再開・停止はパネルまたはコマンドパレットから操作できます（同時録音はウィンドウごとに 1 件です）。

## 動作仕様

- **オフラインモデル**: 初回にランタイムと既定の **base** モデルを取得（SHA-256 検証済み）し、以降はオフラインで動作します。macOS では GPU（Metal）で処理するため CPU はほとんど使わず、GPU を使えない Mac では CPU に切り替わります（Windows・Linux は CPU）。
- **モデル管理**: `manulDown.transcription.model` からモデルを切り替えられます（`tiny` 74 MiB / `base` 141 MiB / `small` 465 MiB / `medium` 1.43 GiB）。キャッシュの事前ダウンロードや削除はコマンドパレットまたは設定画面から行えます。
- **リアルタイム認識**: 録音開始から約 2 秒で最初の言葉が表示され、以降は約 4 秒ごとに更新されます。発話は最大約 30 秒まで 1 ブロックにまとまり、約 2.5 秒以上の無音で次のブロックに区切られます。
- **コピーと履歴**: 発言を選択してコピーできるほか、**Recording history** から過去の記録を参照・削除できます。
- **自動保存**: 終了した録音は `manulDown.transcription.directory`（既定: `transcripts/${documentName}/YYYYMMDD-HHmmss.md`、日付順は `manulDown.dateFormat` に従う）に自動保存されます（`manulDown.transcription.autoSave` で切り替え可能）。
- **切り忘れ防止**: 既定で 120 分経過すると確認ダイアログを表示します（`manulDown.transcription.reminderMinutes`、`0` で無効）。

## 環境ごとの動作条件

| 環境 | 動作条件 |
| --- | --- |
| macOS 13.3 以降（Apple Silicon / Intel） | 「プライバシーとセキュリティ」でマイク、内部音声は画面収録とシステムオーディオ録音を許可。初回ビルドに Xcode Command Line Tools が必要 |
| Windows 10 / 11（x64 / ARM64） | デスクトップアプリのマイクアクセスを許可。Windows 標準の `tar`、.NET Framework 4.x コンパイラ、Microsoft Visual C++ ランタイムを使用 |
| Ubuntu 互換 Linux（x64 / ARM64） | whisper.cpp 必要ライブラリ、PulseAudio 対応 `/usr/bin/ffmpeg`、PulseAudio / PipeWire-Pulse。内部音声には `/usr/bin/pactl` とモニターソースが必要 |

## プライバシーと注意事項

音声および文字起こしデータはすべてローカルで処理されます。録音を開始する前に、参加者への告知と必要な許可を確認してください（開始前の確認ダイアログは `manulDown.security.showRecordingNotice` で切り替えられます）。
