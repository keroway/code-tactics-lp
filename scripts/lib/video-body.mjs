/**
 * Hero 動画の実体に動画データがあるかをコンテナの構造で確認する(#598)。
 * 見るのは要素の長さと配置だけで、コーデックのビットストリームは検査しない。
 */

// ISO BMFF: 最上位の box がすべてファイル内に収まり、中身のある mdat と、
// トラック情報を持つ moov があること(#609)。moov の中身の構造は検査しない。
export function hasMp4MediaData(data) {
  let offset = 0;
  const found = new Set();
  while (offset < data.length) {
    if (offset + 8 > data.length) return false;
    let size = data.readUInt32BE(offset);
    let header = 8;
    if (size === 1) {
      // 64bit の largesize が続く。
      if (offset + 16 > data.length) return false;
      size = Number(data.readBigUInt64BE(offset + 8));
      header = 16;
    } else if (size === 0) {
      size = data.length - offset; // ファイル末尾まで
    }
    if (size < header || offset + size > data.length) return false;
    if (size > header)
      found.add(data.toString("latin1", offset + 4, offset + 8));
    offset += size;
  }
  return found.has("mdat") && found.has("moov");
}

const EBML_HEADER = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const CLUSTER = 0x1f43b675;
const TRACKS = 0x1654ae6b;
const SIMPLE_BLOCK = 0xa3;
const BLOCK_GROUP = 0xa0;
const BLOCK = 0xa1;
// 長さ不明の Cluster を終わらせる要素(RFC 8794 6.2, RFC 9559)。
const CLUSTER_TERMINATORS = new Set([
  EBML_HEADER,
  SEGMENT,
  CLUSTER,
  0x114d9b74, // SeekHead
  0x1549a966, // Info
  TRACKS,
  0x1c53bb6b, // Cues
  0x1043a770, // Chapters
  0x1254c367, // Tags
  0x1941a469, // Attachments
]);

// EBML の可変長整数(RFC 8794 4)。読めなければ null。
// raw は長さマーカー込み(要素 ID 用)、value はマーカー抜き(長さ用)。
// unknown は値の全ビットが 1(長さ不明)。丸めの影響を受けないようバイトで判定する。
function readVint(data, offset, maxLength) {
  const first = data[offset];
  if (!first) return null;
  const length = Math.clz32(first) - 23;
  if (length > maxLength || offset + length > data.length) return null;
  let raw = first;
  // マーカー込みで積んでから引くと 8 バイト長で Number の精度が落ちるので、別に積む。
  let value = first - 2 ** (8 - length);
  let unknown = value === 2 ** (8 - length) - 1;
  for (let i = 1; i < length; i++) {
    raw = raw * 256 + data[offset + i];
    value = value * 256 + data[offset + i];
    unknown &&= data[offset + i] === 0xff;
  }
  return { length, raw, value, unknown };
}

// 長さ不明の Cluster は、次の同階層以上の要素の手前で終わる。
// 壊れた子があるときは親の末尾を返し、呼び出し側の走査で失敗させる。
function findClusterEnd(data, start, end) {
  let offset = start;
  while (offset < end) {
    const id = readVint(data, offset, 4);
    if (!id) return end;
    if (CLUSTER_TERMINATORS.has(id.raw)) return offset;
    const size = readVint(data, offset + id.length, 8);
    if (!size || size.unknown) return end;
    offset += id.length + size.length + size.value;
  }
  return end;
}

// [start, end) の子要素を順に返す。壊れた要素があれば null。
function readElements(data, start, end) {
  const elements = [];
  let offset = start;
  while (offset < end) {
    const id = readVint(data, offset, 4);
    const size = id && readVint(data, offset + id.length, 8);
    if (!size) return null;
    const body = offset + id.length + size.length;
    if (body > end) return null;
    let bodyEnd = body + size.value;
    if (size.unknown) {
      // 長さ不明を許すのは Segment と Cluster だけ。
      if (id.raw === SEGMENT) bodyEnd = end;
      else if (id.raw === CLUSTER) bodyEnd = findClusterEnd(data, body, end);
      else return null;
    }
    if (bodyEnd > end) return null;
    elements.push({ id: id.raw, start: body, end: bodyEnd });
    offset = bodyEnd;
  }
  return elements;
}

// Block はトラック番号・時刻(2)・フラグ(1) の後ろにフレームが続く。
// lacing(RFC 9559 10.3)のときは、フレーム数と各サイズの情報が先に入る。
function hasFrame(data, { start, end }) {
  const track = readVint(data, start, 8);
  if (!track) return false;
  let offset = start + track.length + 3;
  if (offset >= end) return false;
  const lacing = data[offset - 1] & 0x06;
  if (lacing === 0) return true;
  const count = data[offset++] + 1;
  if (lacing === 0x04) {
    // 固定長: 残りがフレーム数で割り切れる。
    return end > offset && (end - offset) % count === 0;
  }
  let listed = 0; // 最後以外のフレームの合計サイズ
  if (lacing === 0x02) {
    // Xiph: 255 が続く間は加算する。
    for (let i = 0; i < count - 1; i++) {
      let byte;
      do {
        if (offset >= end) return false;
        byte = data[offset++];
        listed += byte;
      } while (byte === 255);
    }
  } else {
    // EBML: 先頭はサイズそのもの、以降は直前との符号付きの差。
    let size = 0;
    for (let i = 0; i < count - 1; i++) {
      const vint = readVint(data, offset, 8);
      if (!vint) return false;
      offset += vint.length;
      size +=
        i === 0 ? vint.value : vint.value - (2 ** (7 * vint.length - 1) - 1);
      if (size < 0) return false;
      listed += size;
    }
  }
  return offset < end && listed <= end - offset;
}

// WebM: Segment 直下に中身のある Tracks があり(#615)、Cluster にフレームを持つ
// Block があること。Tracks の中身の構造は検査しない。
export function hasWebmMediaData(data) {
  const top = readElements(data, 0, data.length);
  if (top?.[0]?.id !== EBML_HEADER) return false;
  const segment = top.find((e) => e.id === SEGMENT);
  if (!segment) return false;
  const children = readElements(data, segment.start, segment.end);
  if (!children) return false;
  if (!children.some((e) => e.id === TRACKS && e.end > e.start)) return false;
  let found = false;
  for (const cluster of children.filter((e) => e.id === CLUSTER)) {
    const blocks = readElements(data, cluster.start, cluster.end);
    if (!blocks) return false;
    for (const element of blocks) {
      if (element.id === SIMPLE_BLOCK) found ||= hasFrame(data, element);
      if (element.id === BLOCK_GROUP) {
        const group = readElements(data, element.start, element.end);
        if (!group) return false;
        found ||= group.some((e) => e.id === BLOCK && hasFrame(data, e));
      }
    }
  }
  return found;
}
