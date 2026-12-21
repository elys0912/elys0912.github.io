---
title: XServer ドメインで取ったドメインの DNS を Route 53 に任せる
summary: XServer ドメインで取得した elysdev.net を、Route 53 のパブリックホストゾーンで管理するまでの手順。ホストゾーンの作成、XServer 側のネームサーバーの書き換え、反映の確認を画面つきでまとめた。
publishedAt: 2026-12-19T21:00:00+09:00
tags: [aws, portfolio]
---

この記事は 2026-10-12 の作業を当時の記録から書き起こしたもの。

ポートフォリオサイトに独自ドメインを付けるため、`elysdev.net` を XServer ドメインで取得した。サイトは AWS（S3 と CloudFront）に置いているので、DNS は Route 53 で管理する。ドメインの登録は XServer、DNS は Route 53 という分担になる。

この記事では、Route 53 にホストゾーンを作り、XServer 側のネームサーバーを Route 53 に向けるところまでを書く。CloudFront に独自ドメインを付ける手順は別の記事にする。

# なぜ登録と DNS を分けるのか

取得した 2026-10 の時点では、Route 53 でもドメインは取れるが、.net は年 $17 かかった。XServer ドメインは初回の取得が安く、更新も年 1,992 円だった。登録はどこでしても DNS の動きは変わらないので、安いほうで取って DNS だけ Route 53 に置くことにした。

DNS を Route 53 に置くと、ACM の証明書の DNS 検証や CloudFront へのエイリアスレコードを、AWS の中だけで設定できる。CDK からも扱える。

費用はホストゾーン 1 つで月 $0.50 と、問い合わせの件数に応じた料金がかかる。

# 1. Route 53 でホストゾーンを作る

AWS マネジメントコンソールで Route 53 を開き、左のメニューの「ホストゾーン」を選ぶ。最初は何もないので、「ホストゾーンの作成」を押す。

![Route 53 のホストゾーンの一覧。まだ何もない](/images/xserver-domain-route53/01.png)

入力するのは次の 3 つ。

- ドメイン名：取得したドメイン（ここでは `elysdev.net`）
- 説明：任意。あとで見分けがつくように用途を書いておいた
- タイプ：パブリックホストゾーン。インターネットから名前を引けるようにするため

![ホストゾーンの作成画面。ドメイン名と説明を入れ、パブリックホストゾーンを選んだ](/images/xserver-domain-route53/02.png)

タグは付けなくてよい。いちばん下の「ホストゾーンの作成」を押すと、すぐにできあがる。

![作成直後のホストゾーン。NS と SOA の 2 つのレコードができている](/images/xserver-domain-route53/03.png)

作成直後のホストゾーンには NS レコードと SOA レコードが自動で入っている。NS レコードの値が、このホストゾーンを受け持つ 4 つのネームサーバーだ。

```text
ns-72.awsdns-09.com
ns-602.awsdns-11.net
ns-1485.awsdns-57.org
ns-1604.awsdns-08.co.uk
```

この 4 つはホストゾーンごとに割り当てられる。自分の画面に出ている値を使うこと。次の手順で XServer 側に入れる。

# 2. XServer ドメインでネームサーバーを書き換える

XServer アカウントにログインし、XServer ドメインの管理画面を開く。ドメインの一覧に、取得したドメインが出ている。

![XServer ドメインのトップページ。取得した elysdev.net が並んでいる](/images/xserver-domain-route53/04.png)

左のメニューの「ネームサーバー設定」を開く（ドメインの行の右端のメニューからも行ける）。「ドメイン適用先サービス」は、最初は XServer のネームサーバーを使う設定になっている。

![ネームサーバー設定の入力画面。適用先サービスを選ぶ](/images/xserver-domain-route53/05.png)

「その他のサービスで利用する」を選ぶと、ネームサーバーの入力欄が 5 つ出る。1〜4 に、Route 53 の NS レコードの値を入れる。5 は空のままでよい。値の末尾のドット（`.`）は付けなくてよい。

![ネームサーバー 1〜4 に Route 53 の 4 つの値を入れた](/images/xserver-domain-route53/06.png)

「確認画面へ進む」を押し、内容を確かめてから「設定を変更する」を押す。

![確認画面。入れた 4 つのネームサーバーが並んでいる](/images/xserver-domain-route53/07.png)

「ネームサーバー設定が完了しました。」と出れば終わり。

![ネームサーバー設定の完了画面](/images/xserver-domain-route53/08.png)

元に戻したいときは、同じ画面で「XServer Domain」を選び直せばよい。

# 3. 反映を確かめる

ネームサーバーの変更は、.net のレジストリに届いてから世界中のリゾルバーに広がる。数時間かかることもあると言われるが、今回は数分で反映された。

レジストリに登録されたネームサーバーは、RDAP で確かめられる。

```sh
curl -s https://rdap.verisign.com/net/v1/domain/elysdev.net | grep -o '"ldhName":"[^"]*AWSDNS[^"]*"'
```

```text
"ldhName":"NS-1485.AWSDNS-57.ORG"
"ldhName":"NS-1604.AWSDNS-08.CO.UK"
"ldhName":"NS-602.AWSDNS-11.NET"
"ldhName":"NS-72.AWSDNS-09.COM"
```

リゾルバーから見えているかは、`dig` か `nslookup` で確かめる。

```sh
dig NS elysdev.net +short
```

```text
ns-72.awsdns-09.com.
ns-602.awsdns-11.net.
ns-1604.awsdns-08.co.uk.
ns-1485.awsdns-57.org.
```

Route 53 の 4 つが返ってくれば、このドメインの DNS は Route 53 が受け持っている。以後のレコードの追加は Route 53 のホストゾーンで行う。

# 次にやること

DNS の準備ができたので、次は CloudFront に独自ドメインを付ける。us-east-1 の ACM で証明書を取り、DNS 検証のレコードと CloudFront へのエイリアスレコードを、このホストゾーンに入れる。

コンソールで作ったこのホストゾーンは、そのあとで `cdk import` を使って CDK の管理下に取り込んだ。手順は[次の記事](/posts/cloudfront-custom-domain-cdk/)に書いた。
