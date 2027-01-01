// URL 判定に影響しうる最小限の HTML 文字参照（#285）。
// 数値参照（10 進・16 進）は全て復号し、名前付きは URL 内で使われうるものに限る。
const NAMED_ENTITIES = {
  amp: "&",
  colon: ":",
  sol: "/",
  period: ".",
  // HTML の定義は ASCII の `-` ではなく U+2010（#628）。
  hyphen: "\u2010",
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
  Tab: "\t",
  NewLine: "\n",
};

function decodeCharRef(match, hex, dec, name) {
  if (name !== undefined) return NAMED_ENTITIES[name] ?? match;
  const code = hex !== undefined ? Number.parseInt(hex, 16) : Number(dec);
  if (!Number.isInteger(code) || code > 0x10ffff) return match;
  return String.fromCodePoint(code);
}

// URL 属性（href / src）の文字参照の復号だけを一度行う。前後の空白や途中の
// tab / 改行の除去は URL パーサに任せる。trim() は U+00A0 などパーサが残す
// 文字まで削り、解決先が食い違う（#617）。
export function decodeUrlAttr(raw) {
  return raw.replace(
    /&(?:#[xX]([0-9a-fA-F]+);?|#([0-9]+);?|([A-Za-z]+);)/g,
    decodeCharRef
  );
}
