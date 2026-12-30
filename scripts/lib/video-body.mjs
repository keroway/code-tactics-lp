/**
 * Hero 動画の実体に動画データがあるかをコンテナの構造で確認する(#598)。
 * 見るのは要素の長さと配置だけで、コーデックのビットストリームは検査しない。
 */

// ISO BMFF: 最上位の box がすべてファイル内に収まり、中身のある mdat があること。
export function hasMp4MediaData(data) {
  let offset = 0;
  let found = false;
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
    if (data.toString("latin1", offset + 4, offset + 8) === "mdat")
      found ||= size > header;
    offset += size;
  }
  return found;
}

const EBML_HEADER = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const CLUSTER = 0x1f43b675;
const SIMPLE_BLOCK = 0xa3;
const BLOCK_GROUP = 0xa0;
const BLOCK = 0xa1;

// EBML の可変長整数(RFC 8794 4)。読めなければ null。
// raw は長さマーカー込み(要素 ID 用)、value はマーカー抜き(長さ用)。
function readVint(data, offset, maxLength) {
  const first = data[offset];
  if (!first) return null;
  const length = Math.clz32(first) - 23;
  if (length > maxLength || offset + length > data.length) return null;
  let raw = first;
  // マーカー込みで積んでから引くと 8 バイト長で Number の精度が落ちるので、別に積む。
  let value = first - 2 ** (8 - length);
  for (let i = 1; i < length; i++) {
    raw = raw * 256 + data[offset + i];
    value = value * 256 + data[offset + i];
  }
  return { length, raw, value };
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
    // 全ビット 1 は長さ不明(Segment・Cluster で使われる)。親の末尾までとみなす。
    const unknown = size.value === 2 ** (7 * size.length) - 1;
    const bodyEnd = unknown ? end : body + size.value;
    if (body > end || bodyEnd > end) return null;
    elements.push({ id: id.raw, start: body, end: bodyEnd });
    offset = bodyEnd;
  }
  return elements;
}

// Block はトラック番号・時刻(2)・フラグ(1) の後ろにフレームが続く。
function hasFrame(data, { start, end }) {
  const track = readVint(data, start, 8);
  return track !== null && start + track.length + 3 < end;
}

// WebM: Segment 内の Cluster に、フレームを持つ Block があること。
export function hasWebmMediaData(data) {
  const top = readElements(data, 0, data.length);
  if (top?.[0]?.id !== EBML_HEADER) return false;
  const segment = top.find((e) => e.id === SEGMENT);
  if (!segment) return false;
  const children = readElements(data, segment.start, segment.end);
  if (!children) return false;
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
