import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { runScript, withTmpDir } from "./lib/spawn-script.mjs";

const SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  "check-hero-video.mjs"
);
const FULL_VIDEO_HTML = `
<video data-motion-optional controls muted loop preload="none" width="1280" height="800" playsinline poster="/code-tactics-lp/hero-poster.jpg">
  <source src="/code-tactics-lp/hero-battle.webm" type="video/webm" />
  <source src="/code-tactics-lp/hero-battle.mp4" type="video/mp4" />
</video>
`;

function writeDistHtml(tmp, name, content) {
  const full = join(tmp, "dist", name);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

const HERO_ASSETS = ["hero-poster.jpg", "hero-battle.webm", "hero-battle.mp4"];

// EBML 要素(長さは 1 バイトの可変長整数で表せる範囲)。
const ebml = (id, ...body) => {
  const data = Buffer.concat(body.map((b) => Buffer.from(b)));
  return Buffer.concat([
    Buffer.from(id),
    Buffer.from([0x80 | data.length]),
    data,
  ]);
};
const EBML_ID = [0x1a, 0x45, 0xdf, 0xa3];
const SEGMENT_ID = [0x18, 0x53, 0x80, 0x67];
const CLUSTER_ID = [0x1f, 0x43, 0xb6, 0x75];
// トラック 1・時刻 0・フラグの後ろに 1 バイトのフレーム。
const BLOCK_BODY = [0x81, 0x00, 0x00, 0x80, 0xff];
const TRACKS_ID = [0x16, 0x54, 0xae, 0x6b];
// 中身は TrackEntry(0xAE) 1 件。
const TRACKS = ebml(TRACKS_ID, ebml([0xae]));
const rawWebm = (...segmentChildren) =>
  Buffer.concat([ebml(EBML_ID), ebml(SEGMENT_ID, ...segmentChildren)]);
const webm = (...segmentChildren) => rawWebm(TRACKS, ...segmentChildren);
const box = (type, body = "") => {
  const data = Buffer.from(body, "latin1");
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + data.length);
  header.write(type, 4, "latin1");
  return Buffer.concat([header, data]);
};
const FTYP = box("ftyp", "isom\0\0\0\0isommp41");
const MOOV = box("moov", "x");

// 各形式の正常な最小データ(#506, #598)。poster は画素までデコードするので
// 実際の JPEG を生成し、縦横比の照合用に 1280x800 にする(#516, #601)。
const POSTER_JPEG = await sharp({
  create: { width: 1280, height: 800, channels: 3, background: "#000" },
})
  .jpeg()
  .toBuffer();
const ASSET_HEADERS = {
  "hero-poster.jpg": POSTER_JPEG,
  "hero-battle.webm": webm(ebml(CLUSTER_ID, ebml([0xa3], BLOCK_BODY))),
  "hero-battle.mp4": Buffer.concat([FTYP, MOOV, box("mdat", "x")]),
};

// 識別子を 1 バイト欠いたデータ。
const TRUNCATED_SIGNATURES = {
  "hero-poster.jpg": Buffer.from([0xff, 0xd8]),
  "hero-battle.webm": Buffer.from(EBML_ID.slice(0, -1)),
  "hero-battle.mp4": Buffer.from("\0\0\0\x18fty", "latin1"),
};

function writeHeroAssets(tmp, names = HERO_ASSETS) {
  for (const name of names) writeDistHtml(tmp, name, ASSET_HEADERS[name]);
}

test("dist/ に HTML が無ければ失敗する", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    mkdirSync(join(tmp, "dist"), { recursive: true });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /pnpm run build/);
  });
});

test("index.html が無ければ失敗する", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(tmp, "privacy/index.html", "<p>privacy</p>");
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /dist\/index\.html が見つかりません/);
  });
});

test("静止画フォールバックになっていれば失敗する", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      '<img src="/code-tactics-lp/hero-poster.jpg" />'
    );
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /静止画フォールバックで出力されています/);
  });
});

test("動画タグはあるが poster 属性が欠けていれば失敗する", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      '<video data-motion-optional><source src="/code-tactics-lp/hero-battle.webm" /><source src="/code-tactics-lp/hero-battle.mp4" /></video>'
    );
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /poster 属性に hero-poster\.jpg が指定されていません/
    );
  });
});

test("動画タグはあるが参照アセットが欠けていれば失敗する", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      '<video data-motion-optional poster="/code-tactics-lp/hero-poster.jpg"><source src="/code-tactics-lp/hero-battle.webm" /></video>'
    );
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /source の src に hero-battle\.mp4 がありません/
    );
  });
});

test("video 要素がコメントアウトされ本文にアセット名があるだけなら失敗する（#235）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      '<!-- <video data-motion-optional poster="/code-tactics-lp/hero-poster.jpg"><source src="/code-tactics-lp/hero-battle.webm" /><source src="/code-tactics-lp/hero-battle.mp4" /></video> --><img src="/screenshot.png" />'
    );
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /静止画フォールバックで出力されています/);
  });
});

test("video タグはあるがアセット名が本文テキストにあるだけなら失敗する（#235）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      "<video data-motion-optional></video><p>hero-battle.webm hero-battle.mp4 hero-poster.jpg</p>"
    );
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /poster 属性に hero-poster\.jpg が指定されていません/
    );
  });
});

test("data-poster だけで poster 属性が無ければ失敗する（#267）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      '<video data-motion-optional data-poster="/code-tactics-lp/hero-poster.jpg"><source src="/code-tactics-lp/hero-battle.webm" /><source src="/code-tactics-lp/hero-battle.mp4" /></video>'
    );
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /poster 属性に hero-poster\.jpg が指定されていません/
    );
  });
});

test("data-src だけで src 属性が無ければ失敗する（#267）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      '<video data-motion-optional poster="/code-tactics-lp/hero-poster.jpg"><source data-src="/code-tactics-lp/hero-battle.webm" /><source data-src="/code-tactics-lp/hero-battle.mp4" /></video>'
    );
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /source の src に hero-battle\.webm/);
  });
});

test("title 属性の値に poster 表記があるだけで poster 属性が無ければ失敗する（#318）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      `<video data-motion-optional title=" poster='/code-tactics-lp/hero-poster.jpg'"><source src="/code-tactics-lp/hero-battle.webm" /><source src="/code-tactics-lp/hero-battle.mp4" /></video>`
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /poster 属性に hero-poster\.jpg が指定されていません/
    );
  });
});

test("source の title 属性の値に src 表記があるだけで src 属性が無ければ失敗する（#318）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      `<video data-motion-optional poster="/code-tactics-lp/hero-poster.jpg"><source title=" src='/code-tactics-lp/hero-battle.webm'" /><source title=" src='/code-tactics-lp/hero-battle.mp4'" /></video>`
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /source の src に hero-battle\.webm/);
  });
});

test("title 属性の値に > や data-motion-optional 表記があっても実属性を読んで成功する（#318）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      `<video title="a > b" data-motion-optional controls muted loop preload="none" width="1280" height="800" playsinline poster="/code-tactics-lp/hero-poster.jpg"><source title="x > y" src="/code-tactics-lp/hero-battle.webm" type="video/webm" /><source src="/code-tactics-lp/hero-battle.mp4" type="video/mp4" /></video>`
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0);
  });
});

test("data-motion-optional が他属性の値の中だけなら実 video と数えず失敗する（#318）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      `<video title=" data-motion-optional" poster="/code-tactics-lp/hero-poster.jpg"><source src="/code-tactics-lp/hero-battle.webm" /><source src="/code-tactics-lp/hero-battle.mp4" /></video>`
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /静止画フォールバックで出力されています/);
  });
});

test("div の title 属性の値に疑似 video があるだけなら実 video と数えず失敗する（#324）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      `<div title="<video data-motion-optional poster=/code-tactics-lp/hero-poster.jpg><source src=/code-tactics-lp/hero-battle.webm><source src=/code-tactics-lp/hero-battle.mp4></video>">静止画のみ</div>`
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /静止画フォールバックで出力されています/);
  });
});

for (const [label, html, ok] of [
  [
    "source の title 属性の値にだけ video がある",
    `<audio><source title='${FULL_VIDEO_HTML}'></audio>`,
    false,
  ],
  [
    "閉じタグの無い video の title 属性の値にだけ video がある",
    `<video title='${FULL_VIDEO_HTML}'>`,
    false,
  ],
  [
    "属性値に疑似 video を持つ source の後に実 video がある",
    `<audio><source title='<video data-motion-optional></video>'></audio>${FULL_VIDEO_HTML}`,
    true,
  ],
]) {
  test(`${label}場合は${ok ? "成功" : "失敗"}する（#555）`, async () => {
    await withTmpDir("check-hero-video-", async (tmp) => {
      writeDistHtml(tmp, "index.html", html);
      writeHeroAssets(tmp);
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, ok ? 0 : 1, result.stderr);
      if (!ok)
        assert.match(result.stderr, /静止画フォールバックで出力されています/);
    });
  });
}

test("実 video 内の別要素の属性値にある疑似 source は数えず失敗する（#324）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      `<video data-motion-optional poster="/code-tactics-lp/hero-poster.jpg"><source src="/code-tactics-lp/hero-battle.webm" /><track title="<source src=/code-tactics-lp/hero-battle.mp4>" /></video>`
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /source の src に hero-battle\.mp4/);
  });
});

for (const [label, inner, missing] of [
  [
    "両方を div で包んだ",
    '<div><source src="/code-tactics-lp/hero-battle.webm" type="video/webm" /><source src="/code-tactics-lp/hero-battle.mp4" type="video/mp4" /></div>',
    /hero-battle\.webm, hero-battle\.mp4/,
  ],
  [
    "片方だけ div で包んだ",
    '<source src="/code-tactics-lp/hero-battle.webm" type="video/webm" /><div><source src="/code-tactics-lp/hero-battle.mp4" type="video/mp4" /></div>',
    /source の src に hero-battle\.mp4/,
  ],
]) {
  test(`${label} source は直接の子と数えず失敗する（#356）`, async () => {
    await withTmpDir("check-hero-video-", async (tmp) => {
      writeDistHtml(
        tmp,
        "index.html",
        `<video data-motion-optional poster="/code-tactics-lp/hero-poster.jpg">${inner}</video>`
      );
      writeHeroAssets(tmp);
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, missing);
    });
  });
}

test("void 要素や閉じた中間要素を挟んでも直接の子の source は数えて成功する（#356）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      '<video data-motion-optional controls muted loop preload="none" width="1280" height="800" playsinline poster="/code-tactics-lp/hero-poster.jpg"><source src="/code-tactics-lp/hero-battle.webm" type="video/webm" /><track kind="captions" /><div></div><source src="/code-tactics-lp/hero-battle.mp4" type="video/mp4" /></video>'
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

test("video 自身に src 属性があれば子 source が正しくても失敗する（#338）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      '<video data-motion-optional src="/missing.mp4" poster="/code-tactics-lp/hero-poster.jpg"><source src="/code-tactics-lp/hero-battle.webm" /><source src="/code-tactics-lp/hero-battle.mp4" /></video>'
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /video 自身に src 属性があります/);
  });
});

for (const [label, srcAttr] of [
  ["値なし", "src"],
  ["空文字", 'src=""'],
  ["先頭が値なしの重複", 'src src="/code-tactics-lp/hero-battle.webm"'],
]) {
  test(`video 自身に${label}の src 属性があれば失敗する（#352）`, async () => {
    await withTmpDir("check-hero-video-", async (tmp) => {
      writeDistHtml(
        tmp,
        "index.html",
        `<video data-motion-optional ${srcAttr} poster="/code-tactics-lp/hero-poster.jpg"><source src="/code-tactics-lp/hero-battle.webm" type="video/webm" /><source src="/code-tactics-lp/hero-battle.mp4" type="video/mp4" /></video>`
      );
      writeHeroAssets(tmp);
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /video 自身に src 属性があります/);
    });
  });
}

test("両 source に media 属性があれば失敗する（#340）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      '<video data-motion-optional poster="/code-tactics-lp/hero-poster.jpg"><source media="not all" src="/code-tactics-lp/hero-battle.webm" type="video/webm"><source media="not all" src="/code-tactics-lp/hero-battle.mp4" type="video/mp4"></video>'
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /hero-battle\.webm, hero-battle\.mp4/);
  });
});

test("片方の source だけ media 属性があれば失敗する（#340）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      '<video data-motion-optional poster="/code-tactics-lp/hero-poster.jpg"><source src="/code-tactics-lp/hero-battle.webm" type="video/webm"><source media="(min-width: 99999px)" src="/code-tactics-lp/hero-battle.mp4" type="video/mp4"></video>'
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /hero-battle\.mp4/);
  });
});

for (const [label, media] of [
  ["値なしの media", "media"],
  ['空の media=""', 'media=""'],
]) {
  test(`両 source に${label}があれば失敗する（#557）`, async () => {
    await withTmpDir("check-hero-video-", async (tmp) => {
      writeDistHtml(
        tmp,
        "index.html",
        FULL_VIDEO_HTML.replaceAll("<source ", `<source ${media} `)
      );
      writeHeroAssets(tmp);
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /hero-battle\.webm, hero-battle\.mp4/);
    });
  });
}

test("poster が別ファイル名(末尾に文字列付き)なら失敗する（#269）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      '<video data-motion-optional poster="/code-tactics-lp/hero-poster.jpg.missing"><source src="/code-tactics-lp/hero-battle.webm" /><source src="/code-tactics-lp/hero-battle.mp4" /></video>'
    );
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /poster 属性に hero-poster\.jpg が指定されていません/
    );
  });
});

test("source が別ファイル名(末尾に文字列付き)なら失敗する（#269）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      '<video data-motion-optional poster="/code-tactics-lp/hero-poster.jpg"><source src="/code-tactics-lp/hero-battle.webm.missing" /><source src="/code-tactics-lp/hero-battle.mp4.missing" /></video>'
    );
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /source の src に hero-battle\.webm, hero-battle\.mp4 がありません/
    );
  });
});

test("base パス前置とクエリ付きの参照は成功する（#269）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      '<video data-motion-optional controls muted loop preload="none" width="1280" height="800" playsinline poster="/code-tactics-lp/hero-poster.jpg?v=1"><source src="/code-tactics-lp/hero-battle.webm" type="video/webm" /><source src="/code-tactics-lp/hero-battle.mp4#t=0" type="video/mp4" /></video>'
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0);
  });
});

for (const [label, webm, mp4] of [
  ["両方の type が省略されている", "", ""],
  ["webm の type が省略されている", "", ' type="video/mp4"'],
  [
    "webm と mp4 の type が取り違えられている",
    ' type="video/mp4"',
    ' type="video/webm"',
  ],
  [
    "未対応の type である",
    ' type="video/ogg"',
    ' type="application/octet-stream"',
  ],
]) {
  test(`source の type が不正なら失敗する: ${label}（#344）`, async () => {
    await withTmpDir("check-hero-video-", async (tmp) => {
      writeDistHtml(
        tmp,
        "index.html",
        `<video data-motion-optional poster="/code-tactics-lp/hero-poster.jpg"><source src="/code-tactics-lp/hero-battle.webm"${webm} /><source src="/code-tactics-lp/hero-battle.mp4"${mp4} /></video>`
      );
      writeHeroAssets(tmp);
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /source の type が不正または未指定です/);
    });
  });
}

test("MP4 の source が WebM より先にあれば失敗する（#526）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    const [webm, mp4] = FULL_VIDEO_HTML.match(/<source [^>]*>/g);
    writeDistHtml(
      tmp,
      "index.html",
      FULL_VIDEO_HTML.replace(webm, "__WEBM__")
        .replace(mp4, webm)
        .replace("__WEBM__", mp4)
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /source の順序が不正です/);
  });
});

for (const [label, attrs] of [
  ['media="all" 付き', 'media="all" type="video/mp4"'],
  ['大文字と空白を含む media=" ALL " 付き', 'media=" ALL " type="video/mp4"'],
  ['空の media=""', 'media="" type="video/mp4"'],
  ["type なし", ""],
  ["codecs 付き type", "type='video/mp4; codecs=\"avc1\"'"],
]) {
  test(`WebM より前に${label}の MP4 source があれば失敗する（#547）`, async () => {
    await withTmpDir("check-hero-video-", async (tmp) => {
      writeDistHtml(
        tmp,
        "index.html",
        FULL_VIDEO_HTML.replace(
          "<source ",
          `<source ${attrs} src="/code-tactics-lp/hero-battle.mp4" />\n  <source `
        )
      );
      writeHeroAssets(tmp);
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, /source の順序が不正です/);
    });
  });
}

test("type なし WebM を先頭に足しても、正しい WebM より先の MP4 は失敗する（#547）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    const [webm, mp4] = FULL_VIDEO_HTML.match(/<source [^>]*>/g);
    writeDistHtml(
      tmp,
      "index.html",
      FULL_VIDEO_HTML.replace(
        webm,
        `<source src="/code-tactics-lp/hero-battle.webm" />${mp4}${webm}`
      )
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /source の順序が不正です/);
  });
});

test('WebM より前の media="not all" 付き MP4 は選ばれないので成功する（#547）', async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      FULL_VIDEO_HTML.replace(
        "<source ",
        '<source media="not all" src="/code-tactics-lp/hero-battle.mp4" type="video/mp4" />\n  <source '
      )
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

test("type の大文字小文字と前後空白は許容して成功する（#344）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      '<video data-motion-optional controls muted loop preload="none" width="1280" height="800" playsinline poster="/code-tactics-lp/hero-poster.jpg"><source src="/code-tactics-lp/hero-battle.webm" type=" Video/WebM " /><source src="/code-tactics-lp/hero-battle.mp4" type="VIDEO/MP4" /></video>'
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0);
  });
});

for (const [label, prefix] of [
  ["base が欠落している", ""],
  ["誤ったディレクトリ配下である", "/wrong-directory"],
  ["別 origin を指している", "https://cdn.example.com/code-tactics-lp"],
]) {
  test(`参照パスが ${label}なら失敗する（#273）`, async () => {
    await withTmpDir("check-hero-video-", async (tmp) => {
      writeDistHtml(
        tmp,
        "index.html",
        `<video data-motion-optional poster="${prefix}/hero-poster.jpg"><source src="${prefix}/hero-battle.webm" /><source src="${prefix}/hero-battle.mp4" /></video>`
      );
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /poster 属性に hero-poster\.jpg が指定されていません/
      );
    });
  });
}

// poster と各 source を個別に差し替えて、どれか 1 つでも別配信元なら失敗することを固定する。
const ASSET_ERRORS = {
  "hero-poster.jpg": /poster 属性に hero-poster\.jpg が指定されていません/,
  "hero-battle.webm": /source の src に hero-battle\.webm がありません/,
  "hero-battle.mp4": /source の src に hero-battle\.mp4 がありません/,
};
for (const [name, error] of Object.entries(ASSET_ERRORS)) {
  for (const [label, origin, ok] of [
    ["検査用ホストの絶対 URL", "https://gate.invalid", false],
    ["検査用ホストのスキーム相対 URL", "//gate.invalid", false],
    ["http の site ホスト", "http://keroway.github.io", false],
    ["site の絶対 URL", "https://keroway.github.io", true],
    ["site のスキーム相対 URL", "//keroway.github.io", true],
  ]) {
    test(`${name} が${label}なら${ok ? "成功" : "失敗"}する（#548）`, async () => {
      await withTmpDir("check-hero-video-", async (tmp) => {
        const path = `/code-tactics-lp/${name}`;
        writeDistHtml(
          tmp,
          "index.html",
          FULL_VIDEO_HTML.replace(path, `${origin}${path}`)
        );
        writeHeroAssets(tmp);
        const result = runScript(SCRIPT, { cwd: tmp });
        assert.equal(result.status, ok ? 0 : 1, result.stderr);
        if (!ok) assert.match(result.stderr, error);
      });
    });
  }
}

// URL パーサが削るのは C0 制御文字と半角スペースだけで、U+00A0 はパスの一部になる。
for (const [name, error] of Object.entries(ASSET_ERRORS)) {
  for (const [label, prefix, ok] of [
    ["先頭に U+00A0 がある", "\u00a0", false],
    ["先頭に半角スペースがある", " ", true],
  ]) {
    test(`${name} の参照の${label}なら${ok ? "成功" : "失敗"}する（#622）`, async () => {
      await withTmpDir("check-hero-video-", async (tmp) => {
        const path = `/code-tactics-lp/${name}`;
        writeDistHtml(
          tmp,
          "index.html",
          FULL_VIDEO_HTML.replace(`"${path}"`, `"${prefix}${path}"`)
        );
        writeHeroAssets(tmp);
        const result = runScript(SCRIPT, { cwd: tmp });
        assert.equal(result.status, ok ? 0 : 1, result.stderr);
        if (!ok) assert.match(result.stderr, error);
      });
    });
  }
}

test("poster だけ base が正しく source の base が欠落していれば失敗する（#273）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      '<video data-motion-optional poster="/code-tactics-lp/hero-poster.jpg"><source src="/hero-battle.webm" /><source src="/hero-battle.mp4" /></video>'
    );
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /source の src に hero-battle\.webm, hero-battle\.mp4 がありません/
    );
  });
});

for (const [label, attr, ok] of [
  ["controls が無い", "", false],
  ["値なしの controls がある", "controls", true],
  ["空値の controls がある", 'controls=""', true],
  ["data-controls だけで controls が無い", "data-controls", false],
  ["他属性の値の中に controls 表記があるだけ", 'title=" controls"', false],
]) {
  test(`${label}場合は${ok ? "成功" : "失敗"}する（#429）`, async () => {
    await withTmpDir("check-hero-video-", async (tmp) => {
      writeDistHtml(
        tmp,
        "index.html",
        `<video data-motion-optional muted loop preload="none" width="1280" height="800" playsinline ${attr} poster="/code-tactics-lp/hero-poster.jpg"><source src="/code-tactics-lp/hero-battle.webm" type="video/webm" /><source src="/code-tactics-lp/hero-battle.mp4" type="video/mp4" /></video>`
      );
      writeHeroAssets(tmp);
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, ok ? 0 : 1, result.stderr);
      if (!ok) assert.match(result.stderr, /controls 属性がありません/);
    });
  });
}

for (const [label, attr, ok] of [
  ["autoplay が無い", "", true],
  ["値なしの autoplay がある", "autoplay", false],
  ["空値の autoplay がある", 'autoplay=""', false],
  ["autoplay=false がある", 'autoplay="false"', false],
  ["大文字の AUTOPLAY がある", "AUTOPLAY", false],
  ["data-autoplay だけで autoplay が無い", "data-autoplay", true],
  ["他属性の値の中に autoplay 表記があるだけ", 'title=" autoplay"', true],
]) {
  test(`${label}場合は${ok ? "成功" : "失敗"}する（#445）`, async () => {
    await withTmpDir("check-hero-video-", async (tmp) => {
      writeDistHtml(
        tmp,
        "index.html",
        `<video data-motion-optional controls muted loop preload="none" width="1280" height="800" playsinline ${attr} poster="/code-tactics-lp/hero-poster.jpg"><source src="/code-tactics-lp/hero-battle.webm" type="video/webm" /><source src="/code-tactics-lp/hero-battle.mp4" type="video/mp4" /></video>`
      );
      writeHeroAssets(tmp);
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, ok ? 0 : 1, result.stderr);
      if (!ok) assert.match(result.stderr, /autoplay 属性があります/);
    });
  });
}

for (const [label, attrs, missing] of [
  ["muted が無い", "loop", "muted"],
  ["loop が無い", "muted", "loop"],
  ["両方とも無い", "", "muted, loop"],
  ["data-muted だけで muted が無い", "data-muted loop", "muted"],
  ["data-loop だけで loop が無い", "muted data-loop", "loop"],
  ["他属性の値の中に表記があるだけ", 'title=" muted loop"', "muted, loop"],
]) {
  test(`${label}場合は失敗する（#507）`, async () => {
    await withTmpDir("check-hero-video-", async (tmp) => {
      writeDistHtml(
        tmp,
        "index.html",
        FULL_VIDEO_HTML.replace("muted loop", attrs)
      );
      writeHeroAssets(tmp);
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        new RegExp(`video に ${missing} 属性がありません`)
      );
    });
  });
}

for (const [label, attr, ok] of [
  ["preload が無い", "", false],
  ["値なしの preload がある", "preload", false],
  ["preload=auto がある", 'preload="auto"', false],
  ["preload=metadata がある", 'preload="metadata"', false],
  ["data-preload だけで preload が無い", 'data-preload="none"', false],
  ["他属性の値の中に表記があるだけ", `title=" preload='none'"`, false],
  ["preload=none がある", 'preload="none"', true],
  ["大文字の preload=NONE がある", 'PRELOAD="NONE"', true],
]) {
  test(`${label}場合は${ok ? "成功" : "失敗"}する（#510）`, async () => {
    await withTmpDir("check-hero-video-", async (tmp) => {
      writeDistHtml(
        tmp,
        "index.html",
        FULL_VIDEO_HTML.replace('preload="none"', attr)
      );
      writeHeroAssets(tmp);
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, ok ? 0 : 1, result.stderr);
      if (!ok) assert.match(result.stderr, /preload 属性が "none"/);
    });
  });
}

const SIZE = 'width="1280" height="800"';
for (const [label, target, replacement, error] of [
  ["width が無い", SIZE, 'height="800"', /width 属性が正の整数/],
  ["height が無い", SIZE, 'width="1280"', /height 属性が正の整数/],
  ["寸法がゼロ", SIZE, 'width="0" height="0"', /width, height 属性が正の整数/],
  [
    "data-width / data-height だけ",
    SIZE,
    'data-width="1280" data-height="800"',
    /width, height 属性が正の整数/,
  ],
  [
    "縦横比がポスターと違う",
    SIZE,
    'width="1280" height="720"',
    /縦横比がポスター/,
  ],
  ["playsinline が無い", "playsinline ", "", /playsinline 属性がありません/],
  [
    "data-playsinline だけ",
    "playsinline ",
    "data-playsinline ",
    /playsinline 属性がありません/,
  ],
]) {
  test(`${label}場合は失敗する（#516）`, async () => {
    await withTmpDir("check-hero-video-", async (tmp) => {
      writeDistHtml(
        tmp,
        "index.html",
        FULL_VIDEO_HTML.replace(target, replacement)
      );
      writeHeroAssets(tmp);
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, error);
    });
  });
}

test("寸法が違っても縦横比がポスターと同じなら成功する（#516）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      FULL_VIDEO_HTML.replace(SIZE, 'width="640" height="400"')
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

test("先頭がゼロの寸法は正の整数として成功する（#516）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      FULL_VIDEO_HTML.replace(SIZE, 'width="01280" height="00800"')
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

test("Number で Infinity になる寸法でも縦横比の不一致を検出する（#516）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    const huge = `1${"0".repeat(309)}`;
    writeDistHtml(
      tmp,
      "index.html",
      FULL_VIDEO_HTML.replace(SIZE, `width="${huge}" height="${huge}"`)
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /縦横比がポスター/);
  });
});

for (const [label, poster] of [
  ["SOF の長さが寸法より短い", [0x00, 0x07, 0x08, 0x03, 0x20, 0x05, 0x00]],
  ["SOF が途中で切れている", [0x00, 0x0b, 0x08, 0x03, 0x20, 0x05, 0x00]],
]) {
  test(`poster の ${label}場合は失敗する（#516）`, async () => {
    await withTmpDir("check-hero-video-", async (tmp) => {
      writeDistHtml(tmp, "index.html", FULL_VIDEO_HTML);
      writeHeroAssets(tmp);
      writeDistHtml(
        tmp,
        "hero-poster.jpg",
        Buffer.from([0xff, 0xd8, 0xff, 0xc0, ...poster])
      );
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, /画素寸法を読み取れません/);
    });
  });
}

test("poster の画素寸法が読めなければ失敗する（#516）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(tmp, "index.html", FULL_VIDEO_HTML);
    writeHeroAssets(tmp);
    writeDistHtml(tmp, "hero-poster.jpg", Buffer.from([0xff, 0xd8, 0xff]));
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /画素寸法を読み取れません/);
  });
});

for (const [label, content] of [
  [
    "SOF までの 15 バイトしかない",
    Buffer.from("ffd8ffc0000b080320050001011100", "hex"),
  ],
  ["画像データが途中で切れている", POSTER_JPEG.subarray(0, -100)],
]) {
  test(`poster の ${label}場合は失敗する（#601）`, async () => {
    await withTmpDir("check-hero-video-", async (tmp) => {
      writeDistHtml(tmp, "index.html", FULL_VIDEO_HTML);
      writeHeroAssets(tmp);
      writeDistHtml(tmp, "hero-poster.jpg", content);
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, /hero-poster\.jpg をデコードできず/);
    });
  });
}

const V = FULL_VIDEO_HTML.trim();
const HIDDEN_V = V.replace("<video ", "<video hidden ");
for (const [label, html, ok] of [
  ["通常の動画", V, true],
  ["video 自身が hidden", HIDDEN_V, false],
  ["video 自身が inert", V.replace("<video ", "<video inert "), false],
  ["hidden な div の内側", `<div hidden>${V}</div>`, false],
  ["inert な div の内側", `<div inert>${V}</div>`, false],
  [
    "hidden な入れ子の内側",
    `<div hidden><section><p>x</p>${V}</section></div>`,
    false,
  ],
  [
    "閉じた hidden 要素の後ろ",
    `<div hidden><p>x</p></div><div>${V}</div>`,
    true,
  ],
  // 再生処理は最初の一致だけを監視する(#502)。
  ["非表示動画の後ろに通常動画", `${HIDDEN_V}${V}`, false],
  [
    "hidden 動画の後ろに通常動画 (div hidden 併存)",
    `<div hidden>${V}</div>${V}`,
    false,
  ],
  ["通常動画の後ろに非表示動画", `${V}${HIDDEN_V}`, true],
  [
    "video の属性値に閉じタグ表記があっても hidden 祖先を保つ",
    `<div hidden><video title="</div>" data-x>x</video>${V}</div>`,
    false,
  ],
  ["li の終了タグ省略後の兄弟 li", `<ul><li hidden>a<li>${V}</ul>`, true],
  [
    "hidden な li の内側の入れ子リスト",
    `<ul><li hidden><ul><li>a<li>${V}</ul></ul>`,
    false,
  ],
  ["data-hidden だけで hidden が無い", `<div data-hidden>${V}</div>`, true],
  [
    "他属性の値の中に hidden 表記があるだけ",
    `<div title=" hidden">${V}</div>`,
    true,
  ],
]) {
  test(`Hero 動画: ${label}なら${ok ? "成功" : "失敗"}する（#453）`, async () => {
    await withTmpDir("check-hero-video-", async (tmp) => {
      writeDistHtml(tmp, "index.html", html);
      writeHeroAssets(tmp);
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, ok ? 0 : 1, result.stderr);
      if (!ok) assert.match(result.stderr, /hidden または inert/);
    });
  });
}

test("動画タグと必要アセットが揃っていれば成功する", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(tmp, "index.html", FULL_VIDEO_HTML);
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /OK/);
  });
});

for (const name of HERO_ASSETS) {
  test(`dist/${name} の実体が無ければ失敗する（#280）`, async () => {
    await withTmpDir("check-hero-video-", async (tmp) => {
      writeDistHtml(tmp, "index.html", FULL_VIDEO_HTML);
      writeHeroAssets(
        tmp,
        HERO_ASSETS.filter((n) => n !== name)
      );
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, new RegExp(`dist/${name} が存在しません`));
    });
  });

  test(`dist/${name} が空ファイルなら失敗する（#280）`, async () => {
    await withTmpDir("check-hero-video-", async (tmp) => {
      writeDistHtml(tmp, "index.html", FULL_VIDEO_HTML);
      writeHeroAssets(tmp);
      writeDistHtml(tmp, name, "");
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, new RegExp(`dist/${name} が空ファイルです`));
    });
  });

  for (const [label, content] of [
    ["1文字のテキスト", "x"],
    ["途中で切れた識別子", TRUNCATED_SIGNATURES[name]],
    [
      "別形式の識別子",
      ASSET_HEADERS[HERO_ASSETS.find((other) => other !== name)],
    ],
  ]) {
    test(`dist/${name} が${label}なら失敗する（#506）`, async () => {
      await withTmpDir("check-hero-video-", async (tmp) => {
        writeDistHtml(tmp, "index.html", FULL_VIDEO_HTML);
        writeHeroAssets(tmp);
        writeDistHtml(tmp, name, content);
        const result = runScript(SCRIPT, { cwd: tmp });
        assert.equal(result.status, 1);
        assert.match(
          result.stderr,
          new RegExp(`dist/${name} の形式が不正です`)
        );
      });
    });
  }
}

for (const [name, label, content, ok] of [
  ["hero-battle.webm", "識別子の 4 バイトだけ", Buffer.from(EBML_ID), false],
  [
    "hero-battle.mp4",
    "ftyp の先頭 8 バイトだけ",
    Buffer.from("\0\0\0\x18ftyp", "latin1"),
    false,
  ],
  ["hero-battle.mp4", "mdat が無い", Buffer.concat([FTYP, MOOV]), false],
  [
    "hero-battle.mp4",
    "mdat が空",
    Buffer.concat([FTYP, MOOV, box("mdat")]),
    false,
  ],
  [
    "hero-battle.mp4",
    "mdat が途中で切れている",
    Buffer.concat([FTYP, MOOV, box("mdat", "xx").subarray(0, -1)]),
    false,
  ],
  [
    "hero-battle.mp4",
    "moov だけが無い",
    Buffer.concat([FTYP, box("mdat", "x")]),
    false,
  ],
  [
    "hero-battle.mp4",
    "moov が空",
    Buffer.concat([FTYP, box("moov"), box("mdat", "x")]),
    false,
  ],
  [
    "hero-battle.mp4",
    "moov が mdat の後ろにある",
    Buffer.concat([FTYP, box("mdat", "x"), MOOV]),
    true,
  ],
  ["hero-battle.webm", "Segment に Cluster が無い", webm(), false],
  ["hero-battle.webm", "Cluster が空", webm(ebml(CLUSTER_ID)), false],
  [
    "hero-battle.webm",
    "Block にフレームが無い",
    webm(ebml(CLUSTER_ID, ebml([0xa3], BLOCK_BODY.slice(0, -1)))),
    false,
  ],
  [
    "hero-battle.webm",
    "途中で切れている",
    ASSET_HEADERS["hero-battle.webm"].subarray(0, -1),
    false,
  ],
  [
    "hero-battle.webm",
    "BlockGroup 内の Block にフレームがある",
    webm(ebml(CLUSTER_ID, ebml([0xa0], ebml([0xa1], BLOCK_BODY)))),
    true,
  ],
  [
    "hero-battle.webm",
    "8 バイト長の要素を含む",
    webm(
      // FFmpeg は長さを 8 バイトで書く。長さ 3 の Void(0xEC)。
      Buffer.from([0xec, 0x01, 0, 0, 0, 0, 0, 0, 0x03, 0, 0, 0]),
      ebml(CLUSTER_ID, ebml([0xa3], BLOCK_BODY))
    ),
    true,
  ],
  [
    "hero-battle.webm",
    "全ビット 1 に近い 8 バイトの有限長でファイルを超える",
    Buffer.concat([
      ebml(EBML_ID),
      Buffer.from([...SEGMENT_ID, 0x01, 255, 255, 255, 255, 255, 255, 0xfe]),
      ebml(CLUSTER_ID, ebml([0xa3], BLOCK_BODY)),
    ]),
    false,
  ],
  [
    "hero-battle.webm",
    "長さ不明の Cluster の次の Cluster にだけフレームがある",
    Buffer.concat([
      ebml(EBML_ID),
      Buffer.from([...SEGMENT_ID, 0xff]),
      TRACKS,
      Buffer.from([...CLUSTER_ID, 0xff]),
      ebml([0xe7], [0x00]),
      ebml(CLUSTER_ID, ebml([0xa3], BLOCK_BODY)),
    ]),
    true,
  ],
  ...[
    // [lacing の種類, フラグ以降, フレームがあるか]
    ["固定長", [0x84, 0x01, 0xff, 0xff], true],
    ["固定長の個数情報だけ", [0x84, 0x01], false],
    ["Xiph", [0x82, 0x01, 0x01, 0xff, 0xff], true],
    ["Xiph のサイズ情報だけ", [0x82, 0x01, 0x01], false],
    ["EBML", [0x86, 0x02, 0x81, 0xbf, 0xff, 0xff, 0xff], true],
    ["EBML のサイズ情報だけ", [0x86, 0x01, 0x81], false],
  ].map(([label, rest, ok]) => [
    "hero-battle.webm",
    `${label}の lacing`,
    webm(ebml(CLUSTER_ID, ebml([0xa3], [0x81, 0x00, 0x00, ...rest]))),
    ok,
  ]),
  [
    "hero-battle.webm",
    "Segment と Cluster が長さ不明",
    Buffer.concat([
      ebml(EBML_ID),
      Buffer.from([...SEGMENT_ID, 0xff]),
      TRACKS,
      Buffer.from([...CLUSTER_ID, 0xff]),
      ebml([0xa3], BLOCK_BODY),
    ]),
    true,
  ],
  [
    "hero-battle.webm",
    "Tracks が無い",
    rawWebm(ebml(CLUSTER_ID, ebml([0xa3], BLOCK_BODY))),
    false,
  ],
  [
    "hero-battle.webm",
    "Tracks が空",
    rawWebm(ebml(TRACKS_ID), ebml(CLUSTER_ID, ebml([0xa3], BLOCK_BODY))),
    false,
  ],
]) {
  test(`dist/${name} が${label}なら${ok ? "成功" : "失敗"}する（#598）`, async () => {
    await withTmpDir("check-hero-video-", async (tmp) => {
      writeDistHtml(tmp, "index.html", FULL_VIDEO_HTML);
      writeHeroAssets(tmp);
      writeDistHtml(tmp, name, content);
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, ok ? 0 : 1, result.stderr);
      if (!ok)
        assert.match(
          result.stderr,
          new RegExp(`dist/${name} に動画データがありません`)
        );
    });
  });
}

for (const [label, wrap] of [
  ["template", (h) => `<template>${h}</template>`],
  ["script", (h) => `<script type="text/plain">${h}</script>`],
  ["textarea", (h) => `<textarea>${h}</textarea>`],
]) {
  test(`${label} 内だけの video は実要素として数えず失敗する（#301, #308）`, async () => {
    await withTmpDir("check-hero-video-", async (tmp) => {
      writeDistHtml(tmp, "index.html", wrap(FULL_VIDEO_HTML));
      writeHeroAssets(tmp);
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /静止画フォールバックで出力されています/);
    });
  });
}

test("noscript 内だけの video は実要素として数えず失敗する（#334）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(tmp, "index.html", `<noscript>${FULL_VIDEO_HTML}</noscript>`);
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /静止画フォールバックで出力されています/);
  });
});

test("noscript の外に実 video があれば成功する（#334）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      `<noscript>x</noscript>${FULL_VIDEO_HTML}`
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0);
  });
});

test("未終端 noscript 内だけの video は実要素として数えず失敗する（#405）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(tmp, "index.html", `<noscript>${FULL_VIDEO_HTML}`);
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /静止画フォールバックで出力されています/);
  });
});

test("未終端 noscript の前に実 video があれば成功する（#405）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(tmp, "index.html", `${FULL_VIDEO_HTML}<noscript>x`);
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0);
  });
});

test("template や script の外にある実 video は検出して成功する（#301）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      `<template>x</template><script>var a = 1;</script><textarea>x</textarea>${FULL_VIDEO_HTML}`
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0);
  });
});

test("外部 origin を指す base 要素があれば、パスが正しくても失敗する（#364）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      `<base href="https://example.invalid/">${FULL_VIDEO_HTML}`
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /base 要素があります/);
  });
});

test("コメント内の base は実要素として数えず成功する（#364）", async () => {
  await withTmpDir("check-hero-video-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      `<!-- <base href="https://example.invalid/"> -->${FULL_VIDEO_HTML}`
    );
    writeHeroAssets(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0);
  });
});
