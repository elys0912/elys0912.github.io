---
title: "CDK で書いたスタックを、コンソールから作る：ジェフ千葉の記録帳サイト"
summary: ジェフユナイテッド市原・千葉の非公式の記録帳サイトを、Astro と S3・CloudFront で作った。スタックは CDK で書いたが、初回は cdk deploy を使わず、cdk synth のテンプレートを CloudFormation のコンソールから作った。画面の手順と、最初のデプロイが手元では通る理由で落ちた話を書く。
publishedAt: 2026-12-08T21:00:00+09:00
tags: [aws, ci-cd, portfolio]
---

# はじめに

2026-12-02 に、ジェフユナイテッド市原・千葉のトップチームの記録を並べるサイトを作り始めた。年度ごとの成績、選手、背番号の移り変わりを、公開の情報から行に起こして出典を付ける。サポーターが個人で作っている非公式の記録帳で、クラブや J リーグとは関係が無い。

![記録帳のトップページ。最新シーズンの成績と、年度別記録・選手一覧・背番号変遷への入口が並ぶ](/images/jef-united-chronicle-build/11-site-top.png)

インフラは AWS CDK（TypeScript）で書いた。ふだんなら手元から `cdk deploy` で済ませるところを、初回だけは `cdk synth` で出したテンプレートを CloudFormation のコンソールから作った。CDK が最後に何を AWS に渡しているのかを、画面で 1 段ずつ追える形で残したかったからだ。

設計の判断は Claude Code と壁打ちしながら決め、決めたことは ADR に残している。

# 構成

決めたことは次のとおり。

- ページはビルドの時点で全部作る。DB は持たない。閲覧者が書き込むものが無く、DB の月額を払う理由が無い
- ページを作る道具は Astro。データは repo の CSV に置き、ビルドで読んで HTML にする。出すページに JavaScript を含めないのが既定なので、表を並べるだけのページが軽く済む
- 配信は S3（非公開）と CloudFront。証明書は ACM でこのサイトの名前の 1 枚を新しく作り、ポートフォリオの証明書には触れない
- スタックはポートフォリオと同じ AWS アカウントに、別のスタックとして置く。消すときにポートフォリオを巻き込まない
- アクセスの数は CloudFront の標準ログで見る。ページにスクリプトも cookie も足さない。ログには IP アドレスが残るので、S3 のライフサイクルで 90 日たったら消す

Next.js の静的書き出しも候補だった。ポートフォリオで慣れているが、React の実行環境を前提にしていて、表を並べるだけのサイトには重い。

repo は public にした。public なので、ドメインやホストゾーンの ID、OIDC のプロバイダの ARN は repo に書かず、デプロイする人が環境変数で渡す形にしてある。

```ts
// ドメインやアカウントの値は repo に書かない（public の repo のため）。デプロイする人が環境変数で渡す
function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`環境変数 ${name} が無い`);
  return value;
}
```

![GitHub の repo の画面。最初の 4 コミットが入った状態](/images/jef-united-chronicle-build/01-github-repo.png)

# スタックの中身

スタックに入れたのは次のもの。

| 論理 ID | 中身 |
|---|---|
| Certificate | ACM の証明書（us-east-1） |
| SiteBucket | ページを置く S3。公開しない |
| LogBucket | CloudFront の標準ログを置く S3 |
| IndexRewrite | `/seasons/` のような URL を `/seasons/index.html` に読み替える CloudFront Function |
| Distribution | CloudFront |
| AliasA / AliasAAAA | Route 53 のエイリアスレコード |
| PublishRole | GitHub Actions が OIDC で引き受ける、公開用のロール |

IndexRewrite は小さな関数で、CloudFront の手前で URL を書き換える。S3 を非公開にして CloudFront から読ませると、ディレクトリの URL に `index.html` を補ってくれないので、その穴埋めになる。

```js
function handler(event) {
  var request = event.request;
  if (request.uri.endsWith('/')) {
    request.uri += 'index.html';
  } else if (!request.uri.split('/').pop().includes('.')) {
    request.uri += '/index.html';
  }
  return request;
}
```

CloudFront Function はテンプレートの中にコードがそのまま入る。Lambda のように別のファイルを S3 に上げる必要が無いので、`cdk synth` が出す `JefChronicleSite.template.json` 1 つをコンソールに渡せば足りる。今回コンソールから作れたのは、この点が大きい。Lambda を含むスタックだと、アセットを先に S3 に上げる手間が要る。

# コンソールから作る

`cdk synth` で `cdk.out/JefChronicleSite.template.json` を出し、CloudFormation のコンソールで「スタックの作成」を開く。リージョンは us-east-1 にした。CloudFront に付ける ACM の証明書は us-east-1 に置く決まりがあり、スタックごとそこに置いたほうが簡単だからだ。

「既存のテンプレートを選択」と「テンプレートファイルのアップロード」を選ぶ。

![スタックの作成の 1 画面目。テンプレートの準備とテンプレートソースを選ぶ](/images/jef-united-chronicle-build/03-cfn-create.png)

ファイルを選ぶと、コンソールがテンプレートを S3 に置き、その URL が下に出る。置き場所のバケットはコンソールが自動で作る。

![テンプレートのファイルを選んだ後。S3 の URL のバケット名は伏せた](/images/jef-united-chronicle-build/05-cfn-template-selected-masked.png)

ブラウザの操作は Claude Code に任せていたが、この「ファイルの選択」だけはこっちで押した。コンソールの CSP で、ページの中でスクリプトを動かしてファイルを入れる手が使えなかった。合成のクリックでもファイルの選択の画面は開かなかった。

2 画面目ではスタックの名前を入れる。`JefChronicleSite` にした。CDK のコードの中の名前と同じにしておけば、2 回目からは手元の `cdk deploy` で同じスタックを更新できる。

パラメータの欄には `BootstrapVersion` が 1 つ出る。自分では書いていないもので、CDK が足す。そのリージョンが `cdk bootstrap` 済みかを、SSM のパラメータで確かめるためのものだ。値は既定のまま進めた。

![スタックの詳細を指定する画面。スタック名と、CDK が足した BootstrapVersion のパラメータ](/images/jef-united-chronicle-build/06-cfn-stack-name.png)

3 画面目の最後に、IAM のリソースを作ることへの承認が要る。PublishRole があるからだ。`cdk deploy` なら確認のプロンプトで聞かれるところで、コンソールではチェックボックスになる。

![スタックオプションの設定の最後。IAM のリソースを作ることを承認するチェック](/images/jef-united-chronicle-build/07-cfn-iam-ack.png)

確認の画面で中身を見直して、作成を押す。

![確認して作成の画面。テンプレートの URL のバケット名は伏せた](/images/jef-united-chronicle-build/08-cfn-review-masked.png)

作成は 2026-12-03 の 0:18 に始まった。

![作成を始めた直後のイベント。CREATE_IN_PROGRESS](/images/jef-united-chronicle-build/09-cfn-in-progress.png)

しばらく待つと、全部 CREATE_COMPLETE になった。証明書は DNS で検証する設定にしてあり、検証のレコードは CloudFormation が同じホストゾーンに書く。手で何かを足す必要は無かった。

![リソースのタブ。CDKMetadata を含め、全部 CREATE_COMPLETE](/images/jef-united-chronicle-build/10-cfn-resources.png)

コンソールから作ってみると、`cdk deploy` が裏でやっていることがだいたい見える。テンプレートを S3 に置き、パラメータを埋め、IAM の承認を取り、イベントを待つ。CDK はこれを 1 コマンドにまとめているだけで、出来上がるものは同じだ。

# 最初のデプロイが落ちていた

スタックを作る前に、雛形のコードは main に push してあった。ページの公開は GitHub Actions に任せていて、main への push で Deploy のワークフローが走る。その最初の 1 回が build のジョブで落ちていた。

![Deploy の最初の実行。build が 17 秒で失敗し、publish は動いていない](/images/jef-united-chronicle-build/02-deploy-failed.png)

原因は型の検査だった。build は `astro check` を流す。ルートの `tsconfig.json` は `**/*` を含んでいて、`astro check` が `infra/` の CDK のコードまで読んでいた。CI ではルートの `npm ci` しか流さないので、`infra/` が使う `aws-cdk-lib` が見つからない。手元では `infra/node_modules` があるので通っていた。

直したのは 1 行で、ルートの検査の対象から `infra` を外した。

```diff
 {
   "extends": "astro/tsconfigs/strict",
   "include": [".astro/types.d.ts", "**/*"],
-  "exclude": ["dist"]
+  "exclude": ["dist", "infra"]
 }
```

`infra/` の型の検査は、CI の別のジョブ（`infra/` の中で `npm run check`）が受け持っているので、外しても検査の穴にはならない。

![直しの PR。何を変えたか、なぜ、どう確かめたかを書いた](/images/jef-united-chronicle-build/04-pr-fix-tsconfig.png)

手元で通って CI で落ちるのは、手元にだけあるものに頼っているときが多い。今回は `node_modules` の置き場所だった。

この PR をスタックができた後にマージしたので、2 回目の Deploy はページの公開まで通った。

![2 回目の Deploy。52 秒で成功し、dist の成果物が残っている](/images/jef-united-chronicle-build/12-deploy-success.png)

# デプロイのワークフロー

Deploy のワークフローは build と publish の 2 つのジョブに分けた。

- build：`npm ci` と `npm run build` を流し、`dist` を成果物として残す。AWS の資格情報は持たない
- publish：`dist` を受け取り、OIDC で PublishRole を引き受けて、S3 に同期して CloudFront のキャッシュを消す

依存のパッケージのスクリプトを、AWS の資格情報の下で動かさないための分け方で、ポートフォリオで先にやった形をそのまま写した（[npm ci を AWS の資格情報の下で動かしていた](/posts/oidc-build-job-without-credentials/)）。

publish は GitHub の environment（production）に紐づけ、デプロイできるブランチを main に限った。PublishRole の信頼ポリシーも、その environment から来たトークンだけを受け付ける。トークンの `sub` の形式は repo を作った後に `gh api` で確かめてから CDK に渡した。

スタックそのものはワークフローからは変えない。S3 と CloudFront の中身を入れ替えるだけで、スタックの変更は手元から `cdk deploy` する。12-04 に 404 のページを足したときは、実際に手元の `cdk deploy` で反映した。コンソールから作ったスタックでも、名前さえそろえておけば CDK の管理に戻せる。

# おわりに

雛形の公開は 12-03 の 0:25 で、このときのデータはまだ最新の 2 シーズンだけだった。そこから 12-07 までに、成績は 1993 年まで、選手と背番号は 2002 年まで、試合は 1993 年までさかのぼった。データを起こすときの出典の選び方や、年ごとに違うデータサイトの癖は、別の記事にまとめたい。
