---
title: "Firefox を閉じると daemon が道連れに消えた：Windows のジョブオブジェクトと breakaway"
summary: Firefox 拡張と Native Messaging でつないだ常駐プロセス（daemon）が、Windows で Firefox を閉じるとログも残さず消えていた。原因はジョブオブジェクト。親子プロセス、ジョブオブジェクト、CREATE_BREAKAWAY_FROM_JOB を初歩から整理し、Node からは付けられないフラグを、PowerShell → WMI → タスク スケジューラ → 警告付きの起動、の 4 段で回り込んだ話。
publishedAt: 2026-12-11T01:20:00+09:00
---

# はじめに

Inari MCP for Firefox は、Claude Code から Firefox を操作するための拡張機能。2026-09 の末、まだ自分用（非公開）の KitsuneMCP として作っていた頃に、Windows で Firefox を閉じると、裏で動いている daemon まで一緒に消える事象に当たった。

Windows のプロセスの仕組みはほとんど知らない状態から調べたので、勉強したことを順に書いておく。用語は出てきたところで短く説明する。調べ物と実装は AI（Claude Code）と壁打ちしながら進めた。どの経路を残すか、全部失敗したときにどう振る舞わせるかはこっちで決めている。

# 登場するもの

先に、誰が誰を起動しているかを整理しておく。

- **拡張機能**：Firefox の中で動く。ページを開く、クリックする、スクリーンショットを撮る、といった操作をする
- **Native Host**：Firefox が起動する小さな Node.js のプログラム。拡張機能とは標準入出力でやりとりする
- **daemon**：Native Host が起動する常駐プロセス。Claude Code のセッション（複数あってよい）とつながっていて、ブラウザ操作の命令を Native Host 経由で拡張機能に渡す

daemon は Firefox のためではなく、Claude Code のセッションのためにいる。誰も使わなくなったら自分で終わる作りで、Native Host は daemon を止めない。Firefox を閉じても、Claude Code 側は次にブラウザを開いたときにそのまま続きを使える、というのが狙いだった。

# Native Messaging とは

拡張機能はブラウザの中の制限された環境で動くので、ファイルを自由に読んだり、PC のプログラムを起動したりはできない。Native Messaging は拡張機能と PC に入っている普通のプログラム（ネイティブアプリ）をつなぐための仕組み。

- ネイティブアプリの場所はマニフェスト（JSON）に書いてブラウザに登録しておく。Windows ではレジストリにマニフェストの場所を書く
- 拡張機能が `runtime.connectNative()` を呼ぶと、ブラウザがネイティブアプリを起動する
- やりとりは標準入力と標準出力。メッセージは JSON で、先頭に 32 ビットの長さが付く

Inari MCP の Native Host は、このネイティブアプリにあたる。**Native Host を起動するのはブラウザ**で、この点が後の話に大きく関わってくる。

# 親プロセスと子プロセス

プログラムを起動すると、OS はプロセスを 1 つ作る。あるプロセスが別のプロセスを起動したとき、起動した側を親プロセス、された側を子プロセスと呼ぶ。今回の並びはこうなっている。

- Firefox（親） → Native Host（子）
- Native Host（親） → daemon（子。Firefox から見ると孫）

子は親からいくつかのものを受け継ぐ。環境変数、継承を許したファイルやパイプのハンドル（OS の資源を指す番号のようなもの）、作業ディレクトリ。それから Windows では、親が入っているジョブオブジェクトも受け継ぐ。これが今回の主役になる。

Windows では、親が終わっただけで子が終わることはない。Node.js の `child_process.spawn()` には `detached: true` というオプションがあり、Node.js のドキュメントにも「Windows では、親が終わった後も子が動き続けられるようになる」と書いてある。daemon はこれで起動していたので、Native Host が終わっても残るはずだった。

# 症状

Firefox を閉じると、Claude Code 側のブラウザ操作の呼び出しが失敗するようになった。daemon のプロセスが無くなっている。

daemon は終わるときにログを書く。ところが daemon.log には、終了のログが 1 行も無かった。自分で終わったのなら何か残るはずなので、外から強制終了されたと考えるのが自然になる。消えるのは決まって Firefox を閉じたときで、`detached: true` で起動していても消える。つまり「親が終わったから」ではなく、Firefox が何かしている。

ここで MDN の Native messaging のページに行き当たった。

> On Windows, the browser puts the native application's process into a Job object and kills the job.

Windows では、ブラウザはネイティブアプリのプロセスをジョブオブジェクトに入れて、ジョブごと終わらせる、とある。daemon は Native Host の子なので、同じジョブに入っていた。

ここまでの流れは当時のコミットの記録と MDN から振り返って組み立てたもの。

# ジョブオブジェクトとは

ジョブオブジェクトは複数のプロセスを 1 つのまとまりとして扱うための Windows の仕組み。入れ物のようなもので、まとめて制限をかけたり（メモリの量、優先度など）、まとめて終わらせたりできる。Microsoft Learn の「Job Objects」のページから、今回に関係するところを拾うとこうなる。

- プロセスがジョブに入ると、その後に `CreateProcess` で作った子も、既定で同じジョブに入る
- `TerminateJobObject` を呼ぶと、ジョブの中のプロセスが全部終わる
- `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` を付けたジョブは、ジョブを指すハンドルが全部閉じた時点で、中のプロセスが全部終わる
- ジョブ側が `JOB_OBJECT_LIMIT_BREAKAWAY_OK` を許していれば、`CreateProcess` に `CREATE_BREAKAWAY_FROM_JOB` を付けて起動した子は、ジョブの外に出られる

Firefox がこのどの方法でジョブを終わらせているかまでは追っていない。どちらにしても、ジョブごと終わるときは強制終了になる。プロセスは後片付けの処理を走らせる間もなく消えるので、ログが残らなかったのはこのためだと考えている。

# なぜ Firefox は子をジョブごと終わらせるのか

MDN には理由までは書かれていない。ネイティブアプリが起動したプロセスを、拡張機能の接続が切れた後やブラウザを閉じた後に残さないため、と読むのが素直だと思う。Linux と macOS でも、ブラウザはネイティブアプリに `SIGTERM`、続けて `SIGKILL` を送り、別のプロセスグループに抜けていない子にも届く、と MDN にある。ブラウザとしては、自分が起動したものは自分で片付けたいわけだ。

とはいえ、今回の daemon は Firefox より長生きしてほしいプロセス。MDN も同じ段落で抜け道を書いている。

> If the native application launches additional processes and wants them to remain open after the native application is killed, then the native application must launch the additional process with the CREATE_BREAKAWAY_FROM_JOB flag, such as by using CreateProcess.

残したいプロセスは `CREATE_BREAKAWAY_FROM_JOB` を付けて起動しなさい、ということ。これが breakaway（ジョブからの離脱）。

# Node.js からは CREATE_BREAKAWAY_FROM_JOB を付けられない

`CREATE_BREAKAWAY_FROM_JOB` は、Windows の `CreateProcess` 関数に渡す「プロセス作成フラグ」の 1 つ。Microsoft Learn の「Process Creation Flags」に一覧がある。

困ったのは、Node.js の `spawn()` にこれを付ける方法が無いこと。`spawn()` は内部で libuv というライブラリを通して `CreateProcess` を呼ぶが、`detached: true` で付くのはコンソールとプロセスグループを切り離すフラグで、ジョブからは抜けない。作成フラグを自由に足すオプションも無い。間に `cmd /c start` を挟んでも、cmd も start で起動したものも同じジョブに入ったままになる。

そこで、`CreateProcess` を直接呼べる別のプログラムに、daemon の起動を頼むことにした。

# 4 段のフォールバック

最終的に、次の順で試す形になっている（`packages/native-host/src/outside-job.ts`）。

1. PowerShell から `CreateProcess` を呼び、`CREATE_BREAKAWAY_FROM_JOB` を付けて起動する
2. WMI に起動を頼む
3. タスク スケジューラの一回限りのタスクで起動する
4. 全部だめなら、警告を出してジョブの中で起動する

最初に作ったのは 1 と 4 だけで、2 と 3 は翌日に足した。順に見ていく。

## 1. PowerShell から CreateProcess を呼ぶ

PowerShell は C# のコードをその場でコンパイルして（`Add-Type`）、Windows の API を直接呼べる。そこで、`CreateProcess` で daemon を起動する短い C# を書き、PowerShell に実行させる。

付けているフラグは 3 つ。

- `CREATE_BREAKAWAY_FROM_JOB`：ジョブの外で起動する
- `CREATE_NO_WINDOW`：コンソールのウィンドウを出さない
- `CREATE_NEW_PROCESS_GROUP`：新しいプロセスグループの先頭にする。Ctrl+C のシグナルが届かなくなる

細かいところで気を使った点もある。

- **継承するハンドルをログのファイルだけに絞る。** `PROC_THREAD_ATTRIBUTE_HANDLE_LIST` という属性で、子に渡すハンドルを列挙できる。PowerShell の標準入出力は Native Host とつながったパイプなので、daemon がそれを受け継ぐと、PowerShell が終わってもパイプが閉じない。Native Host は「パイプが閉じた＝PowerShell が終わった」で待ちを解いているので、そこで止まってしまう
- **パスはコマンドラインではなく環境変数で渡す。** Node.js の実行ファイル、daemon のスクリプト、ログの場所を環境変数に入れて PowerShell を起動する。引用符のエスケープを考えなくて済む
- **スクリプトは `-EncodedCommand` で渡す。** UTF-16LE にして Base64 にしたもの。これも引用符の問題を避けるため
- **待ちは 20 秒。** C# のコンパイルに 1〜2 秒かかる

この経路は、Firefox のジョブが離脱を許していることが前提になる。許していなければ `CreateProcess` が失敗するので、そのときは次の手に回す。MDN が breakaway を案内しているので、Firefox のジョブは許していると読める。

使い捨てのプロファイルと別のポートで試し、Firefox を閉じても daemon が残ること、daemon.log に書き込まれること、nm-probe が通ることを確かめた。nm-probe は Firefox と同じ形で Native Host を起動して `ping` と `status` を送り、daemon まで届くかを見る検査用のスクリプト。

## 2. WMI に起動を頼む

ところが、PowerShell が使えない環境もある。こっちが使う PC にも、事情があって PowerShell が使えないものがある。PowerShell に頼りきると、そういう環境では毎回 4 段目に落ちる。

そこで、PowerShell を使わない経路を足した。1 つ目は WMI（Windows Management Instrumentation）。Windows の管理用の仕組みで、`Win32_Process` クラスの `Create` メソッドでプロセスを起動できる。

この方法では、起動を実際に行うのが WMI のサービス側のプロセスになる。Microsoft Learn の「Job Objects」にも、`Win32_Process.Create` で作った子はジョブに入らない、と書いてある。こちらは離脱の許可も要らない。

呼び出しには cscript を使う。VBScript を実行する Windows 標準のコマンドで、PowerShell は要らない。VBScript は 10 行ほどで、受け取った引数を引用符でくるんでつなぎ、ウィンドウを出さない設定で `Win32_Process.Create` を呼ぶだけ。

## 3. タスク スケジューラの一回限りのタスク

WMI もだめなら、タスク スケジューラを使う。手順は 3 つ。

1. `schtasks /Create` で、XML からタスクを作る
2. `schtasks /Run` で、すぐに実行する
3. `schtasks /Delete` で、タスクを消す

タスクを起動するのはタスク スケジューラのサービスなので、こちらも Firefox のジョブの外になる。タスクを消しても、起動済みのプロセスはそのまま動き続ける。

タスクの設定は手動で実行するだけ、時間制限なし（`PT0S`）、同じユーザー、管理者権限なし（`LeastPrivilege`）、非表示。XML のファイルは schtasks の求めに合わせて UTF-16LE で書き、先頭に BOM を付けている。

## WMI とタスク スケジューラの共通の仕掛け：トランポリン

2 と 3 には共通の弱点がある。起動を頼んだ先が Firefox とは別のプロセスなので、Native Host の環境変数が引き継がれない。daemon の設定は `FOX_` で始まる環境変数で渡しているし、ログの場所と作業ディレクトリも渡したい。

そこで、小さな Node.js のスクリプトを間に挟む。コードではトランポリンと呼んでいる。

1. Native Host が渡したい環境変数・ログの場所・作業ディレクトリを JSON（spec ファイル）に書く
2. WMI かタスク スケジューラで、トランポリンを起動する。渡す引数は spec ファイルのパスだけ
3. トランポリンは spec を読み、`detached: true` で daemon を起動する。起動できたら spec を消す
4. Native Host は、spec が消えるのを最大 10 秒待つ。消えたら起動できたとみなす

spec を消すことを合図にしたのは、頼んだ先で daemon が本当に起動したかが、Native Host からは見えないから。トランポリンが daemon を起動できなかったときは spec を残すので、Native Host は時間切れで次の経路に進む。途中で止まって残った spec やトランポリンは、10 分より古ければ次の起動のときに消す。

トランポリン自身がもう Firefox のジョブの外にいるので、そこから普通に `spawn()` した daemon もジョブの外になる。結局、Node.js の `detached` がそのまま使えるのはここなんだよな。

## 4. 全部だめなら、警告付きでジョブの中で起動する

3 つとも失敗したら、従来どおり Node.js の `spawn()` で起動する。この daemon は Firefox を閉じると消える。

止めずに起動するのは、Firefox を開いている間はちゃんと使えるから。何も動かないよりはいい。その代わり、native-host.log に「Firefox を閉じると daemon と、それを使う Claude Code のセッションが止まる」と警告を書く。どの経路が何で失敗したかも 1 行にまとめて残す。README の既知の問題にも書き、診断のコマンドも PowerShell が使えないときは警告を出すようにしてある。

自宅の PC では、native-host.log に `started daemon outside the job object via powershell` と出ていて、1 段目の PowerShell で起動できている。ログが残っている 2026-11 の 2 回とも同じだった。

# もう 1 つの手当て：起動を待つ間も ping に答える

同じ日に、もう 1 つ直している。

拡張機能は Native Host に `ping` を送り、30 秒で答えが無ければ見切る。一方、Native Host は daemon が無ければ起動して、応答を待つ。この待ちは最大で約 35 秒ある。以前の Native Host は daemon の起動を待ち終わってから標準入力を読み始めていたので、起動が遅いと `ping` に答えられなかった。経路が増えると、待ちはさらに延びうる。

そこで、標準入力を読むループを起動待ちと並行して動かすようにした。`ping` にはすぐ答え、daemon とのつなぎ込みは起動が終わってから始める。

# まとめ

- Windows の Firefox は Native Host をジョブオブジェクトに入れ、ジョブごと終わらせる。Native Host が起動した子も、既定で同じジョブに入る
- ジョブごとの終了は強制終了なので、終了のログも残らない。「ログが無い」は外から殺された手がかりになる
- Node.js の `detached: true` ではジョブから抜けられない
- 抜ける方法は 2 つ。`CREATE_BREAKAWAY_FROM_JOB` を付けて起動するか、ジョブの外のプロセス（WMI、タスク スケジューラ）に起動を頼む
- ジョブの外に頼む経路では環境変数が渡らないので、spec ファイルとトランポリンで渡す
- 全部だめでも止めずに起動し、何が起きるかをログに書く

ブラウザ側からすると、自分が起動したものをジョブごと片付けるのは筋が通っている。困るのは、それがログにも何にも出ないこと。消えたことに気づく手がかりが「終了のログが無い」ことしか無い。

# 参考

- [MDN：Native messaging](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging)
- [Microsoft Learn：Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)
- [Microsoft Learn：Process Creation Flags](https://learn.microsoft.com/en-us/windows/win32/procthread/process-creation-flags)
- [Microsoft Learn：UpdateProcThreadAttribute function](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute)（`PROC_THREAD_ATTRIBUTE_HANDLE_LIST`）
- [Microsoft Learn：Create method of the Win32_Process class](https://learn.microsoft.com/en-us/windows/win32/cimwin32prov/create-method-in-class-win32-process)
- [Microsoft Learn：schtasks create](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/schtasks-create)
- [Node.js：Child process](https://nodejs.org/api/child_process.html)（`options.detached`）
