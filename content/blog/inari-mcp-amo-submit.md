---
title: Firefox 拡張を AMO の API で提出したら、3000 文字の上限と 429 で 2 回止まった
summary: 自作の Firefox 拡張 Inari MCP for Firefox 0.1.0 を、web-ext sign と AMO API v5 で addons.mozilla.org に提出した。Notes for Reviewers の 3000 文字の上限と、API の書き込みの回数制限（429）で 2 回止まったので、その原因と直し方を画面つきでまとめた。
publishedAt: 2026-12-21T09:00:00+09:00
tags: [firefox]
---

この記事は 2026-10-14 の作業を当時の記録から書き起こしたもの。審査の規約や 0.2.0 の話は[自作の拡張をどこから配るか](/posts/addon-distribution-amo-and-releases/)に書いた。こちらは提出の手順の細部をまとめる。

Claude Code などの MCP クライアントから Firefox のタブを読んだり操作したりする拡張機能、[Inari MCP for Firefox](https://github.com/elys0912/InariMCP) を作っている。その 0.1.0 を addons.mozilla.org（AMO）に提出した。

提出は Developer Hub の画面ではなく、スクリプトから API で行った。説明文やスクリーンショットの登録まで含めて、同じ手順で何度でもやり直せるようにしたかったからだ。結果として 2 回止まったが、その分わかったことも多かった。

この記事で扱うのは次の 3 つ。

- 提出に使った道具と流れ
- 1 回目：Notes for Reviewers の 3000 文字の上限で弾かれた
- 2 回目：スクリーンショットの登録中に 429（回数制限）に当たった

# 提出の流れ

使ったのは次の 2 つ。

- `web-ext sign --channel listed`：拡張機能の zip のアップロード、ストアのページの作成（名前・概要・説明・カテゴリ・ライセンス・Notes for Reviewers）、ソースコードの zip の添付までを 1 回でやる。説明文などは `--amo-metadata` に渡す JSON で指定する
- AMO API v5 を直接呼ぶスクリプト（`post-submit.mjs`）：`web-ext sign` では設定できない、アイコン・スクリーンショットとキャプション・プライバシーポリシーを登録する

この 2 つを PowerShell のスクリプト `run.ps1` から順に呼ぶ。API キーと secret は実行のたびに入力させ、環境変数に置くのはそのプロセスの中だけにした。終わったら消す。

API キーは Developer Hub の「API キーを管理」で発行する。初回は Distribution Agreement への同意を求められる。

# 1 回目：Notes for Reviewers が長すぎた

最初の実行はアップロードと検証までは通った。そのあと、ストアのページを作る段階で止まった。

```text
Waiting for validation...

WebExtError: Submission failed (2): Bad Request
{
  "version": {
    "approval_notes": [
      "Ensure this field has no more than 3000 characters."
    ]
  }
}
```

`approval_notes` は、審査する人に向けたメモ（Notes for Reviewers）だ。リポジトリには審査向けの説明を `docs/amo/reviewer-notes.md` として書いてあり、それをそのまま入れていた。数えると 8306 文字あった。上限は 3000 文字だ。

権限ごとの理由、送るデータと伏せるデータ、リモートのコードを実行しないこと、テストとビルドの手順まで書いてあったので、長くなっていた。

直すために、審査で聞かれそうな要点だけを残した短い版（2362 文字）を別に作り、その冒頭に全文へのリンクを置いた。

```text
Inari MCP for Firefox 0.1.0: notes for reviewers
Full notes (permissions, data, testing): https://github.com/elys0912/InariMCP/blob/v0.1.0/docs/amo/reviewer-notes.md (also docs/amo/reviewer-notes.md in the source package)
```

リンク先はタグ `v0.1.0` の時点のファイルにした。あとで main を書き換えても、審査する人が見る内容は変わらない。

短い版に残したのは、次のような審査で気にされやすい点だ。

- `cookies` 権限が必要な理由。Cookie は読まないが、コンテナの機能に必要
- パスワードなどの欄の値を伏せること
- ページでの操作はすべて、1 回ごとにユーザーの承認を待つこと
- `eval` などを使わず、受け取ったものをコードとして実行しないこと
- テストとビルドの手順

メタデータの JSON を作るスクリプトには、3000 文字を超えたら止まるチェックも足した。

ここで 1 つ気になったのは、アップロードが済んだあとに止まったので、中途半端に何か作られていないかだった。AMO はアドオンを作る前にこのエラーを返していた。`web-ext` がアップロードの ID を残すファイル（`.amo-upload-uuid`）もできていなかった。そのまま出し直して問題なかった。

# 2 回目：スクリーンショットの登録で 429

短い版に替えて出し直すと、今度は提出が通った。

```text
Submitting source to version
Waiting for approval and download of signed XPI skipped.
add-on: inari-mcp-for-firefox
done: icon (128x128 PNG)
```

ところが、続くスクリーンショットの登録で止まった。

```text
Error: POST https://addons.mozilla.org/api/v5/addons/addon/inari-mcp-for-firefox/previews/ -> 429: {"detail":"Request was throttled. Expected available in 55 seconds."}
```

429 は短い時間にリクエストを送りすぎたときの応答だ。提出の直後で、`web-ext sign` が送ったリクエストと合わせて上限に達していたらしい。

ここで `run.ps1` を実行し直すのはまずい。最初の `web-ext sign` から始まるので、同じ版をもう一度提出することになる。そこで、続きの `post-submit.mjs` だけを動かす `resume.ps1` を作った。あわせて、429 が返ったら AMO が言う秒数だけ待ち、3 回までやり直すようにした。

```js
if (res.status === 429 && attempt < 3) {
  const s = Number(res.headers.get("retry-after")) || Number(text.match(/available in (\d+) seconds/)?.[1]) || 60;
  console.log(`throttled: waiting ${s + 2} s (${method} ${url})`);
  await new Promise((r) => setTimeout(r, (s + 2) * 1000));
  continue;
}
```

これで 1 回目の待ち（59 秒）は越えられた。ところが、2 枚目のスクリーンショットにキャプションを付ける段階で、次の待ちは 3116 秒（約 52 分）になった。

```text
done: screenshot 1: consent-en.png
throttled: waiting 59 s (POST .../previews/)
throttled: waiting 3116 s (PATCH .../previews/425912/)
```

短い間隔の制限とは別に、1 時間あたりの書き込みの回数にも上限があるようだ。

このスクリプトは途中から再開できない。止めてから実行し直すと、アイコンからやり直すので、スクリーンショットが二重に登録されてしまう。そこで、ここでスクリプトは止め、残りの 2 つは Developer Hub の画面で手で入れた。

- 2 枚目のスクリーンショットのキャプション（英語と日本語）
- プライバシーポリシー

# 手で入れたところ

スクリーンショットは「製品ページを編集」の「画像」で編集できる。API で上げた 2 枚が重複せずに並んでいる。

![製品ページを編集の「画像」。アイコンと、API で登録した 2 枚のスクリーンショットが並んでいる](/images/inari-mcp-amo-submit/02.png)

プライバシーポリシーの欄は「製品ページを編集」にはない。左のメニューの「作者とライセンスを管理」にある。「このアドオンにはプライバシーポリシーがあります」にチェックを入れると、入力欄が出てくる。

![作者とライセンスを管理の、プライバシーポリシーの欄。リポジトリの docs/PRIVACY.md へのリンクを入れた](/images/inari-mcp-amo-submit/03.png)

ここには、リポジトリのタグ `v0.1.0` の `docs/PRIVACY.md` へのリンクを入れた。日本語の欄には `docs/PRIVACY.ja.md` を入れる。入力欄の上の「翻訳言語」を切り替えると、言語ごとの欄に替わる。

サポートサイト（Issues の URL）は、API で設定する項目が見当たらなかったので、はじめから手で入れる予定だった。

最後に、「ステータスとバージョンを管理」で状態が「審査待ち」になっているのを確かめた。

![ステータスとバージョンを管理。バージョン 0.1.0 が審査待ちになっている](/images/inari-mcp-amo-submit/01.png)

提出が終わったら、使った API キーは同じ「API キーを管理」の画面で無効にしておく。

# 次の版で気をつけること

- Notes for Reviewers（`approval_notes`）は 3000 文字まで。長い説明はリポジトリに置き、タグの時点のファイルへリンクする
- AMO API には、短い間隔の制限のほかに 1 時間あたりの書き込みの上限がある。提出の直後にアイコンやスクリーンショットを続けて登録すると当たりやすい
- 登録のスクリプトはすでに済んだ手順を飛ばして再開できるように作っておく。とくにスクリーンショットの追加（POST）は、やり直すと二重になる
- プライバシーポリシーの欄は「作者とライセンスを管理」にある

0.1.0 は 2026-10-19 に審査を通り、公開された。
