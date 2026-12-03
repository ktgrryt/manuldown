[English](./README.md) / [日本語](./README.ja.md)

# ManulDown for VSCode

ManulDownは、Markdownの表示結果を見ながら編集できるVSCode拡張機能です。変更はMarkdownファイルに反映されます。

![ManulDownの編集画面](./images/image.png)

## 主な機能

- 見出し、文字装飾、リスト・タスクリスト、表のWYSIWYG編集
- 画像の貼り付け・ドラッグ＆ドロップと、文書移動時の画像の追随
- URL・ワークスペース内ファイルへのリンク、脚注、自動目次
- シンタックスハイライト付きコードブロック、TeX数式、Mermaid図
- マイク・PC内部音声のローカルリアルタイム文字起こし
- PDFプレビュー、プレビュー内での改ページ・用紙設定の調整とエクスポート
- Markdown記法の自動変換、検索、Undo/Redo
- 高コントラストを含むVSCodeテーマへの追従

## 使い方

1. Markdownファイル（`.md`）を開きます。
2. コマンドパレットから **ManulDown: Open with ManulDown Editor** を実行します。

エクスプローラーでファイルを右クリックし、**Open With… → ManulDown** から開くこともできます。

エディター右上のコード／鉛筆ボタン、または `Cmd+Option+M` / `Ctrl+Alt+M` で原文とManulDownを切り替えられます。カーソル位置と選択範囲は引き継ぎます。

### 基本的な編集

ツールバーから書式の変更や要素の挿入ができます。幅に収まらないボタンは **…** メニューに表示します。

**… → Settings**（または `/settings`）で `manulDown.toolbar.items`（**Toolbar: Items**）を検索すると、文字起こし（マイク）・Export・Clean Up Unused Images・Settingsを含む各ボタンの表示位置を `toolbar`（ツールバーに表示）・`menu`（常に **…** メニューに表示）・`hidden`（非表示）から選べます。変更は即時反映され、すべての項目を `hidden` にするとツールバー自体が非表示になります。非表示の機能もスラッシュコマンド、ショートカット、またはコマンドパレットから利用できます。

| ボタン | 操作 |
| --- | --- |
| **B** / **I** / **&lt;/&gt;** | 太字・斜体・インラインコードを切り替え |
| **H1〜H6** | 見出しレベルを変更（初期状態はH1〜H3） |
| **• / 1. / ☑** | 箇条書き・番号付きリスト・タスクリストに切り替え |
| **Link** | リンクを挿入・編集 |
| **Footnote** | 脚注を追加 |
| **Code** | コードブロックを挿入 |
| **Math** / **Math Block** | インライン数式・数式ブロックを挿入 |
| **Image** | 画像ファイルを取り込んで挿入 |

`# 見出し`、`**太字**`、`*斜体*`、`- 項目`、`1. 項目` などのMarkdown記法も入力中に変換します。コードブロックは `` ```javascript `` のように言語を指定して `Enter` で作成できます。

### ローカルでのリアルタイム文字起こし

デスクトップ版VS Codeでツールバーのマイク、`Cmd+Alt+R` / `Ctrl+Alt+R`、または `/record` から **Transcription** パネルを開き、**Microphone**（マイク）・**System audio**（PC内部音声）・**Microphone + system audio**（両方）を選んで録音します。

- **オフラインモデル**: 初回にランタイムと既定の **base** モデルを取得（SHA-256検証済み）し、以降はオフラインで動作します。macOSではGPU（Metal）が処理するためCPUはほとんど使わず、GPUを使えないMacではCPUに切り替わります（WindowsとLinuxはCPU）。モデルの切り替え（`tiny`〜`medium`）やキャッシュ管理は `manulDown.transcription.model` から行えます。
- **リアルタイム認識**: 録音を始めて約2秒で最初の言葉が表示され（録音できているかすぐ分かります）、以降は約4秒ごとに更新します。両方選択時は **Mic** / **System** を分けて記録します。一時停止・再開・停止はパネルやコマンドパレットから操作できます（同時録音はウィンドウごとに1件）。
- **コピーと履歴**: 発言を選択してコピーできるほか、**Recording history** から過去の記録を参照・削除できます。終了した録音は `manulDown.transcription.directory`（既定: `transcripts/${documentName}/YYYYMMDD-HHmmss.md`）に自動保存されます（`manulDown.transcription.autoSave` で切り替え可能）。

| 環境 | 動作条件 |
| --- | --- |
| macOS 13.3以降（Apple Silicon / Intel） | 「プライバシーとセキュリティ」でマイク、内部音声は画面収録とシステムオーディオ録音を許可。初回ビルドにXcode Command Line Toolsが必要 |
| Windows 10／11（x64 / ARM64） | デスクトップアプリのマイクアクセスを許可。Windows標準の `tar`、.NET Framework 4.xコンパイラ、Microsoft Visual C++ランタイムを使用 |
| Ubuntu互換Linux（x64 / ARM64） | whisper.cpp必要ライブラリ、PulseAudio対応 `/usr/bin/ffmpeg`、PulseAudio/PipeWire-Pulse。内部音声には `/usr/bin/pactl` とモニターソースが必要 |

音声や文字起こし内容はローカルのみで処理され、外部へ送信しません。録音前に参加者への告知と必要な許可を確認してください。

### リンク

テキストを選択し、**Link**、`/link`、または `Cmd+K` / `Ctrl+K` で入力欄を開きます。URL（HTTP・HTTPS・`mailto:`）、ワークスペース内の絶対パス、`./` / `../` で始まる相対パスを入力し、**Apply** または `Enter` で確定します。2文字以上入力するとファイル候補を検索できます。

ワークスペース内のファイルは相対リンクとして保存します。選択したテキストへ絶対パスを直接貼り付けてもリンクを作成できます。無効なパスやワークスペース外のパスは通常のテキストとして貼り付けます。

リンクは `Cmd+Click` / `Ctrl+Click`、またはリンク内で `Cmd+Enter` / `Ctrl+Enter` を押すと開きます。

### 脚注

**Footnote** または `/footnote` で追加し、文書末尾の注釈を直接編集できます。Markdownの `[^ラベル]` と `[^ラベル]: 注釈` に対応し、画面上では本文の参照順に並びます。

- **移動**: 本文の参照番号をクリックすると注釈へ、注釈の「↩」で本文へ戻ります。
- **削除**: 注釈一覧の番号を選んで `Backspace` を押すと、注釈と参照をまとめて削除します。本文の最後の参照を消した場合も、対応する注釈を削除します。

本文をコピー・移動すると、対応する注釈も保持されます。

### 画像と文書の移動

画像は貼り付け、ドラッグ＆ドロップ、**Image** ボタンから取り込めます。保存先はMarkdownと同じフォルダの `images/<文書名（拡張子なし）>/` です。

画像の端で `←` / `→` を押して画像を選択すると、`Shift+↑` / `Shift+↓` で拡大・縮小できます。

VSCode内で `.md` を移動・名前変更すると、そのフォルダ内の使用中の画像も追随し、リンクを更新します。共有画像はコピーし、未使用の画像は元に残します。文書と画像の移動はまとめて取り消せます。

画像の追随には、移動元・移動先がともに信頼済みワークスペース内にあり、`markdown.updateLinksOnFileMove.enabled` が `never` であることが必要です。`manulDown.images.moveWithDocument` を `false` にすると無効にできます。

どのMarkdownファイルからも参照されていない画像は、**… → Unused Images…**、エクスプローラーでの `.md`／フォルダ右クリック、またはコマンドパレット（**Clean Up Unused Images**／**Clean Up Unused Images in Workspace**）から確認のうえゴミ箱へ移動できます（空になった画像フォルダも整理します）。ManulDown上ではサムネイル付きの確認ポップアップが表示され、信頼済みワークスペース内でのみ動作します。

### コピー

- **Copy as Markdown**: 選択範囲を右クリックして **Copy as Markdown** を選ぶか、`Cmd+Shift+C` / `Ctrl+Shift+C` で実行します。書式・リンク・画像・脚注も保持します。
- **通常のコピー**: 画像単体はPNG、文章と画像や複数画像は画像を埋め込んだHTMLとしてコピーします。貼り付け先のHTML対応が必要です。アニメーションは静止画になります。

読み込めない画像などは、警告を表示して画像の参照とテキストをコピーします。

### 数式

TeXの数式を[KaTeX](https://katex.org/supported.html)で表示します。

- **インライン数式**: `$E = mc^2$` のように、区切りの `$` の内側に空白を置かず入力します。クリックまたは選択後の `Enter` で編集し、`Enter` で確定、`Esc` でキャンセルします。
- **数式ブロック**: 空行で `$$` を入力して `Enter` を押すか、`/math` または **Math Block** を使います。**Preview** スイッチでTeXの編集と数式表示を切り替えます。

```` ```math ```` のコードブロックにも対応しています。変更していない数式は元の記法を保持します。

### Mermaid図

言語を `mermaid` にしたコードブロックを作成し、**Preview** スイッチでソースと図を切り替えます。コピーアイコンでソースをコピー、ダウンロードアイコンでPNG／SVGを保存できます。

拡大アイコンで図をエディタ領域いっぱいに表示します。ホイールでズーム、ドラッグや矢印キーで移動し、**Fit** で全体表示、`Esc` で閉じます。

### HTMLへのエクスポート

ツールバーの **… → Export → HTML** から、単一の `.html` ファイルを保存できます。スタイル・画像・コードの色分け・数式のフォント・Mermaidの描画処理を内蔵するため、オフラインでもブラウザーで開けます。出力時のChromeやEdgeのインストールは不要です。数式と図は、JavaScriptが有効なブラウザーで開いたときに描画されます。レイアウトは画面幅に合わせて調整されます。

リモート画像は `manulDown.security.allowRemoteImages` の設定に従い、読み込めない画像やブロックされた画像は代替テキストで表示します。PDFと同様に、外部Webリンクと文書内リンクを保持し、ワークスペース内のファイルへのリンクは除外します。

### Wordへのエクスポート

ツールバーの **… → Export → DOCX** から、編集中の文書を `.docx` で保存できます。見出し、表、リスト、脚注はWordでも編集できます。分数、行列、複数行の式は編集可能なWord数式になり、数式ブロックは中央に配置されます。表の列揃え、注意書きの配色、コードの字下げと色分けも引き継ぎます。

Mermaid図、色や罫線の再現が必要な数式、WebPなどの画像には、PDF出力と同じChromeまたはEdgeを使います。描画した結果は文書に埋め込みます。図を描画できないときはコードを残し、保存時にお知らせします。リモート画像にはHTML・PDF出力と同じ設定が適用されます。

### PDFへのエクスポート

ツールバーの **… → Export → PDF** から、ページ単位のプレビューを開きます。

- **Layout**: 用紙サイズ、縦横、余白、文字サイズ、ページ番号を調整します。
- **Page breaks**: ONにしてブロック間の線をクリックすると、改ページを追加できます。**Remove page break** / **Clear all** で解除し、**Done** で編集を終えます。
- **Export…**: プレビューに表示したPDFを保存します。画像・数式・Mermaid図も含まれます。

改ページはMarkdown本文を変えず、現在のVSCode環境に文書ごとに保存します。本文の編集後は **Refresh preview** で更新すると、可能な範囲で改ページも引き継ぎます。

PDF出力にはVSCode DesktopのローカルワークスペースとGoogle ChromeまたはMicrosoft Edgeが必要です。ブラウザーは自動検出します。必要に応じて `manulDown.pdf.browserPath` に実行ファイル（macOSでは `.app` も可）を指定してください。

### Markdown (ZIP)へのエクスポート

ツールバーの **… → Export → Markdown (ZIP)** から、編集中のMarkdownファイルと参照されている画像を1つの `.zip` アーカイブにまとめて保存できます。同梱した画像はアーカイブ内の `images/` に配置し、書き出した `.md` ファイル内の画像パスを対応する相対パスへ自動調整します。本文のその他の記法はそのまま保持します。

リモート画像は `manulDown.security.allowRemoteImages` の設定に従います。読み込めない画像やブロックされた画像は元のリンクを保持したまま保存し、保存時にお知らせします。

### Markdown原文の保持

ファイルを開くだけでは原文を変更しません。編集時も、未変更のブロックやインライン書式、表の空白、空行などは元の記法を保持します。

フロントマター、raw HTML、参照定義も原文を保持します。`[!NOTE]` などのGitHubアラートのマーカーは、読み取り専用の原文として表示します。

### スラッシュコマンド

行頭または空白の後に `/` を入力すると挿入メニューを開きます。文字の直後では `Control+/`（macOS）/ `Alt+/`（Windows/Linux）を使えます。文字を入力して候補を絞り、矢印キーや `Tab` で選択、`Enter` で実行、`Esc` でキャンセルします。

| コマンド | 操作 |
| --- | --- |
| `/link` | リンクを挿入 |
| `/toc` | 見出しに合わせて自動更新する目次ブロックを挿入 |
| `/footnote` | 脚注を追加し、注釈を編集 |
| `/table` | 2×2の表を挿入 |
| `/quote` | 引用に変換・挿入 |
| `/callout` | 設定したサービスのコールアウトを挿入 |
| `/code` | コードブロックを挿入 |
| `/math` | 数式ブロックを挿入 |
| `/inline-math` | インライン数式を挿入 |
| `/checkbox` | タスクリストを作成 |
| `/export-pdf` | PDFのエクスポートプレビューを開く |
| `/export-html` | HTMLファイルとして保存 |
| `/export-word` | Word文書（`.docx`）として保存 |
| `/export-zip` | Markdownと関連画像をZIPファイルとして保存 |
| `/record` | 文字起こしパネルを開いて録音入力を選択 |
| `/backlinks` | バックリンクパネルを開いてこの文書への参照を表示 |
| `/settings` | ManulDownの設定を開く |

`/toc` の目次は見出しの変更に合わせて更新し、項目をクリックすると見出しへ移動できます。中身は読み取り専用です。枠の余白をクリックして `Backspace` / `Delete` で全体を削除できます。既存の通常リスト形式の目次は、`/toc` で挿入し直すと自動更新できます。

スラッシュメニューはコードブロック内、表のセル内、IME変換中には表示しません。

`~/.manuldown/meeting-minutes.md` のようにファイルを置くと、`/meeting-minutes` で内容を挿入できます。名前の英字は小文字、空白は `-` に変換し、コマンド名が重複するものは無視します。

### キーボードショートカット

| 操作 | macOS | Windows / Linux |
| --- | --- | --- |
| 太字 | `Cmd+B` | `Ctrl+B` |
| 斜体 | `Cmd+I` | `Ctrl+I` |
| 取り消し線 | `Cmd+Shift+X` | `Alt+Shift+5` |
| リンクを挿入 | `Cmd+K` | `Ctrl+K` |
| 挿入メニュー | `Control+/` | `Alt+/` |
| リンクを開く | `Cmd+Enter` | `Ctrl+Enter` |
| Markdownとしてコピー | `Cmd+Shift+C` | `Ctrl+Shift+C` |
| 元に戻す／やり直し | `Cmd+Z` / `Cmd+Shift+Z` | `Ctrl+Z` / `Ctrl+Shift+Z` |
| 検索 | `Cmd+F` | `Ctrl+F` |
| 次／前の検索結果 | `Enter` / `Shift+Enter` | `Enter` / `Shift+Enter` |
| エディタを切り替え | `Cmd+Option+M` | `Ctrl+Alt+M` |
| 文字起こしパネルをフォーカス／往復 | `Cmd+Option+R` | `Ctrl+Alt+R` |
| バックリンクパネルをフォーカス／往復 | `Cmd+Option+K` | `Ctrl+Alt+K` |

#### 表の操作

セルの範囲・行・列を選択すると、ツールバーの書式を選択セル全体に適用・解除できます。

| 操作 | macOS | Windows / Linux |
| --- | --- | --- |
| 行／列を挿入 | `Cmd+Ctrl+Shift+↑/↓/←/→` | `Ctrl+Shift+Alt+↑/↓/←/→` |
| 列を選択 | `Ctrl+Shift+Option+↑/↓` | `Ctrl+Alt+↑/↓` |
| 行を選択 | `Ctrl+Shift+Option+←/→` | `Ctrl+Alt+←/→` |
| 選択した列／行を移動 | `Shift+←/→`（列）、`Shift+↑/↓`（行） | `Shift+←/→`（列）、`Shift+↑/↓`（行） |

#### Emacsキーバインド（macOSのみ）

| 操作 | キー |
| --- | --- |
| カーソルを上／下へ移動 | `Ctrl+P` / `Ctrl+N` |
| カーソルを左／右へ移動 | `Ctrl+B` / `Ctrl+F` |
| 行の先頭／末尾へ移動 | `Ctrl+A` / `Ctrl+E` |
| 行・リスト項目を削除 | `Ctrl+K` |
| 最後に `Ctrl+K` で削除したテキストを貼り付け | `Ctrl+Y` |
| 前の1文字を削除 | `Ctrl+H` |

### 設定

ツールバーの **… → Settings** または `/settings` でManulDownの設定を開けます。

| 設定 | 既定値 | 説明 |
| --- | --- | --- |
| `manulDown.toolbar.items` | 項目ごとの初期値 | 各ボタンの表示位置を `toolbar`・`menu`（**…**）・`hidden` から選択（H1〜H6・文字起こし・Export・Clean Up Unused Images・Settingsを含む）。すべて `hidden` にするとツールバーを非表示 |
| `manulDown.toc.enabled` | `true` | 見出しがある場合に目次を自動表示 |
| `manulDown.callout.defaultService` | `github` | 起動時に `/callout` で使う形式。コールアウトの **…** でサービスを選ぶと、VS Codeのウィンドウを再起動・再読み込みするまで、そのウィンドウ内の新しいコールアウトに使われます。[対応サービス](docs/callouts.md) |
| `manulDown.openByDefault` | `true` | Markdownを既定でManulDownで開く |
| `manulDown.dateFormat` | `YYYYMMDD` | 日時表示や日付付きファイル名の日付順（`YYYYMMDD`・`DDMMYYYY`・`MMDDYYYY`） |
| `manulDown.list.dashStyle` | `false` | 箇条書きのマーカーに `-` を使用 |
| `manulDown.list.indentSize` | `2` | 文書のスタイルを検出できない場合のインデント幅（`2` / `4` スペース） |
| `manulDown.images.directory` | `images/${documentName}` | 画像の保存先フォルダ（`${documentName}`・`${workspaceFolder}` 対応） |
| `manulDown.images.moveWithDocument` | `true` | 文書の移動・名前変更に画像を追随 |
| `manulDown.transcription.model` | `base` | ローカル文字起こしモデル（`tiny`・`base`・`small`・`medium`） |
| `manulDown.transcription.autoSave` | `true` | 完了した文字起こしを自動保存し、履歴に使用 |
| `manulDown.transcription.directory` | `transcripts/${documentName}` | 文字起こしの自動保存先フォルダ（`${documentName}`・`${workspaceFolder}` 対応） |
| `manulDown.transcription.reminderMinutes` | `120` | 切り忘れ防止のモーダル確認を表示するまでの録音時間（分、`0` で無効、ユーザー設定のみ） |
| `manulDown.pdf.browserPath` | 空文字 | PDF・Word描画用のChrome／Edge／Chromium実行ファイル（空なら自動検出、ユーザー設定のみ） |
| `manulDown.security.allowRemoteImages` | `false` | リモートのHTTP/HTTPS画像を表示 |
| `manulDown.security.allowRemoteImageImport` | `false` | リモートのHTTP/HTTPS画像をダウンロードして取り込み |
| `manulDown.security.allowFileLinks` | `false` | `file://` やワークスペース外のローカルリンクを開く |
| `manulDown.security.showRecordingNotice` | `true` | 録音開始前に参加者への告知・許可確認ダイアログを表示 |

`manulDown.security.*` はユーザー設定でのみ変更できます。有効にすると、外部サーバーへの通信・画像のダウンロードや、ローカルファイル・アプリ・ネットワーク共有を開く操作が可能になります。信頼できるMarkdownを使う場合にのみ有効にしてください。

リンク作成時にURLへアクセスすることはありません。ワークスペース外のローカルリンクを開くには、`manulDown.security.allowFileLinks` が必要です。

## 開発

開発にはNode.js 22.13以上を使用してください。

```sh
npm ci
npm run compile
npm test
npm run lint
```

実際のブラウザーによるPDF生成・プレビューの検証は、ChromeまたはEdgeがある環境で `npm run test:pdf` を実行します。

`npm run watch` でTypeScriptの変更を監視できます。拡張機能のコードは `src/`、エディタのUIは `media/`、テストは `test/` にあります。変更履歴は [CHANGELOG.md](./CHANGELOG.md) を参照してください。

## ライセンス

[MIT](./LICENSE)

UIアイコンにはApache 2.0のIBM [Carbon Icons](https://github.com/carbon-design-system/carbon/tree/main/packages/icons)を使用しています。[第三者ライセンスの表記](./THIRD_PARTY_NOTICES.md)を参照してください。
