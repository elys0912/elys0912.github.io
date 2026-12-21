---
title: CDK で既存のホストゾーンを取り込み、CloudFront に独自ドメインを付ける
summary: コンソールで作った Route 53 のホストゾーンを cdk import で CDK の管理下に入れ、us-east-1 の ACM 証明書と CloudFront の代替ドメイン名を CDK で設定した。www と旧 URL（*.cloudfront.net）は CloudFront Function で apex へ 301 で転送する。
publishedAt: 2026-12-20T21:00:00+09:00
tags: [aws, portfolio]
---

この記事は 2026-10-12 から 2026-10-13 にかけての作業を当時の記録から書き起こしたもの。

[前の記事](/posts/xserver-domain-route53/)で、XServer ドメインで取った `elysdev.net` の DNS を Route 53 に向けた。この記事では、そのドメインをポートフォリオサイトの CloudFront に付ける。

サイトのインフラは AWS CDK（TypeScript）で管理している。今回も手作業ではなく CDK で書き、コンソールで作ったホストゾーンも CDK の管理下に取り込んだ。

やったことは次の 4 つ。

- 既存のホストゾーンを `cdk import` で取り込む
- us-east-1 に ACM の証明書を作る
- CloudFront に代替ドメイン名と証明書を付け、A / AAAA のエイリアスレコードを作る
- www と、独自ドメインを付ける前の URL（`*.cloudfront.net`）を apex へ 301 で転送する

# 構成

アプリ本体は東京リージョン（ap-northeast-1）に置いている。なるべく東京にそろえたかったが、CloudFront に付ける証明書は us-east-1 の ACM にしか置けない。そこで、証明書だけを us-east-1 のスタックに分けた。

| スタック | リージョン | 中身 |
|---|---|---|
| `PortfolioDns`（新規） | ap-northeast-1 | ホストゾーン。既存のものを取り込んだ |
| `PortfolioCertificate`（新規） | us-east-1 | ACM の証明書（apex と www） |
| `PortfolioStaticSite`（既存） | ap-northeast-1 | CloudFront、S3、エイリアスレコード |

参照の向きは `PortfolioDns → PortfolioCertificate → PortfolioStaticSite` の一方向にした。ゾーンを `PortfolioStaticSite` に入れると、証明書のスタックがゾーンを参照し、`PortfolioStaticSite` が証明書を参照するので、循環してしまう。DNS を独立したスタックにしたのはそのためだ。

# 1. 既存のホストゾーンを cdk import で取り込む

ホストゾーンは前の記事でコンソールから作り、XServer 側のネームサーバーもその NS に向けてある。CDK で新しく作り直すと NS の 4 つが変わり、XServer の設定をやり直すことになる。そこで、作り直さずに既存のゾーンを取り込む。

まず、ゾーンだけを持つスタックを書く。

```ts
export class DnsStack extends cdk.Stack {
  readonly hostedZone: route53.PublicHostedZone;

  constructor(scope: Construct, id: string, props: DnsStackProps) {
    super(scope, id, props);

    this.hostedZone = new route53.PublicHostedZone(this, 'HostedZone', {
      zoneName: props.domainName,
      // コンソールで作ったときの説明と同じにする
      comment: 'ポートフォリオサイト（XServer で取得したドメインの DNS）',
    });
    // スタックを消してもゾーンは残す
    this.hostedZone.applyRemovalPolicy(cdk.RemovalPolicy.RETAIN);
  }
}
```

`cdk import` は、テンプレートの論理 ID と、実在するリソースの ID を対応づけて取り込む。対話で聞かれるのを避けるため、対応表を JSON で渡した。論理 ID は `cdk synth` で出したテンプレートで確かめる。

```json
{"HostedZoneDB99F866":{"Id":"<ホストゾーン ID>"}}
```

```sh
npx cdk import PortfolioDns --resource-mapping dns-import.json
```

```text
PortfolioDns/HostedZone/Resource: importing using Id=Z***
PortfolioDns: importing resources into stack...
PortfolioDns: creating CloudFormation changeset...

✅  PortfolioDns
Import operation complete. We recommend you run a drift detection operation to confirm your CDK app resource definitions are up-to-date.
```

メッセージにあるとおり、ドリフト検出で、テンプレートと実物が一致しているかを確かめた。結果は `IN_SYNC` だった。

```sh
aws cloudformation detect-stack-drift --stack-name PortfolioDns
aws cloudformation describe-stack-drift-detection-status --stack-drift-detection-id <ID>
# DetectionStatus: DETECTION_COMPLETE / StackDriftStatus: IN_SYNC
```

スタックのイベントには `IMPORT_IN_PROGRESS` と `IMPORT_COMPLETE` が残る。

```text
PortfolioDns        IMPORT_IN_PROGRESS
HostedZoneDB99F866  IMPORT_IN_PROGRESS
HostedZoneDB99F866  IMPORT_COMPLETE
PortfolioDns        IMPORT_COMPLETE
```

注意点が 1 つある。取り込みは CI でデプロイする前に、手元で済ませておく。取り込む前にこのスタックを CI がデプロイすると、同じ名前のゾーンがもう 1 つ作られてしまう。NS の違うゾーンが 2 つ並ぶと、どちらが効いているのか分かりにくくなる。

# 2. us-east-1 に証明書だけを置く

証明書のスタックは ACM の証明書を 1 つ持つだけだ。apex と www の 2 つの名前を入れ、DNS で検証する。

```ts
export class CertificateStack extends cdk.Stack {
  readonly certificate: acm.Certificate;

  constructor(scope: Construct, id: string, props: CertificateStackProps) {
    super(scope, id, props);

    this.certificate = new acm.Certificate(this, 'Certificate', {
      domainName: props.domainName,                           // elysdev.net
      subjectAlternativeNames: props.subjectAlternativeNames, // www.elysdev.net
      validation: acm.CertificateValidation.fromDns(props.hostedZone),
    });
  }
}
```

アプリの定義ではこのスタックにだけ `region: 'us-east-1'` を渡す。

```ts
const dns = new DnsStack(app, 'PortfolioDns', { env, domainName });

const certificate = new CertificateStack(app, 'PortfolioCertificate', {
  env: { account: env.account, region: 'us-east-1' },
  domainName,
  subjectAlternativeNames: [`www.${domainName}`],
  hostedZone: dns.hostedZone,
});
```

## リージョンをまたぐ参照

ゾーン（東京）を証明書（us-east-1）が参照し、証明書を CloudFront（東京）が参照する。どちらもリージョンをまたぐ参照になる。

調べると `crossRegionReferences: true` を付ける方法が多く出てくる。CDK が SSM パラメータとカスタムリソースを使って、リージョンをまたいで値を受け渡すやり方だ。最初はこれで書いた。

ところが合成したテンプレートを見ると、参照はカスタムリソースではなく `Fn::GetStackOutput` になっていた。

```json
"AcmCertificateArn": {
  "Fn::GetStackOutput": {
    "StackName": "PortfolioCertificate",
    "Region": "us-east-1",
    "OutputName": "PublishOutputRefCertificate4E7ABB08FF286F7F"
  }
}
```

このプロジェクトの `cdk.json` では、スタック間の参照の強さ（`@aws-cdk/core:defaultCrossStackReferences`）を `weak` にしている。weak の参照は、リージョンが違っても CloudFormation の `Fn::GetStackOutput` で直接ほかのスタックの出力を読む。そのため `crossRegionReferences` もカスタムリソースも要らず、外しても同じテンプレートになった。

# 3. CloudFront に独自ドメインを付ける

`StaticSiteStack` には独自ドメインの設定を省略できる props として足した。付けるときは、ディストリビューションに代替ドメイン名と証明書を渡す。

```ts
this.distribution = new cloudfront.Distribution(this, 'Distribution', {
  // （ビヘイビアなどの既存の設定は省略）
  domainNames: ['elysdev.net', 'www.elysdev.net'],
  certificate: props.customDomain.certificate,
});
```

DNS には apex と www の両方に A と AAAA のエイリアスレコードを作る。CloudFront の IPv6 は既定で有効なので、AAAA も必要。

```ts
const target = route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(this.distribution));
for (const name of ['elysdev.net', 'www.elysdev.net']) {
  new route53.ARecord(this, ..., { zone: hostedZone, recordName: name, target });
  new route53.AaaaRecord(this, ..., { zone: hostedZone, recordName: name, target });
}
```

既存のディストリビューションに代替ドメイン名を足すだけなので、作り直しにはならない。本番との `cdk diff` でも、そう出た。

```text
[~] AWS::CloudFront::Distribution Distribution Distribution830FAC52
 └─ [~] DistributionConfig
     ├─ [+] Added: .Aliases
     └─ [+] Added: .ViewerCertificate
```

# 4. www と旧 URL を apex へ転送する

サイトの URL は `https://elysdev.net` の 1 つにそろえたい。www で来たリクエストと、独自ドメインを付ける前の URL（`*.cloudfront.net`）で来たリクエストは、apex へ 301 で転送する。

もともと viewer-request の CloudFront Function で、`/works/` を `/works/index.html` に書き換えていた。そこに Host を見て転送する処理を足した。正規のドメイン以外の Host は、どれも apex へ送る。パスとクエリ文字列はそのまま引き継ぐ。

```js
var CANONICAL_HOST = "elysdev.net";

function handler(event) {
  var request = event.request;
  var uri = request.uri;
  var host = request.headers && request.headers.host ? request.headers.host.value.toLowerCase() : '';
  if (CANONICAL_HOST !== '' && host !== CANONICAL_HOST) {
    return {
      statusCode: 301,
      statusDescription: 'Moved Permanently',
      headers: { location: { value: 'https://' + CANONICAL_HOST + uri + queryString(request.querystring) } },
    };
  }
  // ここから下は、もともとの index.html への書き換え
}
```

`queryString` は、CloudFront Function のイベントの `querystring`（キーごとのオブジェクト）を、`?a=1&a=2` の形の文字列に戻す小さな関数だ。同じキーに値が複数あるときは `multiValue` に入っているので、それも並べる。

`/api/*` のビヘイビアにはこの Function を付けていない。API は転送しないので、CloudFront のドメインのままでも動く。

# 5. デプロイと証明書の発行

コードを main にマージすると、GitHub Actions が `cdk deploy` を実行する。`PortfolioStaticSite` が依存しているので、`PortfolioDns` と `PortfolioCertificate` も順にデプロイされる。

デプロイ前の ACM（us-east-1）には、証明書がない。

![デプロイ前の ACM の証明書一覧。まだ何もない](/images/cloudfront-custom-domain-cdk/01.png)

`PortfolioCertificate` のデプロイが始まると、証明書が「保留中の検証」で現れる。

![証明書の一覧。elysdev.net が保留中の検証になっている](/images/cloudfront-custom-domain-cdk/02.png)

詳細を開くと、ドメインごとの検証の状態と、検証用の CNAME レコードが並んでいる。この CNAME は CloudFormation がホストゾーンに自動で入れる。下の画面では、ドメインごとの検証はもう「成功」なのに、証明書全体はまだ「保留中の検証」のままだ。

![証明書の詳細。2 つのドメインの検証は成功、証明書は保留中の検証](/images/cloudfront-custom-domain-cdk/03.png)

少し待つと「発行済み」になる。今回はリクエストから発行まで約 1 分だった。

![証明書の詳細。ステータスが発行済みになった](/images/cloudfront-custom-domain-cdk/04.png)

証明書の有効期間は約 200 日（2026-10-12 から 2027-04-27 まで）だった。業界のルール（CA/Browser Forum）の変更で、公開証明書の有効期間が短くなっているためだ。ACM の証明書は自動で更新されるので、DNS 検証の CNAME を消さずに残しておけば、手作業は要らない。

# 6. 反映を確かめる

CloudFront の「一般」タブで、代替ドメイン名とカスタム SSL 証明書が付いたことを確かめる。

![CloudFront の設定。代替ドメイン名に elysdev.net と www.elysdev.net、カスタム SSL 証明書に elysdev.net](/images/cloudfront-custom-domain-cdk/05.png)

ホストゾーンには NS と SOA に加えて、apex と www の A / AAAA、検証用の CNAME 2 つが入っている。

![ホストゾーンのレコード。A と AAAA が 2 組、CNAME が 2 つ、NS と SOA](/images/cloudfront-custom-domain-cdk/06.png)

CloudFormation のスタックは、東京に `PortfolioDns` が、us-east-1 に `PortfolioCertificate` が増えた。

![東京リージョンのスタック一覧。PortfolioDns が増えた](/images/cloudfront-custom-domain-cdk/07.png)

![us-east-1 のスタック一覧。PortfolioCertificate だけがある](/images/cloudfront-custom-domain-cdk/08.png)

最後に、外から curl で確かめた。

```sh
curl -sS -o /dev/null -w "%{http_code} %{redirect_url}\n" https://elysdev.net/
# 200

curl -sS -o /dev/null -w "%{http_code} %{redirect_url}\n" "https://www.elysdev.net/works/?a=1"
# 301 https://elysdev.net/works/?a=1

curl -sS -o /dev/null -w "%{http_code} %{redirect_url}\n" https://<旧 URL>.cloudfront.net/
# 301 https://elysdev.net/

curl -sS -o /dev/null -w "%{http_code} %{redirect_url}\n" http://elysdev.net/
# 301 https://elysdev.net/
```

証明書に入っている名前も確かめておく。

```sh
echo | openssl s_client -connect elysdev.net:443 -servername www.elysdev.net 2>/dev/null \
  | openssl x509 -noout -subject -ext subjectAltName
```

```text
subject=CN=elysdev.net
X509v3 Subject Alternative Name:
    DNS:elysdev.net, DNS:www.elysdev.net
```

サイトのビルドに渡す URL（canonical や OGP に使う）も、`StaticSiteStack` の出力 `SiteUrl` から読むように変えた。ページの `<link rel="canonical">` と `og:url` も `https://elysdev.net/` になった。
