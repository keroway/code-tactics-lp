import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { stripInertHtml } from "./lib/strip-inert-html.mjs";
import { hasMp4MediaData, hasWebmMediaData } from "./lib/video-body.mjs";
import { walkHtml } from "./lib/walk-html.mjs";

/**
 * Hero 動画アセットの静止画フォールバックが誤って発火していないかを
 * ビルド成果物で検証する。
 *
 * ## なぜ必要か（#170）
 *
 * `src/components/HeroSection.astro` は `public/hero-battle.webm` /
 * `hero-battle.mp4` / `hero-poster.jpg` の3ファイルを `existsSync` で
 * チェックし、1つでも欠けていれば静止画スクリーンショットへ静かに
 * フォールバックする。この3ファイルは `.gitignore` 対象ではなく
 * git 管理下の実アセットなので、本来は常に存在してビルドされるべきだが、
 * `git rm` の取りこぼしや rebase・cherry-pick の事故で失われても、
 * `pnpm run check` / `smoke:a11y` / `lhci` はいずれもフォールバックを
 * 正常系として扱うため検出できない。`check-repo-gate.mjs`（#143）と
 * 同じ「意図の分岐が壊れても CI で気づけない」パターン。
 *
 * ## なぜ実要素を検査するか（#235）
 *
 * HTML 全体に対する正規表現だけで判定すると、コメントアウトされた
 * video 要素やテキスト中のアセット名の言及だけで成功してしまう
 * （実際にフォールバック中でも検出できない）。HTML コメント・script 内の文字列・
 * 未展開 template を除去した上で（#301）
 * 実際の `<video data-motion-optional>` 要素を取り出し、その `poster` 属性と
 * 配下の `<source>` の `src` を個別に検査する。
 */

const DIST_DIR = "dist";
const HERO_ASSETS = ["hero-poster.jpg", "hero-battle.webm", "hero-battle.mp4"];
const HERO_SOURCE_TYPES = {
  "hero-battle.webm": "video/webm",
  "hero-battle.mp4": "video/mp4",
};
// 開始タグの終端は引用符の外の `>` だけ。引用符付き属性値内の `>` で切らない(#318)。
const VIDEO_ELEMENT_PATTERN =
  /<video\b((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)<\/video>/gi;
const SOURCE_TAG_PATTERN = /<source\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
// video 要素を探すときは source の開始タグを属性ごと先に読み飛ばし、属性値内の
// 疑似 video を拾わない(#555)。閉じタグの無い video の開始タグも同じ理由で読み飛ばす。
// video 要素に一致したときだけ 2 番目(属性)・3 番目(内側)のグループが埋まる。
const VIDEO_SEARCH_PATTERN = new RegExp(
  `${SOURCE_TAG_PATTERN.source}|${VIDEO_ELEMENT_PATTERN.source}|<video\\b(?:"[^"]*"|'[^']*'|[^>"'])*>`,
  "gi"
);
// 属性を名前単位で読む。`title="poster='...'"` のような他属性の値の中身を
// poster / src と誤認しない。data-poster / data-src も名前が一致しないので除外される(#267, #318)。
const ATTRIBUTE_PATTERN =
  /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function parseAttributes(attributes) {
  return [...attributes.matchAll(ATTRIBUTE_PATTERN)].map((m) => ({
    name: m[1].toLowerCase(),
    value: m[2] ?? m[3] ?? m[4],
  }));
}

// 重複属性はブラウザ同様、最初のものが有効。
function findAttrValue(attrs, name) {
  return attrs.find((a) => a.name === name)?.value;
}

// astro.config.mjs の site / base と一致させること。末尾セグメントだけの比較だと、
// base 欠落や誤ったディレクトリ配下の参照も通ってしまう(#273)。解決基準を
// 架空のホストにすると、そのホストを明示した参照まで正しい配信元になる(#548)。
const SITE = "https://keroway.github.io";
const BASE_PATH = "/code-tactics-lp";
const PAGE_URL = new URL(`${BASE_PATH}/`, SITE);

// 部分一致だと `hero-poster.jpg.missing` のような別ファイルも通ってしまう(#269)。
// トップページの配信 URL を基準に解決し、クエリ・フラグメントを除いたパスが
// `${BASE_PATH}/${name}` と完全一致するかで判定する。
function refersToAsset(url, name) {
  let resolved;
  try {
    resolved = new URL(url.trim(), PAGE_URL);
  } catch {
    return false;
  }
  return (
    resolved.origin === PAGE_URL.origin &&
    resolved.pathname === `${BASE_PATH}/${name}`
  );
}

// stripInertHtml が除去した開始タグの位置に残す目印(#356)。HTML 本文には現れない NUL で囲む。
const MARKER = "\u0000";
const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "track",
  "wbr",
]);
const CHILD_TOKEN_PATTERN = new RegExp(
  `${SOURCE_TAG_PATTERN.source}|${MARKER}([^${MARKER}]+)${MARKER}|<\\/([A-Za-z][^\\s>]*)\\s*>`,
  "gi"
);

// video の直接の子の source だけを返す。中間要素(div など)の内側の source は
// ブラウザの source 選択の対象外なので数えない(#356)。
function findDirectSourceAttrs(innerHtml) {
  const result = [];
  let depth = 0;
  for (const m of innerHtml.matchAll(CHILD_TOKEN_PATTERN)) {
    if (m[1] !== undefined) {
      if (depth === 0) result.push(parseAttributes(m[1]));
    } else if (m[2] !== undefined) {
      if (!VOID_ELEMENTS.has(m[2].split(" ")[0])) depth++;
    } else if (m[3] !== undefined && depth > 0) {
      depth--;
    }
  }
  return result;
}

// 残った video / source の開始タグは先に 1 かたまりで読み飛ばし、属性値内の
// `</div>` のような文字列を閉じタグと誤認しない。
const ANCESTOR_TOKEN_PATTERN = new RegExp(
  `<(?:video|source)\\b(?:"[^"]*"|'[^']*'|[^>"'])*>|${MARKER}([^${MARKER}]+)${MARKER}|<\\/([A-Za-z][^\\s>]*)\\s*>`,
  "gi"
);
// li の終了タグは省略できる。新しい li は、同じリスト内で開いたままの先行 li を閉じる。
const LIST_BOUNDARIES = new Set(["ul", "ol", "menu"]);

// video の直前までの HTML から、開いたままの祖先に hidden・inert があるかを返す(#453)。
// 閉じタグは同名の直近の開始タグまで巻き戻す(暗黙の終了タグがあっても破綻しにくい)。
function hasUnusableAncestor(htmlBefore) {
  const stack = [];
  for (const m of htmlBefore.matchAll(ANCESTOR_TOKEN_PATTERN)) {
    if (m[1] !== undefined) {
      const [name, flag] = m[1].split(" ");
      if (name === "li") {
        for (let i = stack.length - 1; i >= 0; i--) {
          if (LIST_BOUNDARIES.has(stack[i].name)) break;
          if (stack[i].name === "li") {
            stack.length = i;
            break;
          }
        }
      }
      if (!VOID_ELEMENTS.has(name))
        stack.push({ name, unusable: flag === "hidden" });
    } else if (m[2] !== undefined) {
      const name = m[2].toLowerCase();
      const idx = stack.map((e) => e.name).lastIndexOf(name);
      if (idx >= 0) stack.length = idx;
    }
  }
  return stack.some((e) => e.unusable);
}

// video に指定された表示寸法。ポスター実体との縦横比の照合に使う(#516)。
let declaredSize;

function findHeroVideoIssue(html) {
  let heroVideo;
  // video・source 以外の開始タグは属性ごと除去し、別要素の属性値に埋まった
  // 疑似 video / source を実要素と数えない(#324)。
  const inertFree = stripInertHtml(html, {
    keepTags: ["video", "source"],
    dropNoscript: true,
    droppedTagMarker: (name, token) => {
      // hidden・inert を持つ要素は目印に " hidden" を足し、祖先判定に使う(#453)。
      // void 要素は子を持たないので足さない(base の検査も目印の完全一致に依存する)。
      const attrs = parseAttributes(token.slice(1 + name.length, -1));
      const unusable = attrs.some(
        (a) => a.name === "hidden" || a.name === "inert"
      );
      return `${MARKER}${name}${unusable && !VOID_ELEMENTS.has(name) ? " hidden" : ""}${MARKER}`;
    },
  });
  // refersToAsset は固定の PAGE_URL を基準に解決する。base 要素があるとブラウザは
  // 別の基準でアセットを解決するため、静的サイトの契約として base 要素を禁じる(#364)。
  if (inertFree.includes(`${MARKER}base${MARKER}`)) {
    return "base 要素があります（アセット URL の解決基準がずれます）";
  }
  // HeroSection の再生処理は querySelector で最初の一致だけを監視するので、
  // 検査対象も最初の 1 件に揃える(#502)。
  for (const m of inertFree.matchAll(VIDEO_SEARCH_PATTERN)) {
    const [, , videoAttributes, innerHtml] = m;
    if (videoAttributes === undefined) continue;
    const attrs = parseAttributes(videoAttributes);
    if (attrs.some((a) => a.name === "data-motion-optional")) {
      // 自身または祖先が hidden・inert の動画は表示・操作できない(#453)。
      if (
        attrs.some((a) => a.name === "hidden" || a.name === "inert") ||
        hasUnusableAncestor(inertFree.slice(0, m.index))
      ) {
        return "Hero 動画が hidden または inert で非表示・操作不可になっています";
      }
      heroVideo = { attrs, innerHtml };
      break;
    }
  }
  if (!heroVideo) {
    return "静止画フォールバックで出力されています";
  }

  const poster = findAttrValue(heroVideo.attrs, "poster");
  if (poster === undefined || !refersToAsset(poster, "hero-poster.jpg")) {
    return "video の poster 属性に hero-poster.jpg が指定されていません";
  }

  // video 自身に src があると子 source は無視される。source 検査が有効な
  // 構造（src なし）であることを契約として保証する(#338)。値なし `src` は
  // findAttrValue が undefined を返すため、値ではなく属性名の存在で判定する(#352)。
  if (heroVideo.attrs.some((a) => a.name === "src")) {
    return "video 自身に src 属性があります（子 source の検査が無効になります）";
  }

  // media 属性付きの source は条件次第で選ばれないため、必須アセットとして数えない。
  // 現在の Hero は media を使わない契約（media="not all" で再生不能になる穴を塞ぐ, #340）。
  // 値なし `media` は findAttrValue が undefined を返すため、属性名の存在で判定する(#557)。
  const directSources = findDirectSourceAttrs(heroVideo.innerHtml);
  const sources = directSources
    .filter((attrs) => !attrs.some((a) => a.name === "media"))
    .map((attrs) => ({
      src: findAttrValue(attrs, "src"),
      type: findAttrValue(attrs, "type"),
    }))
    .filter((s) => s.src !== undefined);
  const missing = Object.keys(HERO_SOURCE_TYPES).filter(
    (name) => !sources.some((s) => refersToAsset(s.src, name))
  );

  if (missing.length > 0) {
    return `source の src に ${missing.join(", ")} がありません`;
  }

  // type は必須で、拡張子と対応する MIME タイプだけを受理する。type の省略や
  // webm/mp4 の取り違えは、ブラウザが形式を選別できず再生不能になりうる(#344)。
  // 同じファイルを指す source が複数あるときは、どれかが正しければ足りる。
  const validIndex = (name) =>
    sources.findIndex(
      (s) =>
        refersToAsset(s.src, name) &&
        s.type?.trim().toLowerCase() === HERO_SOURCE_TYPES[name]
    );
  const wrongType = Object.entries(HERO_SOURCE_TYPES)
    .filter(([name]) => validIndex(name) === -1)
    .map(([name, mime]) => `${name}(${mime})`);

  if (wrongType.length > 0) {
    return `source の type が不正または未指定です: ${wrongType.join(", ")}`;
  }

  // ブラウザは再生可能な最初の source を選ぶので、WebM 優先は並び順が担う(#526)。
  // 順序は必須アセット用の絞り込み前の並びで比べる。media="all" 付きや type なしの
  // MP4 も常に選ばれうるので、WebM より先にあってはならない(#547)。
  const alwaysMatching = directSources.filter((attrs) =>
    ["", "all"].includes(
      (findAttrValue(attrs, "media") ?? "").trim().toLowerCase()
    )
  );
  const firstIndex = (name, mimes) =>
    alwaysMatching.findIndex((attrs) => {
      const src = findAttrValue(attrs, "src");
      const mime = (findAttrValue(attrs, "type") ?? "")
        .split(";")[0]
        .trim()
        .toLowerCase();
      return (
        src !== undefined && refersToAsset(src, name) && mimes.includes(mime)
      );
    });
  // 基準にするのは type が正しい WebM だけ。MP4 は type なしでも選ばれうる。
  if (
    firstIndex("hero-battle.webm", ["video/webm"]) >
    firstIndex("hero-battle.mp4", ["video/mp4", ""])
  ) {
    return "source の順序が不正です（hero-battle.webm を hero-battle.mp4 より前に置いてください）";
  }

  // 停止・手動再生（reduced-motion・自動再生拒否時の唯一の操作手段）は controls に依存する。
  // 属性名単位で判定するので data-controls や他属性の値の中身は数えない(#429)。
  if (!heroVideo.attrs.some((a) => a.name === "controls")) {
    return "video に controls 属性がありません（停止・手動再生の操作手段が失われます）";
  }

  // 再生方針は JS 側（通常設定かつ表示領域内のみ自動再生、reduce 時は手動再生）が担う。
  // HTML の autoplay 属性は reduce 設定でも再生を始めてしまうため、値(false 等)を問わず
  // 属性名の存在だけで拒否する。data-autoplay や他属性の値の中身は数えない(#445)。
  if (heroVideo.attrs.some((a) => a.name === "autoplay")) {
    return "video に autoplay 属性があります（reduced-motion 時も自動再生される恐れがあります）";
  }

  // 設計(docs/design-direction.md)の自動再生はミュートとループが前提。ミュートが無いと
  // ブラウザの自動再生ポリシーで play() が拒否される。属性名の存在で判定する(#507)。
  const missingPlayback = ["muted", "loop"].filter(
    (name) => !heroVideo.attrs.some((a) => a.name === name)
  );
  if (missingPlayback.length > 0) {
    return `video に ${missingPlayback.join(", ")} 属性がありません`;
  }

  // 表示領域に入るまで動画を転送しない方針(HeroSection の再生処理と対)。
  // preload は省略・空値だとブラウザ既定の先読みになるため none だけを許可する(#510)。
  if (findAttrValue(heroVideo.attrs, "preload")?.toLowerCase() !== "none") {
    return 'video の preload 属性が "none" ではありません（表示前に動画が転送される恐れがあります）';
  }

  // 寸法が無いと読み込み前の表示領域が確保されずレイアウトがずれる(#95, #516)。
  const invalidSize = ["width", "height"].filter(
    (name) => !/^0*[1-9]\d*$/.test(findAttrValue(heroVideo.attrs, name) ?? "")
  );
  if (invalidSize.length > 0) {
    return `video の ${invalidSize.join(", ")} 属性が正の整数ではありません`;
  }
  // Number だと巨大な値が Infinity になり比率比較をすり抜けるので BigInt で持つ。
  declaredSize = {
    width: BigInt(findAttrValue(heroVideo.attrs, "width")),
    height: BigInt(findAttrValue(heroVideo.attrs, "height")),
  };

  // 無いと iOS Safari が再生時に全画面へ切り替える(#516)。
  if (!heroVideo.attrs.some((a) => a.name === "playsinline")) {
    return "video に playsinline 属性がありません";
  }

  return null;
}

let indexHtml;
let htmlCount = 0;

for await (const file of walkHtml(DIST_DIR)) {
  htmlCount++;
  if (file === join(DIST_DIR, "index.html")) {
    indexHtml = await readFile(file, "utf8");
  }
}

// 走査対象が 0 件だと、フォールバック判定が素通りしてしまう。
// 「ビルドし忘れ」を成功と読み違えないための前提チェック。
if (htmlCount === 0) {
  console.error(
    `${DIST_DIR}/ に HTML がありません。先に \`pnpm run build\` を実行してください。`
  );
  process.exit(1);
}

if (indexHtml === undefined) {
  console.error(`${DIST_DIR}/index.html が見つかりません。`);
  process.exit(1);
}

// 非空でも中身が別物なら再生・表示できないので、形式ごとの先頭識別子を確認する(#506)。
// 動画は本体の有無もコンテナ構造で確認する(#598)。コーデックの中身の破損は見ない。
const MEDIA_DATA_CHECKS = {
  "hero-battle.webm": hasWebmMediaData,
  "hero-battle.mp4": hasMp4MediaData,
};

const ASSET_SIGNATURES = {
  "hero-poster.jpg": { offset: 0, bytes: [0xff, 0xd8, 0xff] }, // JPEG SOI
  "hero-battle.webm": { offset: 0, bytes: [0x1a, 0x45, 0xdf, 0xa3] }, // EBML
  "hero-battle.mp4": { offset: 4, bytes: [0x66, 0x74, 0x79, 0x70] }, // "ftyp"
};

function hasSignature(data, { offset, bytes }) {
  return bytes.every((byte, i) => data[offset + i] === byte);
}

// HTML の参照が正しくても、配布する実ファイルが欠けていれば動画は再生できない(#280)。
async function findMissingAsset(names) {
  for (const name of names) {
    try {
      const info = await stat(join(DIST_DIR, name));
      if (!info.isFile())
        return `${DIST_DIR}/${name} が通常ファイルではありません`;
      if (info.size === 0) return `${DIST_DIR}/${name} が空ファイルです`;
      // 読み取り失敗を下の「存在しません」と取り違えないように分けて扱う。
      const data = await readFile(join(DIST_DIR, name)).catch(() => null);
      if (data === null) return `${DIST_DIR}/${name} を読み込めません`;
      if (!hasSignature(data, ASSET_SIGNATURES[name]))
        return `${DIST_DIR}/${name} の形式が不正です（先頭の識別子が一致しません）`;
      if (MEDIA_DATA_CHECKS[name]?.(data) === false)
        return `${DIST_DIR}/${name} に動画データがありません（本体の欠落・途中切れ）`;
    } catch {
      return `${DIST_DIR}/${name} が存在しません`;
    }
  }
  return null;
}

// JPEG の SOF セグメントから画素寸法を読む。見つからなければ null。
function readJpegSize(data) {
  let offset = 2;
  while (offset + 9 <= data.length && data[offset] === 0xff) {
    const marker = data[offset + 1];
    if (marker === 0xff) {
      offset++; // 埋め草の 0xff
      continue;
    }
    // SOF0〜SOF15。C4(DHT)・C8(予約)・CC(DAC)は寸法を持たない。
    const length = data.readUInt16BE(offset + 2);
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      ![0xc4, 0xc8, 0xcc].includes(marker)
    ) {
      // 寸法を含まない長さや、ファイル末尾で切れたセグメントは信用しない。
      if (length < 8 || offset + 2 + length > data.length) return null;
      return {
        height: data.readUInt16BE(offset + 5),
        width: data.readUInt16BE(offset + 7),
      };
    }
    offset += 2 + length;
  }
  return null;
}

async function findAspectIssue() {
  const poster = readJpegSize(
    await readFile(join(DIST_DIR, "hero-poster.jpg"))
  );
  if (!poster?.width || !poster.height)
    return `${DIST_DIR}/hero-poster.jpg の画素寸法を読み取れません`;
  if (
    declaredSize.width * BigInt(poster.height) !==
    declaredSize.height * BigInt(poster.width)
  )
    return `video の width / height (${declaredSize.width}x${declaredSize.height}) の縦横比がポスター (${poster.width}x${poster.height}) と一致しません`;
  return null;
}

const issue =
  findHeroVideoIssue(indexHtml) ??
  (await findMissingAsset(HERO_ASSETS)) ??
  (await findAspectIssue());

if (issue) {
  console.error(`Hero 動画セクションの検査に失敗しました: ${issue}`);
  console.error(
    "public/hero-battle.webm / hero-battle.mp4 / hero-poster.jpg の欠落・破損が疑われます。"
  );
  process.exit(1);
}

console.log("check-hero-video: OK (Hero 動画セクションが出力されています)");
