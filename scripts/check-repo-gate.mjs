import { readFile } from "node:fs/promises";
import { decodeUrlAttr } from "./lib/decode-url-attr.mjs";
import { stripInertHtml } from "./lib/strip-inert-html.mjs";
import { walkHtml } from "./lib/walk-html.mjs";

/**
 * `REPO_IS_PUBLIC` ゲート（src/consts.ts）が効いているかをビルド成果物で検証する。
 *
 * ## なぜ必要か（#143）
 *
 * このゲートは HeroSection / SiteFooter / FooterCta / 404 の 4 ファイルに波及するが、
 * 壊れたことを検出する仕組みが 1 つも無かった（#143 執筆当時。以降 #218 で
 * `check-repo-gate.test.mjs` によるフィクスチャテストが追加されたが、それは
 * このスクリプト自身のロジックを対象とするユニットテストで、実際の `dist/`
 * ビルド成果物に対する end-to-end 的な検証ではない。このスクリプトはその
 * 後者を担うため、フィクスチャテストの追加後も引き続き必要）。
 * 唯一検出しうる lychee のリンク検査は `lychee.toml` で当の URL を除外している:
 *
 *     exclude = ['^https://github\.com/keroway/code-tactics/?$']
 *
 * 除外自体は「意図的なリンクで CI を恒久的に落とさない」ための妥当な判断だが、
 * その結果として lychee 側の検出手段がゼロになっていた。
 *
 * ## 両方向を見る
 *
 * 未公開側だけを検査すると、`PUBLIC_REPO_PUBLIC=true` に倒した瞬間に
 * 何も検証しなくなる。公開側も見ることで、**public 化したのに env の設定漏れで
 * リンクが復活していない**ことも検出できる。ゲートが env 由来である以上、
 * ズレは両方向に起きうる。
 */

const DIST_DIR = "dist";

// 本体ゲームリポジトリ。LP 自身（`-lp` 接尾）は対象外にする。
// リポジトリ名の直後は末尾か `/` だけを許可する（#621）。除外する文字を列挙すると、
// pathname に `%` で残る `code-tactics%2Dlp`（= `-lp`）などの別名まで拾う。
// `/issues` やクエリ・フラグメント付き（pathname に含まれない）は一致する。
// 先頭を `^` で固定する（#271）。固定しないと
// `https://example.invalid/?next=https://github.com/keroway/code-tactics` のように
// 別サイトのクエリに本体 URL を含む href まで本体リンクとして数えてしまう。
// scheme / host は大文字小文字を区別しないので `i` を付ける。
// URL 全体ではなく、ページ URL 基準で解決した後の pathname に適用する（#295）。
const REPO_PATH_PATTERN = /^\/keroway\/code-tactics(?=\/|$)/i;

// href の解決基準。プロトコル相対 `//github.com/...` は https のページ上で
// https に解決されるため、基準は LP の HTTPS URL とする。
const PAGE_URL = "https://keroway.github.io/code-tactics-lp/";

// ブラウザと同じ URL 解決で、プロトコル相対表記や明示ポート（`:443`）も
// 正規化してから origin と pathname を比べる（#295）。
function isRepoHref(href) {
  let url;
  try {
    url = new URL(href, PAGE_URL);
  } catch {
    return false;
  }
  return (
    url.origin === "https://github.com" && REPO_PATH_PATTERN.test(url.pathname)
  );
}

// HTML コメント・script 内の文字列・未展開 template の URL 出現や、
// プレーンテキストの URL 出現は成功/失敗の判定に数えない（#231, #301）。実際にクリックできる <a href> だけを本体リンクとして扱う。
// 開始タグの終端は引用符の外の `>` だけ。引用符付き属性値内の `>` で切らない（#314）。
const ANCHOR_PATTERN = /<a\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
// 属性を名前単位で読む。属性値は二重引用符・単一引用符・引用符なしの 3 表記を受ける（#285）。
// 引用符なしは HTML の定義どおり空白・引用符・`=<>` と backtick を含まない値。
// `title="href=..."` のような他属性の値の中身を href と誤認しない（#314）。
const ATTRIBUTE_PATTERN =
  /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

// 先頭の href 属性の値を返す（重複属性はブラウザ同様、最初のものが有効）。
function findHrefValue(attributes) {
  for (const attr of attributes.matchAll(ATTRIBUTE_PATTERN)) {
    if (attr[1].toLowerCase() !== "href") continue;
    return attr[2] ?? attr[3] ?? attr[4];
  }
  return undefined;
}

// 公開時に本体リンクを持つべきページ（dist/ 相対）と、その GitHub CTA の数（#633）。
// index.html は HeroSection / FooterCta / SiteFooter の 3 か所、404.html は
// 独自の CTA 1 か所。1 か所だけ「準備中」のまま残る・消える回帰を検出するため、
// 有無ではなく下限件数で見る。CTA を増減したらここも更新する。
// 出力パスは astro.config.mjs の base 設定に依存しない
// （check-sitemap.mjs の EXPECTED_PAGES と同じ前提）。
const REQUIRED_PUBLIC_LINKS = { "index.html": 3, "404.html": 1 };

// dist/ のファイルパスは走査元 DIST_DIR からの相対パスなので、
// REQUIRED_PUBLIC_LINKS と比較できるよう DIST_DIR プレフィックスを剥がす。
function relativeToDist(file) {
  return file.startsWith(`${DIST_DIR}/`)
    ? file.slice(DIST_DIR.length + 1)
    : file;
}

// dropNoscript: JS 有効時の表示を保証したい検査（公開時の必須リンク）では
// noscript 内を除く。非公開時の流出検出は JS 無効の訪問者にも見えるため含める（#334）。
// <base href> があると相対 href の解決基準が変わり、PAGE_URL 基準の判定と食い違う（#399）。
// 解決を再実装せず、不活性領域外の <base> は明示的に拒否する。
const BASE_PATTERN = /<base\b/i;

function hasActiveBase(html) {
  return BASE_PATTERN.test(stripInertHtml(html, { keepTags: ["base"] }));
}

function countRepoAnchors(html, { dropNoscript = false } = {}) {
  let count = 0;
  for (const anchor of stripInertHtml(html, {
    keepTags: ["a"],
    dropNoscript,
  }).matchAll(ANCHOR_PATTERN)) {
    const raw = findHrefValue(anchor[1]);
    if (raw === undefined) continue;
    if (isRepoHref(decodeUrlAttr(raw))) count++;
  }
  return count;
}

// ビルド時と同じ判定（src/consts.ts の REPO_IS_PUBLIC と揃える）。
const repoIsPublic = process.env.PUBLIC_REPO_PUBLIC === "true";

const hits = [];
const baseFiles = [];
const requiredFileHits = new Map(
  Object.keys(REQUIRED_PUBLIC_LINKS).map((name) => [name, 0])
);
let htmlCount = 0;

for await (const file of walkHtml(DIST_DIR)) {
  htmlCount++;
  const html = await readFile(file, "utf8");
  if (hasActiveBase(html)) baseFiles.push(file);
  const count = countRepoAnchors(html);
  if (count > 0) hits.push({ file, count });
  const relPath = relativeToDist(file);
  if (requiredFileHits.has(relPath)) {
    requiredFileHits.set(
      relPath,
      countRepoAnchors(html, { dropNoscript: true })
    );
  }
}

// 走査対象が 0 件だと、どちらの判定も素通りしてしまう。
// 「ビルドし忘れ」を成功と読み違えないための前提チェック。
if (htmlCount === 0) {
  console.error(
    `${DIST_DIR}/ に HTML がありません。先に \`pnpm run build\` を実行してください。`
  );
  process.exit(1);
}

if (baseFiles.length > 0) {
  console.error(
    "<base> 要素があると相対 href の解決基準が変わり、本体リンクの判定が信頼できません（#399）。"
  );
  for (const file of baseFiles) console.error(`  ${file}`);
  process.exit(1);
}

if (!repoIsPublic && hits.length > 0) {
  console.error(
    "本体リポジトリは非公開の想定ですが、その URL が出力に含まれています。"
  );
  console.error(
    "未ログイン訪問者には 404 になります（REPO_IS_PUBLIC ゲートの漏れ）。"
  );
  for (const { file, count } of hits) console.error(`  ${file}: ${count} 件`);
  process.exit(1);
}

if (repoIsPublic && hits.length === 0) {
  console.error(
    "PUBLIC_REPO_PUBLIC=true でビルドされましたが、本体リポジトリへのリンクが 1 件もありません。"
  );
  console.error(
    "ゲートの分岐か env の設定漏れが疑われます（公開したのに「準備中」表示のまま）。"
  );
  process.exit(1);
}

// 全体では 1 件以上あっても、特定ページや特定の CTA だけが欠落している
// 部分欠落を見逃さないための個別チェック（#231, #633）。
if (repoIsPublic) {
  const shortFiles = Object.entries(REQUIRED_PUBLIC_LINKS).filter(
    ([name, expected]) => requiredFileHits.get(name) < expected
  );
  if (shortFiles.length > 0) {
    console.error(
      "PUBLIC_REPO_PUBLIC=true ですが、次のページの本体リンクが足りません。"
    );
    for (const [name, expected] of shortFiles) {
      console.error(
        `  ${DIST_DIR}/${name}: ${requiredFileHits.get(name)} / ${expected} 件`
      );
    }
    process.exit(1);
  }
}

const state = repoIsPublic ? "public" : "private";
console.log(
  `check-repo-gate: OK (REPO_IS_PUBLIC=${state}, HTML ${htmlCount} 件, 本体リンク ${hits.length} 件)`
);
