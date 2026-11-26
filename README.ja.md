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

**… → Settings** で `manulDown.toolbar.items`（**Toolbar: Items**）を検索すると、表示するボタンを選べます。変更は即時反映され、非表示の機能もスラッシュコマンドやショートカットで利用できます。ExportとSettingsは常に **…** に表示します。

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

1. ローカルのデスクトップ版VS Codeでツールバーのマイクを押すか、`Cmd+Alt+R` / `Ctrl+Alt+R`（**ManulDown: Focus Recording Panel** — 閉じていれば開き、開いていればパネルを保ったままエディターとパネルのフォーカスを往復）、または `/record` で右パネルの **Transcription** を開きます。参加者への告知と必要な許可を確認し、再生ボタン（**Start recording**）または `/record`・**ManulDown: Start Recording** から **Microphone**（マイク）、**System audio**（PC内部音声）、**Microphone + system audio**（両方）を `↑`/`↓` または `Ctrl+N`/`Ctrl+P` で選んで確定すると録音が開始され、フォーカスが自動でエディターに戻ります。パネルにフォーカスがあるときは `r`（録音開始）・`h`（履歴）・`p` または `Space`（一時停止/再開）・`s`（停止）・`d`（録音削除）・`Esc`（閉じる）が使え、ヘッダーボタンや履歴・削除確認ポップアップは矢印キーまたは `Ctrl+N`/`Ctrl+P`/`Ctrl+F`/`Ctrl+B` で移動でき、発言リストは `↑`/`↓` または `Ctrl+N`/`Ctrl+P` で移動して `Space`・`Cmd+A`/`Ctrl+A`・`Cmd+C`/`Ctrl+C` で選択・コピーできます。コマンドパレットやキーボードショートカットから **ManulDown: Pause or Resume Recording**・**ManulDown: Stop Recording**・**ManulDown: Recording History** も実行できます。
2. 初回はCPU用ランタイムと選択した多言語モデルを取得します。既定は **base**（約141 MiB）です。VS Codeの設定で `manulDown.transcription.model` を開くと、**tiny**・**base**・**small**・**medium** から次の録音に使うモデルを選べます。事前ダウンロードとキャッシュの削除もこの設定から操作できます。処理が追いつかない場合は、メモリ消費も少ないtinyを選べます。配布バージョンとSHA-256を固定して検証し、取得後の音声認識はオフラインで動作します。
3. 文字起こしパネルの初期幅は300pxです。エディターを狭くすると、目次と同じようにパネルが先に縮んで本文の幅を確保し、広げると元の幅に戻ります。狭い状態でもマイクボタンから開けます。パネルの境界をドラッグすると、そのタブの文字起こし幅を調整できます。右上の **×** を押すと、目次が元の幅に戻ります。パネル上部に **Preparing**（準備中）、**REC**（録音中）、**Finishing**（終了処理中）などの状態が表示され、録音中と一時停止中は経過時間も表示されます。録音中はツールバーのマイクアイコンとパネルの **REC** が赤くなり、マイクを押すと録音状態を変えずにパネルの表示・非表示を切り替えられます。一時停止・再開・停止はパネル上部のボタンから操作します。VS Codeでタブのバッジを有効にしている場合、録音中の文書には 🔴、一時停止中には **Ⅱ** が表示されます。ステータスバーには録音元のファイル名も表示され、クリックすると録音中の文書と操作パネルに戻れます。同時録音はウィンドウごとに1件です。一時停止すると音声入力を解放します。
4. 約4秒ごとに、その時点までの発話を認識します。表示には推論時間が加わります。発言は時刻順に並びます。両方を選んだときは、音が重なっても入力ごとに認識し、発言の横に **Mic**（マイク）または **System**（PC内部音声）を表示します。以前に音声を混ぜて録った履歴は **Mixed audio** と表示します。Markdownへの書き出しやコピーにも入力元が付きます。「partial」と表示される発話は続きの音声に応じて更新され、停止すると末尾まで処理して確定します。過去の発言にスクロールすると追従が止まり、**Back to latest** で戻れます。
5. 発言をクリックして選択できます（`Shift+クリック` で範囲選択、`Cmd+クリック`／`Ctrl+クリック` で追加・解除、**Select all** で全選択）。選択すると **Copy**（選択した発言をコピー）と **Clear**（選択解除）が表示されます。発話がある状態で録音を終了すると、`manulDown.transcription.directory` で指定したフォルダ（既定: `transcripts/${documentName}/YYYYMMDD-HHmmss.md`、日付順は `manulDown.dateFormat` で変更可能）に自動保存され、そのファイルが履歴の正本になります（`manulDown.transcription.autoSave` で切り替え可能）。自動保存を無効にした場合は、パネル上部に手動書き出し用の **Save as Markdown…** ボタンが表示されます。パネル右上の **×** の隣にある時計アイコン（**Recording history**）を押すと履歴が開き、この文書の記録を先頭に同じプロジェクト内の他の記録も一覧表示されます。行を選ぶと内容が開き、履歴行またはパネル右上のゴミ箱アイコン（一時停止中・停止後に表示）から **Discard recording** で削除できます。手動で書き出したファイルは保持されます。

| デスクトップ環境 | 入力・動作条件 |
| --- | --- |
| macOS 13.3以降、Apple Silicon／Intel | 標準マイクはAVFoundation、内部音声はScreenCaptureKitを使用します。「プライバシーとセキュリティ」で「マイク」と、内部音声を使う場合は「画面収録とシステムオーディオ録音」（旧版は「画面収録」）を許可します。初回のヘルパービルドにはXcode Command Line Toolsが必要です。 |
| Windows 10／11、x64／ARM64 | WASAPIで標準マイクと標準再生デバイスのループバックを取得します。デスクトップアプリのマイクアクセスを許可してください。Windows標準のtar、.NET Framework 4.xコンパイラ、対象CPU用のMicrosoft Visual C++ランタイムを使用します。 |
| Ubuntu互換Linux、x64／ARM64 | 公式whisper.cppバイナリが必要とするシステムライブラリ、PulseAudio入力付きの `/usr/bin/ffmpeg`、PulseAudioまたはPipeWire-Pulseが必要です。内部音声には `get-default-sink` が使える `/usr/bin/pactl` と標準出力のモニターソースも必要です。 |

モデル、ランタイム、録音中・復元用の一時記録は `globalStorageUri/transcription/{models,runtime,sessions}` に保存します。標準プロファイルではVS Codeのユーザーデータディレクトリにある `User/globalStorage/ktgrryt.manuldown/` の配下です。発話がある録音が完了すると、`manulDown.transcription.autoSave` が有効な場合はMarkdownと同じフォルダの `transcripts/<文書名>/YYYYMMDD-HHmmss.md` へ保存して一時記録を整理します。異常終了時は **Recording history** から最後に書き込まれた認識結果まで復元できます。音声はメモリとローカルプロセス間のパイプで扱い、音声・文字起こし内容を外部へ送信しません。

速度はCPUとモデルによって変わります。Apple M1と読み込み済みbaseモデルでは、公式の英語サンプルの冒頭4秒を約0.64〜0.69秒で認識しました。初回はモデルの読み込み時間が加わります。長い連続発話は音量の低い位置で分割するため、単語の途中で区切られることがあります。小声、同時発話、音楽も認識精度に影響します。Windows・Linuxでは推論ごとに公式CLIを起動します。録音にはデスクトップ版VS Codeと、手元のPCで動作するManulDown拡張ホストが必要です。macOSの認識経路は録音済み音声で確認済みです。各OSの実デバイスでの許可と音声ルーティングは未検証です。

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
| `/record` | 文字起こしパネルを開いて録音入力を選択 |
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
| `manulDown.toolbar.visible` | `true` | ツールバーを表示 |
| `manulDown.toolbar.items` | 項目ごとの初期値 | チェックボックスで表示項目を選択。H1〜H6に対応 |
| `manulDown.toc.enabled` | `true` | 見出しがある場合に目次を自動表示 |
| `manulDown.callout.defaultService` | `github` | 起動時に `/callout` で使う形式。コールアウトの **…** でサービスを選ぶと、VS Codeのウィンドウを再起動・再読み込みするまで、そのウィンドウ内の新しいコールアウトに使われます。[対応サービス](docs/callouts.md) |
| `manulDown.openByDefault` | `true` | Markdownを既定でManulDownで開く |
| `manulDown.dateFormat` | `YYYYMMDD` | 日時表示（録音履歴など）や日付付きファイル名（保存される文字起こしなど）の日付順（`YYYYMMDD`・`DDMMYYYY`・`MMDDYYYY`） |
| `manulDown.list.dashStyle` | `false` | 箇条書きのマーカーに `-` を使用 |
| `manulDown.list.indentSize` | `2` | 文書のスタイルを検出できない場合のインデント幅（`2` / `4` スペース） |
| `manulDown.images.directory` | `images/${documentName}` | 貼り付け・取り込み画像の保存先フォルダ。`${documentName}` と `${workspaceFolder}` に対応 |
| `manulDown.images.moveWithDocument` | `true` | 文書の移動・名前変更に画像を追随 |
| `manulDown.transcription.model` | `base` | 次の録音で使うローカル文字起こしモデル（`tiny`・`base`・`small`・`medium`）。 |
| `manulDown.transcription.autoSave` | `true` | 発話がある録音終了時に自動保存し、履歴の正本として使用（有効時はパネルのダウンロードボタンを非表示） |
| `manulDown.transcription.directory` | `transcripts/${documentName}` | 文字起こしの自動保存先フォルダ。`${documentName}` と `${workspaceFolder}` に対応 |
| `manulDown.pdf.browserPath` | 空文字 | PDF生成とWord出力時の図の描画に使うChrome・Edge・Chromiumの実行ファイル。空の場合は自動検出（ユーザー設定のみ） |
| `manulDown.security.allowRemoteImages` | `false` | リモートのHTTP/HTTPS画像を表示 |
| `manulDown.security.allowRemoteImageImport` | `false` | リモートのHTTP/HTTPS画像をダウンロードして取り込み |
| `manulDown.security.allowFileLinks` | `false` | `file://` やワークスペース外のローカルリンクを開く |
| `manulDown.security.showRecordingNotice` | `true` | 録音開始前に参加者への告知と許可確認の注意ダイアログを表示 |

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
