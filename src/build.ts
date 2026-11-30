// サイトのビルド（npm run build → node src/build.ts）。content/ を読み、out/ に静的なファイルをすべて書き出す。
// out/ は毎回消してから作る。GitHub Pages は out/ をそのまま配信する。
//
// out/
//   index.html               記事一覧
//   posts/<slug>/index.html  記事
//   archive/<yyyy>/<mm>/index.html  月別の記事一覧（記事のある月だけ）
//   tags/index.html          タグの一覧（タグが無くても書く。ナビから案内するため）
//   tags/<タグ>/index.html   タグごとの記事一覧（ディレクトリ名はタグの文字のまま）
//   privacy/index.html       プライバシーポリシー
//   404.html、404/index.html ページが見つからないとき（GitHub Pages は 404.html を返す）
//   feed.xml、sitemap.xml、robots.txt
//   assets/site.css          shared/ と src/ の CSS を 1 本にしたもの（shared/lib/css.ts が結合する）
//   assets/site.js           src/client.js
//   assets/marp-browser.js   marp-core の browser script（Marp の記事だけが読む。先頭に marp-core の LICENSE を付ける）
//   assets/goatcounter.js    vendor/goatcounter/count.js（アクセス解析。全ページが読む。先頭に出典と ISC License がある）
//   images/<slug>/…          content/images/ のうち、公開した記事から参照されている画像
//   og/<slug>.png            記事ごとの OGP 画像（src/og.ts。ヘッドレスの Chrome で作る）
//   public/ の中身           favicon.ico、icon.svg、apple-icon.png、opengraph-image.png
//
// 書き出した後、ページが読み込むサイト内の画像（<img src>、/images/ で始まる href、style の url(…)）が out/ にあるかを確かめる
// （src/check-resources.ts の checkSiteResources）。src/html.ts が引いた class が CSS にあるかも確かめる（checkMissingClasses）。
// 書き出しや確かめるところで失敗したときは、書きかけの out/ を配信しないよう消す。

import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { buildCss, missingClassNames, type CssFiles } from "../shared/lib/css.ts";
import type { PostContent } from "../shared/lib/post-types.ts";
import { groupPostsByMonth } from "./archive.ts";
import { checkSiteResources } from "./check-resources.ts";
import { buildAtomFeed, buildRobots, buildSitemap } from "./feed.ts";
import { archivePage, homePage, notFoundPage, postPage, privacyPage, tagIndexPage, tagPage, type PageContext } from "./html.ts";
import { imageReferences } from "./images.ts";
import { writeOgImages } from "./og.ts";
import { CONTENT_DIRECTORY, IMAGES_DIRECTORY_NAME, loadPosts, POSTS_DIRECTORY_NAME } from "./posts.ts";
import { archivePath, HOME_PATH, postPath, PRIVACY_PATH, SITE_URL, TAG_INDEX_PATH, tagPath } from "./site.ts";
import { groupPostsByTag } from "./tags.ts";

const root = path.resolve(import.meta.dirname, "..");
const outDir = path.join(root, "out");
const contentDir = path.join(root, CONTENT_DIRECTORY);

/**
 * 結合する CSS（パスはリポジトリのルートからの相対）。moduleFiles は、CSS Modules のファイル名
 * （.module.css を除いたもの。classOf の第 1 引数）→ ファイル。
 * shared/ の 7 本の名前は portfolio と同じにする。shared/parts/ が同じ名前で class を引き、src/client.js も書き換え後の class 名を直書きしているため
 */
const CSS_FILES: CssFiles = {
  globalFile: "shared/app/globals.css",
  moduleFiles: {
    layout: "shared/app/layout.module.css",
    SiteHeader: "shared/components/SiteHeader.module.css",
    SiteFooter: "shared/components/SiteFooter.module.css",
    PostList: "shared/components/PostList.module.css",
    PostDetail: "shared/components/PostDetail.module.css",
    TableOfContents: "shared/components/TableOfContents.module.css",
    MarpDeck: "shared/components/MarpDeck.module.css",
    Sidebar: "src/Sidebar.module.css",
    Tags: "src/Tags.module.css",
    PostExtras: "src/PostExtras.module.css",
  },
};

/**
 * src/html.ts と shared/parts/ が引くが、意図して CSS に無い class（"ファイル名.class"）。
 * PostList.main は portfolio のコンポーネントと同じ構造にするために引くが、共有の CSS に定義が無い
 */
const EXPECTED_MISSING_CLASSES: ReadonlySet<string> = new Set(["PostList.main"]);

/** 記事が 0 件でもビルドを通すときに "1" にする環境変数。記事の移動・削除の誤りで、空のサイトを公開しないため */
const ALLOW_NO_POSTS_ENV = "BLOG_ALLOW_NO_POSTS";

async function main(): Promise<void> {
  const now = new Date();
  const posts = loadPosts(contentDir, now);
  if (posts.length === 0 && process.env[ALLOW_NO_POSTS_ENV] !== "1") {
    throw new Error(
      `${CONTENT_DIRECTORY}/${POSTS_DIRECTORY_NAME}/ に公開する記事が 1 件もありません。意図して 0 件にするときは ${ALLOW_NO_POSTS_ENV}=1 を付けて実行する`,
    );
  }

  rmSync(outDir, { recursive: true, force: true });
  let images: number;
  try {
    images = await writeSite(posts, now);
  } catch (error) {
    // 書きかけの out/ を npm run preview などで配信しないよう消す
    rmSync(outDir, { recursive: true, force: true });
    throw error;
  }
  console.log(`out/ に記事 ${posts.length} 件のページと、画像 ${images} 枚を書き出しました`);
}

/** out/ にサイトを書き出し、確かめる。コピーした画像の枚数を返す */
async function writeSite(posts: readonly PostContent[], now: Date): Promise<number> {
  mkdirSync(outDir, { recursive: true });
  cpSync(path.join(root, "public"), outDir, { recursive: true });

  const assets = {
    css: writeAsset("site.css", buildCss(root, CSS_FILES)),
    script: writeAsset("site.js", readFileSync(path.join(root, "src", "client.js"), "utf8")),
    marpScript: writeAsset("marp-browser.js", marpBrowserScript()),
    counterScript: writeAsset("goatcounter.js", readFileSync(path.join(root, "vendor", "goatcounter", "count.js"), "utf8")),
  };
  const ctx: PageContext = { assets, now };

  writePage(HOME_PATH, homePage(posts, ctx));
  for (const post of posts) writePage(postPath(post.slug), postPage(post, posts, ctx));
  for (const archive of groupPostsByMonth(posts)) writePage(archivePath(archive.month), archivePage(archive, posts, ctx));
  writePage(TAG_INDEX_PATH, tagIndexPage(posts, ctx));
  writePage(PRIVACY_PATH, privacyPage(ctx));
  for (const archive of groupPostsByTag(posts)) writePage(tagPath(archive.tag), tagPage(archive, posts, ctx));
  const notFound = notFoundPage(ctx);
  writeFileSync(path.join(outDir, "404.html"), notFound);
  writePage("/404/", notFound);

  writeFileSync(path.join(outDir, "feed.xml"), buildAtomFeed(posts, now));
  writeFileSync(path.join(outDir, "sitemap.xml"), buildSitemap(posts));
  writeFileSync(path.join(outDir, "robots.txt"), buildRobots());

  const images = copyImages(posts.map((post) => post.slug));
  await writeOgImages(posts, outDir);
  checkSiteResources(outDir);
  checkMissingClasses();

  return images;
}

/** out/assets/<name> に書き、中身のハッシュを ?v= に付けた URL を返す。ハッシュは更新時にブラウザのキャッシュを使わないため */
function writeAsset(name: string, content: string): string {
  const dir = path.join(outDir, "assets");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), content);

  const hash = createHash("sha256").update(content).digest("hex").slice(0, 12);

  return `/assets/${name}?v=${hash}`;
}

/** サイト内のパス（末尾は /）を out/<パス>/index.html に書く */
function writePage(urlPath: string, html: string): void {
  const dir = path.join(outDir, ...decodeURIComponent(urlPath).split("/").filter(Boolean));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "index.html"), html);
}

/**
 * marp-core の browser script（読み込むと document の中のスライドに文字の自動縮小などを当てる IIFE）。
 * map は出力しない。そのため source map の参照を外す。
 * MIT は複製物に著作権表示とライセンス文を求めるため、先頭に marp-core の LICENSE を付ける。
 * 同梱されている @marp-team/marpit-svg-polyfill も、著作権者とライセンスが marp-core と同じ
 */
function marpBrowserScript(): string {
  const require = createRequire(import.meta.url);
  const dir = path.dirname(require.resolve("@marp-team/marp-core/package.json"));
  const { version } = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { version: string };
  const license = readFileSync(path.join(dir, "LICENSE"), "utf8").trim();
  const script = readFileSync(path.join(dir, "lib", "browser-iife.iife.js"), "utf8").replace(/\n\/\/# sourceMappingURL=.*\s*$/, "\n");

  return `/*! @marp-team/marp-core ${version} (includes @marp-team/marpit-svg-polyfill)\n\n${license}\n*/\n${script}`;
}

/**
 * content/images/ のうち、公開した記事の本文から参照されている画像だけを out/images/ にコピーする。
 * 参照の拾い方は src/images.ts の imageReferences。参照先のファイルが無いものがあれば、まとめて例外を投げる
 */
function copyImages(slugs: readonly string[]): number {
  const missing: string[] = [];
  let copied = 0;
  for (const key of referencedImages(slugs)) {
    const source = path.join(contentDir, IMAGES_DIRECTORY_NAME, ...key.split("/"));
    if (!existsSync(source)) {
      missing.push(key);
      continue;
    }

    const target = path.join(outDir, IMAGES_DIRECTORY_NAME, ...key.split("/"));
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(source, target);
    copied++;
  }

  if (missing.length > 0) {
    const list = missing.map((key) => `  - ${key}`).join("\n");
    throw new Error(`記事が参照する画像が ${CONTENT_DIRECTORY}/${IMAGES_DIRECTORY_NAME}/ にありません:\n${list}`);
  }

  return copied;
}

/**
 * src/html.ts と shared/parts/ が classOf で引いた class のうち、CSS に無く、EXPECTED_MISSING_CLASSES にも無いものがあれば例外を投げる。
 * CSS に無い class は属性ごと消えるため、portfolio からの同期で共有の CSS の class 名が変わると、見た目だけが黙って崩れる
 */
function checkMissingClasses(): void {
  const unexpected = missingClassNames().filter((name) => !EXPECTED_MISSING_CLASSES.has(name));
  if (unexpected.length === 0) return;

  const list = unexpected.map((name) => `  - ${name}`).join("\n");
  throw new Error(
    `src/html.ts か shared/parts/ が引く class が CSS にありません（共有の CSS の class 名が変わったなら src/html.ts を合わせる。shared/parts/ が引く class なら、portfolio の側を直して同期で受け取る。意図して無いものは src/build.ts の EXPECTED_MISSING_CLASSES に足す）:\n${list}`,
  );
}

/** 記事の本文が参照する画像の "<slug>/<ファイル名>"（重複なし） */
function referencedImages(slugs: readonly string[]): Set<string> {
  const keys = new Set<string>();
  for (const slug of slugs) {
    const text = readFileSync(path.join(contentDir, POSTS_DIRECTORY_NAME, `${slug}.md`), "utf8");
    for (const key of imageReferences(text)) keys.add(key);
  }

  return keys;
}

await main();
