import { readFile } from "node:fs/promises";

/**
 * `@astrojs/sitemap` が生成する dist/sitemap-index.xml / dist/sitemap-0.xml と、
 * それを指す public/robots.txt の Sitemap: 行が整合しているかを検証する。
 *
 * ## なぜ必要か（#215）
 *
 * この3つは `astro.config.mjs` の `site` / `base` から機械的に導出されるべき
 * 値だが、それを検証する仕組みが無かった。`check-repo-gate.mjs`（#143）・
 * `check-hero-video.mjs`（#170）と同じ「ビルド成果物として出力されるが
 * 検証手段がゼロ」の穴。site / base の変更漏れや `@astrojs/sitemap` の
 * 出力形式変更、収録ページの過不足を検出する。
 */

const DIST_DIR = "dist";
const SITE_URL = "https://keroway.github.io/code-tactics-lp";
// 公開すべきページのみ。404.html は @astrojs/sitemap が既定で除外する。
const EXPECTED_PAGES = ["/", "/privacy/"];
const EXPECTED_URLS = new Set(
  EXPECTED_PAGES.map((page) => `${SITE_URL}${page}`)
);
const SITEMAP_NS = "http://www.sitemaps.org/schemas/sitemap/0.9";
const XML_NS = "http://www.w3.org/XML/1998/namespace";
const XMLNS_NS = "http://www.w3.org/2000/xmlns/";
const EXPECTED_INDEX_URL = `${SITE_URL}/sitemap-index.xml`;
const EXPECTED_SITEMAP_URL = `${SITE_URL}/sitemap-0.xml`;

// XML コメント内の要素は実在しない扱いにする（#366）。コメント内だけに
// 期待 URL がある sitemap を成功にしない / コメント内の想定外 URL で落とさない。
// コメント・処理命令・CDATA は文書の先頭から 1 パスで切り出す（#425）。種別ごとに
// 順に置換すると、CDATA 内の `<!--…-->` や `<?…?>` をコメント・処理命令として
// 削除してしまい、loc の実際の文字データとずれる。
const MARKUP_RE = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>/g;

function stripXmlComments(xml) {
  return xml.replace(MARKUP_RE, (m) => (m.startsWith("<!--") ? "" : m));
}

// コメント・処理命令・CDATA か、`<` を含まないタグ 1 個（#486）。先頭から順に
// 取り除いて `<` が残れば、タグ名や属性値の途中にマークアップが入り込んでいる。
// 削除してから構文検査すると、この誤りは消えて見えなくなる。
const TOKEN_RE = new RegExp(
  `${MARKUP_RE.source}|<(?:[^<>"']|"[^"<]*"|'[^'<]*')*>`,
  "g"
);

// XML 1.0 の Char 生成規則に収まる符号位置か（#385, #393）。
function isXmlChar(cp) {
  return (
    cp === 0x9 ||
    cp === 0xa ||
    cp === 0xd ||
    (cp >= 0x20 && cp <= 0xd7ff) ||
    (cp >= 0xe000 && cp <= 0xfffd) ||
    (cp >= 0x10000 && cp <= 0x10ffff)
  );
}

// 定義済み実体（amp/lt/gt/quot/apos）と文字参照以外の `&` を返す（#378）。
// DTD を宣言しない sitemap では、それ以外の実体参照は未定義で整形式エラー。
function findInvalidEntity(text) {
  const bad = text.match(
    /&(?!(?:amp|lt|gt|quot|apos|#[0-9]+|#x[0-9A-Fa-f]+);)[^\s&;<]*;?/
  );
  if (bad) return bad[0];
  // 文字参照は XML 1.0 の Char 生成規則に収まる符号位置のみ有効（#385）。
  for (const m of text.matchAll(/&#(?:x([0-9A-Fa-f]+)|([0-9]+));/g)) {
    const cp = m[1] ? Number.parseInt(m[1], 16) : Number.parseInt(m[2], 10);
    if (!isXmlChar(cp)) return m[0];
  }
  return null;
}

// 開始タグの属性領域全体を XML 文法（空白 名前 = 引用符付き値）で先頭から
// 順に消費し、属性名の重複・属性値内の不正な実体参照・文法外の文字列
// （引用符なし属性・値なし属性・値内の `<`）を検査する（#378, #381）。
function findAttributeError(tag, attrs) {
  const seen = new Set();
  // 属性名は XML の Name（ASCII 範囲）に限る（#385）。
  // 空白は XML の S（SP / TAB / CR / LF）だけ。`\s` は U+00A0 なども通す（#585）。
  const attrRe =
    /[ \t\r\n]+([A-Za-z_:][\w:.-]*)[ \t\r\n]*=[ \t\r\n]*(?:"([^"<]*)"|'([^'<]*)')/y;
  let pos = 0;
  while (pos < attrs.length) {
    if (/^[ \t\r\n]*$/.test(attrs.slice(pos))) break;
    attrRe.lastIndex = pos;
    const m = attrRe.exec(attrs);
    if (!m) {
      const near = attrs.slice(pos).trim().slice(0, 20);
      return `<${tag}> の属性が XML 文法に従っていません: ${near}`;
    }
    pos = attrRe.lastIndex;
    if (seen.has(m[1])) return `<${tag}> に属性 ${m[1]} が重複しています`;
    seen.add(m[1]);
    const entity = findInvalidEntity(m[2] ?? m[3]);
    if (entity) {
      return `<${tag}> の属性 ${m[1]} に未定義または不正な実体参照 ${entity} があります`;
    }
  }
  return null;
}

// 構文検査済みの属性領域を [名前, 値] の組に分解する。先頭から引用符の対応を
// 保って値ごと消費するので、値の中の `xmlns='…'` 表記は属性に数えない（#493）。
function parseAttributes(attrs) {
  return [
    ...attrs.matchAll(
      /[ \t\r\n]+([A-Za-z_:][\w:.-]*)[ \t\r\n]*=[ \t\r\n]*(?:"([^"]*)"|'([^']*)')/g
    ),
  ].map(([, name, v1, v2]) => [name, v1 ?? v2]);
}

// XML 宣言の本体（`<?` と `?>` の間）。version 必須、encoding・standalone は
// この順の任意指定で、standalone は yes / no のみ（XML 1.0 §2.8）。
// 空白は XML の S（SP / TAB / CR / LF）だけ（#591）。
const XML_DECL_RE =
  /^xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(?:"1\.[0-9]+"|'1\.[0-9]+')(?:[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(?:"[A-Za-z][A-Za-z0-9._-]*"|'[A-Za-z][A-Za-z0-9._-]*'))?(?:[ \t\r\n]+standalone[ \t\r\n]*=[ \t\r\n]*(?:"(?:yes|no)"|'(?:yes|no)'))?[ \t\r\n]*$/;
// XML の S 以外の文字。`\S` は U+00A0 などを空白扱いにして見逃す（#591）。
const NON_XML_SPACE_RE = /[^ \t\r\n]/;

// コロンを含まない名前（NCName、ASCII 範囲）。接頭辞とローカル名の両方に使う。
const NCNAME_RE = /^[A-Za-z_][\w.-]*$/;

// 開始/終了タグの対応と単一ルートを検査する（#368）。loc の抽出は正規表現なので、
// 閉じタグ欠落などの不正な文書を URL 比較だけで成功にしないための前段ゲート。
// 不正なら理由の文字列、正常なら null を返す。
function findXmlSyntaxError(xml) {
  // 生の文字も XML 1.0 の Char 生成規則に収まる必要がある（#393）。
  // コメント・CDATA・処理命令の中でも許されないので、加工前の全文を検査する。
  for (const ch of xml) {
    const cp = ch.codePointAt(0);
    if (!isXmlChar(cp)) {
      const hex = cp.toString(16).toUpperCase().padStart(4, "0");
      return `XML で許可されない文字 U+${hex} が含まれています`;
    }
  }
  // コメント本文に `--` は書けず、`--->` で閉じることもできない（#403）。
  for (const c of xml.matchAll(MARKUP_RE)) {
    if (!c[0].startsWith("<!--")) continue;
    const m = [c[0], c[0].slice(4, -3)];
    if (m[1].includes("--") || m[1].endsWith("-")) {
      return "コメント内に '--' が含まれているか '--->' で閉じています";
    }
  }
  // XML 宣言は加工前の文書の先頭（BOM のみ許可）になければならない（#437）。
  // コメントを除いた後の位置で見ると、宣言前のコメント・空白を見逃す。
  const declStart = xml.startsWith("﻿") ? 1 : 0;
  for (const d of xml.matchAll(MARKUP_RE)) {
    if (!/^<\?xml[\s?]/i.test(d[0])) continue;
    // 2 個目以降の宣言は後段の処理命令検査が拒否する。
    if (d.index !== declStart) {
      return "XML 宣言の前に空白またはコメントがあります（宣言は文書の先頭に置く）";
    }
    break;
  }
  const noComments = stripXmlComments(xml);
  // 処理命令は `<?Name ...?>` の文法に従う必要がある。target `xml`（大小無視）は
  // 文書先頭の XML 宣言にだけ許される（#403）。
  for (const piMatch of noComments.matchAll(MARKUP_RE)) {
    if (!piMatch[0].startsWith("<?")) continue;
    const m = { 1: piMatch[0].slice(2, -2), index: piMatch.index };
    const pi = /^([A-Za-z_:][\w:.-]*)(?:[ \t\r\n][\s\S]*)?$/.exec(m[1]);
    if (!pi)
      return `処理命令が XML 文法に従っていません: <?${m[1].slice(0, 20)}?>`;
    if (
      /^xml$/i.test(pi[1]) &&
      (pi[1] !== "xml" || /\S/.test(noComments.slice(0, m.index)))
    ) {
      return `処理命令の target ${pi[1]} は文書先頭の XML 宣言以外では使えません`;
    }
    // XMLDecl ::= '<?xml' VersionInfo EncodingDecl? SDDecl? S? '?>'（#415）。
    if (pi[1] === "xml" && !XML_DECL_RE.test(m[1])) {
      return `XML 宣言が XML 文法に従っていません: <?${m[1].slice(0, 60)}?>`;
    }
    // 実データは UTF-8 として読むので、宣言値が違えば読み手が復号を誤る（#610）。
    // encoding 名は大文字小文字を区別しない（XML 1.0 §4.3.3）。
    const encoding =
      pi[1] === "xml" && /encoding[ \t\r\n]*=[ \t\r\n]*["']([^"']*)/.exec(m[1]);
    if (encoding && encoding[1].toLowerCase() !== "utf-8") {
      return `XML 宣言の encoding が ${encoding[1]} で、実データの UTF-8 と一致しません`;
    }
  }
  // CDATA は要素内のテキストとしては有効だが、ルート外では文字列扱いにする
  // ため、削除せず非空白のプレースホルダに置き換える（#385）。
  // 文書先頭の BOM は構文の外なので、ここで除く。途中の U+FEFF は残して拒否する。
  const body = noComments
    .slice(declStart)
    .replace(MARKUP_RE, (m) => (m.startsWith("<?") ? "" : "x"));
  const tagRe =
    /<(\/?)([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
  const stack = [];
  const scopes = [];
  let roots = 0;
  let rest = "";
  let last = 0;
  // ルート要素の外（スタックが空）にある空白以外の文字列を拒否する（#374）。
  const outsideText = (text) =>
    stack.length === 0 && NON_XML_SPACE_RE.test(text);
  for (const m of body.matchAll(tagRe)) {
    const gap = body.slice(last, m.index);
    if (outsideText(gap)) return "ルート要素の外に文字列があります";
    rest += gap;
    last = m.index + m[0].length;
    const [, closing, name, attrs, selfClosing] = m;
    if (closing) {
      // 終了タグは名前の後ろに空白以外・自己終了スラッシュを持てない（#383）。
      if (NON_XML_SPACE_RE.test(attrs) || selfClosing) {
        return `閉じタグ </${name}> の名前の後ろに不正な文字列があります`;
      }
      const open = stack.pop();
      scopes.pop();
      if (open !== name) {
        return `閉じタグ </${name}> が開始タグ ${open ? `<${open}>` : "(なし)"} と対応しません`;
      }
    } else {
      const attrError = findAttributeError(name, attrs);
      if (attrError) return attrError;
      const scope = new Map(scopes.at(-1) ?? [["xml", XML_NS]]);
      const attrPairs = parseAttributes(attrs);
      for (const [attrName, rawUri] of attrPairs) {
        if (attrName.startsWith("xmlns:")) {
          // 文字参照・定義済み実体は復号してから比較する（#494）。
          const uri = decodeXmlText(rawUri);
          const prefix = attrName.slice(6);
          // 接頭辞はコロンを含まない名前（NCName、ASCII 範囲）で、接頭辞付き宣言の
          // URI は空にできない（解除できるのは既定名前空間だけ）。未使用でも拒否する（#590）。
          if (!NCNAME_RE.test(prefix)) {
            return `namespace 接頭辞が不正です: ${attrName}`;
          }
          if (uri === "") {
            return `接頭辞付きの namespace 宣言 ${attrName} は空 URI にできません`;
          }
          // 予約接頭辞の束縛（Namespaces in XML 1.0 §3）。xmlns 接頭辞は宣言不可、
          // xml 接頭辞は XML_NS 以外に束縛不可、XML_NS を他の接頭辞に束縛するのも不可、
          // XMLNS_NS は束縛不可（#408）。
          if (prefix === "xmlns") {
            return "予約接頭辞 xmlns は宣言できません";
          }
          if (prefix === "xml" && uri !== XML_NS) {
            return `予約接頭辞 xml は ${XML_NS} 以外に束縛できません`;
          }
          if (prefix !== "xml" && uri === XML_NS) {
            return `namespace ${XML_NS} は接頭辞 xml 以外に束縛できません`;
          }
          if (uri === XMLNS_NS) {
            return `namespace ${XMLNS_NS} は束縛できません`;
          }
          scope.set(prefix, uri);
        }
      }
      // 展開名（namespace URI + ローカル名）が同じ属性の重複（#408）。
      // 接頭辞なしの属性は namespace を持たない。
      const expanded = new Set();
      for (const [attrName] of attrPairs) {
        if (attrName === "xmlns" || attrName.startsWith("xmlns:")) continue;
        const idx = attrName.indexOf(":");
        const uri = idx === -1 ? "" : (scope.get(attrName.slice(0, idx)) ?? "");
        const key = `${uri}\n${attrName.slice(idx + 1)}`;
        if (expanded.has(key)) {
          return `<${name}> に展開名が同じ属性 ${attrName} が重複しています`;
        }
        expanded.add(key);
      }
      // 接頭辞付きの名前のローカル名も NCName でなければならない（#611）。
      const badLocal = [name, ...attrPairs.map((a) => a[0])].find((n) => {
        const parts = n.split(":");
        return (
          !n.startsWith("xmlns:") &&
          parts.length === 2 &&
          parts[1] !== "" &&
          !NCNAME_RE.test(parts[1])
        );
      });
      if (badLocal) return `名前 ${badLocal} のローカル名が不正です`;
      // 接頭辞付きの要素名・属性名は、その接頭辞が束縛済みでなければならない（#403）。
      const unbound = [name, ...attrPairs.map((a) => a[0])].find((n) => {
        const parts = n.split(":");
        if (n.startsWith("xmlns:") || n === "xmlns") return false;
        if (parts.length === 1) return false;
        return (
          parts.length > 2 ||
          parts[0] === "" ||
          parts[1] === "" ||
          !scope.get(parts[0])
        );
      });
      if (unbound)
        return `名前 ${unbound} の namespace 接頭辞が宣言されていません`;
      if (stack.length === 0) roots += 1;
      if (!selfClosing) {
        stack.push(name);
        scopes.push(scope);
      }
    }
  }
  const tail = body.slice(last);
  if (outsideText(tail)) return "ルート要素の外に文字列があります";
  rest += tail;
  if (rest.includes("<")) return "解釈できない '<' が含まれています";
  // 文字データはタグ・コメント・処理命令・CDATA で区切られた並びごとに検査する（#488）。
  // 連結すると、別々の並びが 1 つの実体参照や `]]>` に見えたり、分断された
  // 不正な `&` が正しい参照に見えたりする。
  for (const text of xml.split(TOKEN_RE)) {
    // CDATA 外のテキストに終端文字列 `]]>` は書けない（#393）。
    if (text.includes("]]>")) return "CDATA 外に ']]>' が含まれています";
    const entity = findInvalidEntity(text);
    if (entity) return `未定義または不正な実体参照 ${entity} があります`;
  }
  if (stack.length > 0) return `閉じタグ </${stack.at(-1)}> がありません`;
  if (roots !== 1) return `ルート要素が ${roots} 個あります`;
  // ここまではコメント・処理命令を除いた文字列の検査なので、除く前も確かめる（#486）。
  if (xml.replace(TOKEN_RE, "").includes("<")) {
    return "タグの途中にコメント・処理命令・CDATA があります";
  }
  return null;
}

// コメント・処理命令を除き、CDATA は内容をエスケープした通常文字列へ置き換えた
// 文字列（#370, #423）。CDATA 内の疑似タグは要素として数えず（`<` を実体化）、
// 一方で loc の文字データとしては残す（削除すると URL の一部を無視して成功する）。
function stripNonElements(xml) {
  return xml.replace(MARKUP_RE, (m) => {
    if (!m.startsWith("<![CDATA[")) return "";
    return m.slice(9, -3).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  });
}

// 定義済み実体と十進・十六進文字参照を 1 回だけ復号する（#439）。1 パスの
// 置換なので `&amp;#47;` は `&#47;` のまま残る（二重復号しない）。不正・未定義の
// 参照は findXmlSyntaxError が先に拒否しているので、ここでは一致したものだけ扱う。
// CDATA の内容は stripNonElements がエスケープ済みで、復号すると文字どおりに戻る。
const PREDEFINED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};
function decodeXmlText(text) {
  return text.replace(
    /&(?:(amp|lt|gt|quot|apos)|#x([0-9A-Fa-f]+)|#([0-9]+));/g,
    (m, name, hex, dec) => {
      if (name) return PREDEFINED_ENTITIES[name];
      const cp = hex ? Number.parseInt(hex, 16) : Number.parseInt(dec, 10);
      return isXmlChar(cp) ? String.fromCodePoint(cp) : m;
    }
  );
}

// `<root><parent><loc>…</loc></parent></root>` の階層にある loc だけを集める
// （#366, #370）。ルート名が違う文書・標準 namespace を宣言しない文書は
// 理由の文字列を error に返す。sitemapindex は parent="sitemap"、urlset は
// parent="url"。CDATA 内の文字列は要素として数えない。
function extractLocs(xml, root, parent) {
  const body = stripNonElements(xml);
  const tagRe =
    /<(\/?)([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
  // path は標準 namespace の要素ならローカル名、それ以外は表記どおりの名前を
  // 持つ（#556）。`s:loc` のような接頭辞付きの表記も同じ要素として数え、別
  // namespace の拡張要素（`image:loc` など）は `:` が残るので一致しない。
  const path = [];
  const nsStack = [];
  const scopeStack = [];
  const locs = [];
  let error = null;
  let locStart = null;
  let locCount = 0;
  for (const m of body.matchAll(tagRe)) {
    const [, closing, name, attrs, selfClosing] = m;
    if (closing) {
      // タグの対応は findXmlSyntaxError が検査済みなので、閉じる要素は末尾。
      const segment = path.at(-1);
      if (locStart !== null && path.join("/") === `${root}/${parent}/loc`) {
        locs.push(decodeXmlText(body.slice(locStart, m.index).trim()));
        locStart = null;
      }
      if (segment === parent && path.join("/") === `${root}/${parent}`) {
        if (locCount !== 1 && !error) {
          error = `<${parent}> の直接の子 <loc> が ${locCount} 個です（ちょうど 1 個必要）`;
        }
      }
      path.pop();
      nsStack.pop();
      scopeStack.pop();
      continue;
    }
    // 宣言は属性名が xmlns のものだけ。他の属性の値は見ない（#493）。
    const attrPairs = parseAttributes(attrs);
    const rawDeclared = attrPairs.find(([n]) => n === "xmlns")?.[1];
    // 接頭辞付き宣言（#494）と同じく、1 回だけ復号してから比較・継承する（#513）。
    const declared =
      rawDeclared === undefined ? undefined : decodeXmlText(rawDeclared);
    // 子要素での xmlns 再宣言・解除（#372）。有効な default namespace と接頭辞の
    // 束縛（#556）を継承しながら追跡し、root/parent/loc が標準 namespace を
    // 外れたら拒否する。
    const defaultNs = declared ?? nsStack.at(-1);
    const scope = new Map(scopeStack.at(-1));
    for (const [attrName, rawUri] of attrPairs) {
      if (attrName.startsWith("xmlns:")) {
        scope.set(attrName.slice(6), decodeXmlText(rawUri));
      }
    }
    const colon = name.indexOf(":");
    const ns = colon === -1 ? defaultNs : scope.get(name.slice(0, colon));
    const segment = ns === SITEMAP_NS ? name.slice(colon + 1) : name;
    if (path.length === 0) {
      if (segment !== root) {
        error = `ルート要素が <${root}> ではなく <${name}> です`;
      } else if (ns !== SITEMAP_NS) {
        error = `<${root}> に標準 namespace ${SITEMAP_NS} の宣言がありません`;
      }
    }
    const chain = `${root}/${parent}/loc`;
    const here = [...path, segment].join("/");
    if (
      !error &&
      (chain === here || chain.startsWith(`${here}/`)) &&
      ns !== SITEMAP_NS
    ) {
      error = `<${name}> が標準 namespace ${SITEMAP_NS} に属していません`;
    }
    // 各 parent（url / sitemap）は直接の子 loc をちょうど 1 個持つ（#433）。
    // 集合比較だけだと、複数 loc を 1 個の parent に詰めた入力を通してしまう。
    const parentPath = `${root}/${parent}`;
    if (segment === "loc" && path.join("/") === parentPath) {
      locCount += 1;
      // 自己終了の空 loc は URL 配列に入らないので、ここで拒否する（#492）。
      if (selfClosing && !error) error = `<${parent}> の <loc> が空です`;
    }
    if (segment === parent && path.join("/") === root) {
      locCount = 0;
      if (selfClosing && !error) {
        error = `<${parent}> の直接の子 <loc> が 0 個です（ちょうど 1 個必要）`;
      }
    }
    if (selfClosing) continue;
    path.push(segment);
    nsStack.push(defaultNs);
    scopeStack.push(scope);
    if (path.join("/") === `${root}/${parent}/loc`) {
      locStart = m.index + m[0].length;
    }
  }
  return { locs, error };
}

// 不正な UTF-8 を U+FFFD に置換せず失敗させる（#589）。文字列読み込みでは
// 正規の U+FFFD と区別できなくなる。BOM は除かない（宣言位置の検査が扱う）。
function decodeUtf8(name, bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes
    );
  } catch {
    console.error(`${name} が正しい UTF-8 ではありません。`);
    process.exit(1);
  }
}

let indexBytes;
let sitemapBytes;
let robotsTxt;
let distRobotsTxt;

try {
  indexBytes = await readFile(`${DIST_DIR}/sitemap-index.xml`);
} catch {
  console.error(
    `${DIST_DIR}/sitemap-index.xml が見つかりません。先に \`pnpm run build\` を実行してください。`
  );
  process.exit(1);
}

try {
  sitemapBytes = await readFile(`${DIST_DIR}/sitemap-0.xml`);
} catch {
  console.error(`${DIST_DIR}/sitemap-0.xml が見つかりません。`);
  process.exit(1);
}

try {
  robotsTxt = await readFile("public/robots.txt", "utf8");
} catch {
  console.error("public/robots.txt が見つかりません。");
  process.exit(1);
}

try {
  distRobotsTxt = await readFile(`${DIST_DIR}/robots.txt`, "utf8");
} catch {
  console.error(
    `${DIST_DIR}/robots.txt が見つかりません。public/robots.txt がビルド成果物にコピーされていません。`
  );
  process.exit(1);
}

const indexXml = decodeUtf8("sitemap-index.xml", indexBytes);
const sitemapXml = decodeUtf8("sitemap-0.xml", sitemapBytes);

for (const [name, xml] of [
  ["sitemap-index.xml", indexXml],
  ["sitemap-0.xml", sitemapXml],
]) {
  const syntaxError = findXmlSyntaxError(xml);
  if (syntaxError) {
    console.error(`${name} が正しい XML ではありません: ${syntaxError}`);
    process.exit(1);
  }
}

const { locs: indexLocs, error: indexError } = extractLocs(
  indexXml,
  "sitemapindex",
  "sitemap"
);
if (indexError) {
  console.error(
    `sitemap-index.xml が正しい sitemap ではありません: ${indexError}`
  );
  process.exit(1);
}
if (indexLocs.length !== 1 || indexLocs[0] !== EXPECTED_SITEMAP_URL) {
  console.error(
    `sitemap-index.xml が参照する URL が想定と異なります: ${JSON.stringify(indexLocs)}`
  );
  console.error(`  期待値: ["${EXPECTED_SITEMAP_URL}"]`);
  process.exit(1);
}

const { locs: sitemapLocs, error: sitemapError } = extractLocs(
  sitemapXml,
  "urlset",
  "url"
);
if (sitemapError) {
  console.error(
    `sitemap-0.xml が正しい sitemap ではありません: ${sitemapError}`
  );
  process.exit(1);
}
// 集合比較は重複を潰すので、復号済みの loc で先に件数を数える（#489）。
const locCounts = new Map();
for (const url of sitemapLocs) {
  locCounts.set(url, (locCounts.get(url) ?? 0) + 1);
}
const duplicates = [...locCounts].filter(([, count]) => count > 1);
if (duplicates.length > 0) {
  console.error("sitemap-0.xml に同じ URL が複数回収録されています。");
  for (const [url, count] of duplicates) {
    console.error(`  重複: ${url} (${count} 件)`);
  }
  process.exit(1);
}

const sitemapUrls = new Set(sitemapLocs);
const missing = [...EXPECTED_URLS].filter((url) => !sitemapUrls.has(url));
const unexpected = [...sitemapUrls].filter((url) => !EXPECTED_URLS.has(url));

if (missing.length > 0 || unexpected.length > 0) {
  console.error("sitemap-0.xml の収録URLが想定と一致しません。");
  for (const url of missing) console.error(`  不足: ${url}`);
  for (const url of unexpected) console.error(`  想定外: ${url}`);
  process.exit(1);
}

// 1 行目だけを見ると 2 行目以降の不一致を見逃すので、全行を集める（#586）。
// 行頭の空白とキーの大文字小文字はクローラーが区別しないので、ここでも
// 区別しない（#627）。URL の大文字小文字は保つ。
const SITEMAP_LINE_RE = /^[ \t]*sitemap:/i;

function extractSitemapUrls(txt) {
  return new Set(
    txt
      .split("\n")
      .filter((l) => SITEMAP_LINE_RE.test(l))
      .map((l) => l.replace(SITEMAP_LINE_RE, "").trim())
  );
}

const formatUrls = (urls) => [...urls].join(", ") || "(見つかりません)";

const robotsSitemapUrls = extractSitemapUrls(robotsTxt);
const distRobotsSitemapUrls = extractSitemapUrls(distRobotsTxt);

for (const [name, urls] of [
  ["robots.txt", robotsSitemapUrls],
  [`${DIST_DIR}/robots.txt`, distRobotsSitemapUrls],
]) {
  if (!urls.has(EXPECTED_INDEX_URL)) {
    console.error(
      `${name} の Sitemap: 行が sitemap-index.xml の URL と一致しません。`
    );
    console.error(`  ${name}: ${formatUrls(urls)}`);
    console.error(`  期待値: ${EXPECTED_INDEX_URL}`);
    process.exit(1);
  }
}

// 順序と重複は問わず、参照先の一覧が同じであることを確かめる（#586）。
if (
  robotsSitemapUrls.size !== distRobotsSitemapUrls.size ||
  [...robotsSitemapUrls].some((url) => !distRobotsSitemapUrls.has(url))
) {
  console.error(
    `public/robots.txt と ${DIST_DIR}/robots.txt の Sitemap: 行の参照先一覧が一致しません。`
  );
  console.error(`  public/robots.txt: ${formatUrls(robotsSitemapUrls)}`);
  console.error(
    `  ${DIST_DIR}/robots.txt: ${formatUrls(distRobotsSitemapUrls)}`
  );
  process.exit(1);
}

console.log(
  `check-sitemap: OK (sitemap-0.xml ${sitemapUrls.size} 件, robots.txt 整合)`
);
