import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runScript, withTmpDir } from "./lib/spawn-script.mjs";

const SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  "check-sitemap.mjs"
);
const SITE_URL = "https://keroway.github.io/code-tactics-lp";

const VALID_INDEX_XML = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<sitemap><loc>${SITE_URL}/sitemap-0.xml</loc></sitemap>
</sitemapindex>`;

const VALID_SITEMAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><loc>${SITE_URL}/</loc></url>
<url><loc>${SITE_URL}/privacy/</loc></url>
</urlset>`;

const VALID_ROBOTS_TXT = `User-agent: *
Allow: /
Sitemap: ${SITE_URL}/sitemap-index.xml
`;

function setupFixture(tmp, overrides = {}) {
  mkdirSync(join(tmp, "dist"), { recursive: true });
  mkdirSync(join(tmp, "public"), { recursive: true });
  const {
    indexXml = VALID_INDEX_XML,
    sitemapXml = VALID_SITEMAP_XML,
    robotsTxt = VALID_ROBOTS_TXT,
    distRobotsTxt = VALID_ROBOTS_TXT,
    skipIndexXml = false,
    skipSitemapXml = false,
    skipRobotsTxt = false,
    skipDistRobotsTxt = false,
  } = overrides;
  if (!skipIndexXml) {
    writeFileSync(join(tmp, "dist", "sitemap-index.xml"), indexXml);
  }
  if (!skipSitemapXml) {
    writeFileSync(join(tmp, "dist", "sitemap-0.xml"), sitemapXml);
  }
  if (!skipRobotsTxt) {
    writeFileSync(join(tmp, "public", "robots.txt"), robotsTxt);
  }
  if (!skipDistRobotsTxt) {
    writeFileSync(join(tmp, "dist", "robots.txt"), distRobotsTxt);
  }
}

test("sitemap-index.xml が無ければ失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, { skipIndexXml: true });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /sitemap-index\.xml が見つかりません/);
  });
});

test("sitemap-0.xml が無ければ失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, { skipSitemapXml: true });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /sitemap-0\.xml が見つかりません/);
  });
});

test("robots.txt が無ければ失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, { skipRobotsTxt: true });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /public\/robots\.txt が見つかりません/);
  });
});

test("sitemap-index.xml の参照先が想定と違えば失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      indexXml: `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<sitemap><loc>${SITE_URL}/wrong.xml</loc></sitemap>
</sitemapindex>`,
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /参照する URL が想定と異なります/);
  });
});

test("sitemap-0.xml の収録URLが不足していれば失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><loc>${SITE_URL}/</loc></url>
</urlset>`,
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /不足: /);
  });
});

test("sitemap-0.xml に想定外URLが混ざっていれば失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><loc>${SITE_URL}/</loc></url>
<url><loc>${SITE_URL}/privacy/</loc></url>
<url><loc>${SITE_URL}/extra/</loc></url>
</urlset>`,
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /想定外: /);
  });
});

for (const [label, duplicate] of [
  ["同じ表記", `${SITE_URL}/`],
  ["文字参照で表記が違う", `${SITE_URL}&#47;`],
]) {
  test(`同じ URL の url 要素が重複（${label}）すれば失敗する（#489）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        sitemapXml: VALID_SITEMAP_XML.replace(
          "</urlset>",
          `<url><loc>${duplicate}</loc></url>\n</urlset>`
        ),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /重複: .*\/code-tactics-lp\/ \(2 件\)/);
    });
  });
}

test("1 個の url 要素に複数の loc を詰めた sitemap は失敗する（#433）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><loc>${SITE_URL}/</loc><loc>${SITE_URL}/privacy/</loc></url>
</urlset>`,
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /直接の子 <loc> が 2 個/);
  });
});

test("loc を持たない url 要素があれば失敗する（#433）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><loc>${SITE_URL}/</loc></url>
<url><loc>${SITE_URL}/privacy/</loc></url>
<url><lastmod>2026-01-01</lastmod></url>
</urlset>`,
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /直接の子 <loc> が 0 個/);
  });
});

test("sitemap-index.xml の 1 個の sitemap 要素に複数の loc があれば失敗する（#433）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      indexXml: `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<sitemap><loc>${SITE_URL}/sitemap-0.xml</loc><loc>${SITE_URL}/sitemap-1.xml</loc></sitemap>
</sitemapindex>`,
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /直接の子 <loc> が 2 個/);
  });
});

test("期待URLがすべて XML コメント内にあれば失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<!-- <url><loc>${SITE_URL}/</loc></url>
<url><loc>${SITE_URL}/privacy/</loc></url> -->
</urlset>`,
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /不足: /);
  });
});

test("想定外URLが XML コメント内にあるだけなら成功する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><loc>${SITE_URL}/</loc></url>
<url><loc>${SITE_URL}/privacy/</loc></url>
<!-- <url><loc>${SITE_URL}/extra/</loc></url> -->
</urlset>`,
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0);
  });
});

test("url 要素の外にある loc は収録URLとして数えない", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><loc>${SITE_URL}/</loc></url>
<loc>${SITE_URL}/privacy/</loc>
</urlset>`,
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /不足: /);
  });
});

test("sitemap-index.xml の参照先が XML コメント内だけなら失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      indexXml: `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<!-- <sitemap><loc>${SITE_URL}/sitemap-0.xml</loc></sitemap> -->
</sitemapindex>`,
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /参照する URL が想定と異なります/);
  });
});

test("sitemap-0.xml の閉じタグ </urlset> が欠落していれば失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace("</urlset>", ""),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /sitemap-0\.xml が正しい XML ではありません/);
  });
});

test("sitemap-0.xml のルート終了タグの後ろに文字列があれば失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, { sitemapXml: `${VALID_SITEMAP_XML}BROKEN` });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /sitemap-0\.xml が正しい XML ではありません/);
  });
});

test("sitemap-index.xml のルート開始タグの前に文字列があれば失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      indexXml: `BROKEN${VALID_INDEX_XML.replace(/^<\?xml[^>]*\?>\n/, "")}`,
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /sitemap-index\.xml が正しい XML ではありません/
    );
  });
});

test("ルート要素の後ろが空白だけなら成功する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    // XML 宣言の前の空白は不正（#437）。前置空白は宣言なしの文書で別に検査する。
    setupFixture(tmp, { sitemapXml: `${VALID_SITEMAP_XML}\n\n` });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

test("sitemap-index.xml の閉じタグが欠落していれば失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      indexXml: VALID_INDEX_XML.replace("</sitemapindex>", ""),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /sitemap-index\.xml が正しい XML ではありません/
    );
  });
});

test("sitemap-0.xml のタグ対応が崩れていれば失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        `<url><loc>${SITE_URL}/</loc></url>`,
        `<url><loc>${SITE_URL}/</url></loc>`
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /正しい XML ではありません/);
  });
});

test("sitemap-index.xml のルート名が sitemapindex でなければ失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      indexXml: VALID_INDEX_XML.replaceAll("sitemapindex", "wrong"),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /sitemap-index\.xml が正しい sitemap ではありません/
    );
  });
});

test("sitemap-0.xml のルート名が urlset でなければ失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replaceAll("urlset", "wrong"),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /sitemap-0\.xml が正しい sitemap ではありません/
    );
  });
});

test("sitemap-0.xml の namespace が標準でなければ失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        "http://www.sitemaps.org/schemas/sitemap/0.9",
        "http://example.com/ns"
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /namespace/);
  });
});

test("url 要素で namespace を変更していれば失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        `<url><loc>${SITE_URL}/</loc>`,
        `<url xmlns="urn:wrong"><loc>${SITE_URL}/</loc>`
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /namespace/);
  });
});

test("url 要素で namespace を解除していれば失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        `<url><loc>${SITE_URL}/privacy/</loc>`,
        `<url xmlns=""><loc>${SITE_URL}/privacy/</loc>`
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /namespace/);
  });
});

test("loc 要素で namespace を変更していれば失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      indexXml: VALID_INDEX_XML.replace("<loc>", '<loc xmlns="urn:wrong">'),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /namespace/);
  });
});

const DECOY = " xmlns='http://www.sitemaps.org/schemas/sitemap/0.9'";

for (const [label, sitemapXml] of [
  [
    "子要素",
    VALID_SITEMAP_XML.replace(
      "<url>",
      `<url note="${DECOY}" xmlns="urn:wrong">`
    ),
  ],
  [
    "ルート要素",
    VALID_SITEMAP_XML.replace("<urlset ", `<urlset note="${DECOY}" `).replace(
      'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      'xmlns="urn:wrong">'
    ),
  ],
]) {
  test(`${label}の別属性の値にある xmlns 表記は宣言とみなさない（#493）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, { sitemapXml });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /namespace/);
    });
  });
}

test("別属性の値に誤った xmlns 表記があっても正しい宣言は受理する（#493）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        "<urlset ",
        `<urlset note=" xmlns='urn:wrong'" `
      ).replace("<url>", `<url note=" xmlns='urn:wrong'">`),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

test("子要素で標準 namespace を再宣言しても成功する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        `<url><loc>${SITE_URL}/</loc>`,
        `<url xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><loc>${SITE_URL}/</loc>`
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

test("収録URLがすべて CDATA 内にあれば失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<![CDATA[<url><loc>${SITE_URL}/</loc></url>
<url><loc>${SITE_URL}/privacy/</loc></url>]]>
</urlset>`,
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /不足: /);
  });
});

test("sitemap-index.xml の参照先が CDATA 内だけなら失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      indexXml: `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<![CDATA[<sitemap><loc>${SITE_URL}/sitemap-0.xml</loc></sitemap>]]>
</sitemapindex>`,
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /参照する URL が想定と異なります/);
  });
});

test("収録ページの loc 末尾に CDATA が付いた想定外 URL は失敗する（#423）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        `<loc>${SITE_URL}/privacy/</loc>`,
        `<loc>${SITE_URL}/privacy/<![CDATA[missing]]></loc>`
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /想定外: /);
  });
});

test("sitemap-index.xml の loc 末尾に CDATA が付いた想定外 URL は失敗する（#423）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      indexXml: `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${SITE_URL}/sitemap-0.xml<![CDATA[.missing]]></loc></sitemap></sitemapindex>`,
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /参照する URL が想定と異なります/);
  });
});

for (const [label, cdata] of [
  ["コメント風", "<![CDATA[<!--unexpected-->]]>"],
  ["処理命令風", "<![CDATA[<?unexpected value?>]]>"],
]) {
  test(`収録ページの loc 末尾に ${label} の CDATA が付いた想定外 URL は失敗する（#425）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        sitemapXml: VALID_SITEMAP_XML.replace(
          `<loc>${SITE_URL}/</loc>`,
          `<loc>${SITE_URL}/${cdata}</loc>`
        ),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /想定外: /);
    });
  });

  test(`sitemap-index.xml の loc 末尾に ${label} の CDATA が付いた想定外 URL は失敗する（#425）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        indexXml: `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${SITE_URL}/sitemap-0.xml${cdata}</loc></sitemap></sitemapindex>`,
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /参照する URL が想定と異なります/);
    });
  });
}

test("loc 全体が CDATA でも URL が一致すれば成功する（#423）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        `<loc>${SITE_URL}/privacy/</loc>`,
        `<loc><![CDATA[${SITE_URL}/privacy/]]></loc>`
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

for (const [label, ref] of [
  ["十進", "&#47;"],
  ["十六進", "&#x2F;"],
]) {
  test(`sitemap-0.xml の loc 内の${label}文字参照は復号して比較する（#439）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        sitemapXml: VALID_SITEMAP_XML.replace(
          `<loc>${SITE_URL}/</loc>`,
          `<loc>${SITE_URL}${ref}</loc>`
        ),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 0, result.stderr);
    });
  });

  test(`sitemap-index.xml の loc 内の${label}文字参照は復号して比較する（#439）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        indexXml: VALID_INDEX_XML.replace(
          "/sitemap-0.xml</loc>",
          `${ref}sitemap-0.xml</loc>`
        ),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 0, result.stderr);
    });
  });
}

test("loc 内の文字参照を二重に復号しない（#439）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        `<loc>${SITE_URL}/</loc>`,
        `<loc>${SITE_URL}&amp;#47;</loc>`
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
  });
});

test("CDATA 内の文字参照風文字列は文字どおり扱う（#439）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        `<loc>${SITE_URL}/</loc>`,
        `<loc><![CDATA[${SITE_URL}&#47;]]></loc>`
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
  });
});

test("CDATA と文字参照を併用した loc も復号して比較する（#439）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        `<loc>${SITE_URL}/privacy/</loc>`,
        `<loc><![CDATA[${SITE_URL}]]>&#47;privacy&#x2F;</loc>`
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

test("robots.txt の Sitemap: 行が一致しなければ失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      robotsTxt: `User-agent: *\nAllow: /\nSitemap: ${SITE_URL}/wrong-index.xml\n`,
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /Sitemap: 行が sitemap-index\.xml の URL と一致しません/
    );
  });
});

test("dist/robots.txt が無ければ失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, { skipDistRobotsTxt: true });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /dist\/robots\.txt が見つかりません/);
  });
});

test("dist/robots.txt の Sitemap: 行が一致しなければ失敗する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      distRobotsTxt: `User-agent: *\nAllow: /\nSitemap: ${SITE_URL}/wrong-index.xml\n`,
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /dist\/robots\.txt の Sitemap: 行が sitemap-index\.xml の URL と一致しません/
    );
  });
});

const OBSOLETE_LINE = `Sitemap: ${SITE_URL}/obsolete.xml\n`;

for (const [position, txt] of [
  ["正常な行の後", `${VALID_ROBOTS_TXT}${OBSOLETE_LINE}`],
  ["正常な行の前", `${OBSOLETE_LINE}${VALID_ROBOTS_TXT}`],
]) {
  for (const [file, key] of [
    ["public/robots.txt", "robotsTxt"],
    ["dist/robots.txt", "distRobotsTxt"],
  ]) {
    test(`${file} にだけ別の Sitemap: 行が${position}にあれば失敗する（#586）`, async () => {
      await withTmpDir("check-sitemap-", async (tmp) => {
        setupFixture(tmp, { [key]: txt });
        const result = runScript(SCRIPT, { cwd: tmp });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /Sitemap: 行の参照先一覧が一致しません/);
        assert.match(result.stderr, /obsolete\.xml/);
      });
    });
  }
}

for (const [label, line] of [
  ["行頭が空白の", `  ${OBSOLETE_LINE}`],
  ["行頭がタブの", `\t${OBSOLETE_LINE}`],
  ["キーが小文字の", OBSOLETE_LINE.replace("Sitemap:", "sitemap:")],
]) {
  for (const [file, key] of [
    ["public/robots.txt", "robotsTxt"],
    ["dist/robots.txt", "distRobotsTxt"],
  ]) {
    test(`${file} にだけ${label} Sitemap: 行があれば失敗する（#627）`, async () => {
      await withTmpDir("check-sitemap-", async (tmp) => {
        setupFixture(tmp, { [key]: `${VALID_ROBOTS_TXT}${line}` });
        const result = runScript(SCRIPT, { cwd: tmp });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /Sitemap: 行の参照先一覧が一致しません/);
        assert.match(result.stderr, /obsolete\.xml/);
      });
    });
  }
}

test("両方の robots.txt の Sitemap: 行が順序違いの同じ一覧なら成功する（#586）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      robotsTxt: `${VALID_ROBOTS_TXT}${OBSOLETE_LINE}`,
      distRobotsTxt: `${OBSOLETE_LINE}${VALID_ROBOTS_TXT}`,
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

test("sitemap-0.xml のルート属性が重複していれば失敗する（#378）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        "<urlset ",
        '<urlset broken="1" broken="2" '
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /正しい XML ではありません.*重複/);
  });
});

test("sitemap-0.xml に未定義の実体参照があれば失敗する（#378）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        `<url><loc>${SITE_URL}/</loc>`,
        `<url><loc>${SITE_URL}/</loc><lastmod>&undefined;</lastmod>`
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /正しい XML ではありません.*実体参照/);
  });
});

test("定義済み実体・文字参照は許容する（#378）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        `<url><loc>${SITE_URL}/</loc>`,
        `<url><loc>${SITE_URL}/</loc><lastmod>a&amp;b&#38;&#x26;&lt;</lastmod>`
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0);
  });
});

for (const [label, attr] of [
  ["引用符なし属性", "broken=1"],
  ["値のない属性", "broken"],
  ["属性値内の小なり記号", 'broken="a<b"'],
]) {
  test(`sitemap-0.xml のルートに${label}があれば失敗する（#381）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        sitemapXml: VALID_SITEMAP_XML.replace("<urlset ", `<urlset ${attr} `),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /正しい XML ではありません.*属性/);
    });
  });
}

test("属性間に空白がなければ失敗する（#381）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
        '<urlset a="1"xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
  });
});

test("引用符付き属性と = 前後の空白は許容する（#381）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        "<urlset ",
        "<urlset a = '1' xmlns:xsi=\"x\" "
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0);
  });
});

for (const [label, tail] of [
  ["名前の後ろの文字列", "</urlset broken>"],
  ["自己終了スラッシュ", "</urlset/>"],
]) {
  test(`sitemap-0.xml のルート終了タグに${label}があれば失敗する（#383）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        sitemapXml: VALID_SITEMAP_XML.replace("</urlset>", tail),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /sitemap-0\.xml が正しい XML ではありません.*閉じタグ/
      );
    });
  });

  test(`sitemap-index.xml のルート終了タグに${label}があれば失敗する（#383）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        indexXml: VALID_INDEX_XML.replace(
          "</sitemapindex>",
          tail.replace("urlset", "sitemapindex")
        ),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /sitemap-index\.xml が正しい XML ではありません.*閉じタグ/
      );
    });
  });
}

test("終了タグの末尾空白は許容する（#383）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace("</urlset>", "</urlset \n>"),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

for (const ref of ["&#0;", "&#x110000;", "&#xD800;", "&#xFFFE;"]) {
  test(`XML の Char 範囲外の文字参照 ${ref} は失敗する（#385）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        sitemapXml: VALID_SITEMAP_XML.replace(
          `<url><loc>${SITE_URL}/</loc>`,
          `<url><loc>${SITE_URL}/</loc><lastmod>${ref}</lastmod>`
        ),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /正しい XML ではありません.*実体参照/);
    });
  });
}

test("不正な属性名は失敗する（#385）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        "<urlset ",
        '<urlset bad?name="x" '
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /正しい XML ではありません.*属性/);
  });
});

test("ルート開始タグの前の CDATA は失敗する（#385）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: `<![CDATA[garbage]]>${VALID_SITEMAP_XML}`,
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /正しい XML ではありません/);
  });
});

test("ルート終了タグの後ろの CDATA は失敗する（#385）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: `${VALID_SITEMAP_XML}<![CDATA[garbage]]>`,
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /正しい XML ではありません/);
  });
});

test("有効な文字参照・要素内 CDATA は許容する（#385）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        `<url><loc>${SITE_URL}/</loc>`,
        `<url><loc>${SITE_URL}/</loc><lastmod>&#9;&#xA;&#x10FFFF;<![CDATA[ok]]></lastmod>`
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

function withLastmod(body) {
  return VALID_SITEMAP_XML.replace(
    `<url><loc>${SITE_URL}/</loc>`,
    `<url><loc>${SITE_URL}/</loc><lastmod>${body}</lastmod>`
  );
}

test("生の NUL 文字を含む sitemap は失敗する（#393）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, { sitemapXml: withLastmod("\u0000") });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /正しい XML ではありません.*U\+0000/);
  });
});

test("CDATA 外の ]]> を含む sitemap は失敗する（#393）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, { sitemapXml: withLastmod("]]>") });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /正しい XML ではありません.*\]\]>/);
  });
});

test("空白・通常テキスト・CDATA 内の ]] は許容する（#393）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: withLastmod("\t\r\n text <![CDATA[a]]b]]>"),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

for (const [label, comment] of [
  ["コメント内の --", "<!-- bad -- comment -->"],
  ["--> 直前の -", "<!-- bad --->"],
]) {
  test(`不正なコメント（${label}）は失敗する（#403）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        indexXml: VALID_INDEX_XML.replace(
          "<sitemapindex",
          `${comment}<sitemapindex`
        ),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /正しい XML ではありません.*コメント/);
    });
  });
}

for (const [label, pi] of [
  ["空", "<??>"],
  ["target が数字始まり", "<?1a x?>"],
  ["文書先頭以外の xml 宣言", '<?xml version="1.0"?>'],
]) {
  test(`不正な処理命令（${label}）は失敗する（#403）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        indexXml: VALID_INDEX_XML.replace(
          "<sitemapindex",
          `${pi}<sitemapindex`
        ),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /正しい XML ではありません.*処理命令/);
    });
  });
}

for (const [label, decl] of [
  ["version 欠落", "<?xml?>"],
  ["standalone の不正値", '<?xml version="1.0" standalone="maybe"?>'],
  ["疑似属性の順序違反", '<?xml encoding="UTF-8" version="1.0"?>'],
]) {
  test(`不正な XML 宣言（${label}）は失敗する（#415）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        indexXml: VALID_INDEX_XML.replace(/^<\?xml[^>]*\?>/, decl),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /正しい XML ではありません.*XML 宣言/);
    });
  });
}

test("最小・standalone 付きの正しい XML 宣言は許容する（#415）", async () => {
  for (const decl of [
    '<?xml version="1.0"?>',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    "<?xml version='1.0' standalone='no'?>",
  ]) {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        indexXml: VALID_INDEX_XML.replace(/^<\?xml[^>]*\?>/, decl),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 0, result.stderr);
    });
  }
});

for (const [name, key, valid] of [
  ["sitemap-index.xml", "indexXml", VALID_INDEX_XML],
  ["sitemap-0.xml", "sitemapXml", VALID_SITEMAP_XML],
]) {
  test(`${name} の XML 宣言が UTF-16 なら失敗する（#610）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, { [key]: valid.replace("UTF-8", "UTF-16") });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.ok(result.stderr.startsWith(`${name} が`), result.stderr);
      assert.match(result.stderr, /encoding が UTF-16/);
    });
  });

  test(`${name} の XML 宣言の encoding は小文字の utf-8 でも省略でも成功する（#610）`, async () => {
    for (const xml of [
      valid.replace("UTF-8", "utf-8"),
      valid.replace(' encoding="UTF-8"', ""),
    ]) {
      await withTmpDir("check-sitemap-", async (tmp) => {
        setupFixture(tmp, { [key]: xml });
        const result = runScript(SCRIPT, { cwd: tmp });
        assert.equal(result.status, 0, result.stderr);
      });
    }
  });
}

for (const [label, prefix] of [
  ["半角空白", " "],
  ["改行", "\n"],
  ["コメント", "<!--before-->"],
]) {
  test(`XML 宣言の前の${label}は失敗する（#437）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, { indexXml: prefix + VALID_INDEX_XML });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /正しい XML ではありません.*XML 宣言の前/);
    });
  });
}

test("宣言を持たない文書の前後の空白・コメントは許容する（#437）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      indexXml: `\n<!--c-->\n${VALID_INDEX_XML.replace(/^<\?xml[^>]*\?>/, "")}\n`,
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

test("未宣言の namespace 接頭辞を持つ属性は失敗する（#403）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      indexXml: VALID_INDEX_XML.replace(
        "<sitemapindex ",
        '<sitemapindex missing:attr="value" '
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /正しい XML ではありません.*missing:attr/);
  });
});

test("未宣言の namespace 接頭辞を持つ要素は失敗する（#403）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: withLastmod("x").replace(
        "<lastmod>x</lastmod>",
        "<foo:lastmod>x</foo:lastmod>"
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /正しい XML ではありません.*foo:lastmod/);
  });
});

test("宣言済みの接頭辞・xml: 接頭辞・通常のコメントと処理命令は許容する（#403）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      indexXml: VALID_INDEX_XML.replace(
        "<sitemapindex ",
        '<!-- ok - comment --><?pi data?><sitemapindex xmlns:x="urn:x" x:a="1" xml:lang="ja" '
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

for (const [label, extra, pattern] of [
  ["xml 接頭辞の再束縛", 'xmlns:xml="urn:wrong"', /予約接頭辞 xml/],
  ["xmlns 接頭辞の宣言", 'xmlns:xmlns="urn:wrong"', /予約接頭辞 xmlns/],
  [
    "xml namespace の他接頭辞への束縛",
    'xmlns:a="http://www.w3.org/XML/1998/namespace"',
    /接頭辞 xml 以外/,
  ],
  [
    "展開名が同じ属性の重複",
    'xmlns:a="urn:same" xmlns:b="urn:same" a:id="1" b:id="2"',
    /展開名が同じ属性/,
  ],
]) {
  test(`${label}は失敗する（#408）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        sitemapXml: VALID_SITEMAP_XML.replace("<urlset ", `<urlset ${extra} `),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /正しい XML ではありません/);
      assert.match(result.stderr, pattern);
    });
  });
}

for (const [label, extra, pattern] of [
  ["空 URI の接頭辞付き宣言", 'xmlns:x=""', /空 URI にできません/],
  ["数字だけの接頭辞", 'xmlns:1="urn:example"', /接頭辞が不正です/],
  ["空の接頭辞", 'xmlns:="urn:example"', /接頭辞が不正です/],
  ["コロンを含む接頭辞", 'xmlns:a:b="urn:example"', /接頭辞が不正です/],
]) {
  test(`${label}は未使用でも失敗する（#590）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        sitemapXml: VALID_SITEMAP_XML.replace("<urlset ", `<urlset ${extra} `),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /正しい XML ではありません/);
      assert.match(result.stderr, pattern);
    });
  });
}

for (const [label, from, to, name] of [
  [
    "数字だけのローカル名の属性",
    "<urlset ",
    '<urlset xmlns:x="urn:x" x:1="a" ',
    "x:1",
  ],
  ["数字だけのローカル名の要素", "</urlset>", "<xml:1/></urlset>", "xml:1"],
  [
    "記号で始まるローカル名の属性",
    "<urlset ",
    '<urlset xmlns:x="urn:x" x:-a="a" ',
    "x:-a",
  ],
]) {
  test(`${label}は失敗する（#611）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        sitemapXml: VALID_SITEMAP_XML.replace(from, to),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, new RegExp(`${name} のローカル名が不正です`));
    });
  });
}

test("数字が先頭以外にあるローカル名は許容する（#611）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        "<urlset ",
        '<urlset xmlns:x="urn:x" x:a1="a" '
      ).replace("</urlset>", "<x:a1/></urlset>"),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

test("正常な接頭辞宣言と既定名前空間の解除は許容する（#590）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        "<urlset ",
        '<urlset xmlns:x="urn:example" '
      ).replace("</urlset>", '<x:extra xmlns=""/></urlset>'),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

test("異なる namespace の同名属性・xml 接頭辞の正規束縛は許容する（#408）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        "<urlset ",
        '<urlset xmlns:xml="http://www.w3.org/XML/1998/namespace" xmlns:a="urn:a" xmlns:b="urn:b" a:id="1" b:id="2" id="3" '
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

for (const [label, extra, pattern] of [
  [
    "十進文字参照で書いた同一 URI の展開名重複",
    'xmlns:a="urn:same" xmlns:b="urn:sam&#101;" a:id="1" b:id="2"',
    /展開名が同じ属性/,
  ],
  [
    "十六進文字参照で書いた同一 URI の展開名重複",
    'xmlns:a="urn:sam&#x65;" xmlns:b="urn:same" a:id="1" b:id="2"',
    /展開名が同じ属性/,
  ],
  [
    "文字参照で書いた xml namespace の他接頭辞への束縛",
    'xmlns:a="http://www.w3.org/XML/1998/namespac&#101;"',
    /接頭辞 xml 以外/,
  ],
]) {
  test(`${label}は失敗する（#494）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        sitemapXml: VALID_SITEMAP_XML.replace("<urlset ", `<urlset ${extra} `),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /正しい XML ではありません/);
      assert.match(result.stderr, pattern);
    });
  });
}

for (const [label, uri] of [
  ["復号しても異なる URI", "urn:sam&#102;"],
  ["二重には復号しない URI", "urn:sam&amp;#101;"],
]) {
  test(`${label}の同名属性は許容する（#494）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        sitemapXml: VALID_SITEMAP_XML.replace(
          "<urlset ",
          `<urlset xmlns:a="urn:same" xmlns:b="${uri}" a:id="1" b:id="2" `
        ),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 0, result.stderr);
    });
  });
}

for (const [label, search, replacement] of [
  ["開始タグ名内のコメント", "<loc>", "<lo<!-- comment -->c>"],
  ["開始タグ名内の処理命令", "<loc>", "<lo<?probe test?>c>"],
  ["属性値内のコメント", "/schemas", "/<!-- comment -->schemas"],
  ["終了タグ名内のコメント", "</loc>", "</lo<!-- comment -->c>"],
]) {
  test(`${label}は失敗する（#486）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        sitemapXml: VALID_SITEMAP_XML.replace(search, replacement),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /正しい XML ではありません/);
    });
  });
}

test("タグの直前のコメントと、> を含む属性値は許容する（#486）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        "<loc>",
        "<!-- ok --><loc>"
      ).replace("<urlset ", '<urlset a="x>y" '),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

for (const [label, body] of [
  [
    "別々の要素に分かれた実体参照",
    "&am</lastmod><changefreq>p;</changefreq><lastmod>",
  ],
  ["コメントで分断された実体参照", "&am<!-- c -->p;"],
  ["処理命令で分断された実体参照", "&am<?probe test?>p;"],
  ["CDATA で分断された文字参照", "&#<![CDATA[]]>41;"],
]) {
  test(`${label}は失敗する（#488）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, { sitemapXml: withLastmod(body) });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /正しい XML ではありません.*実体参照/);
    });
  });
}

for (const [label, body] of [
  ["別々の要素", "]]</lastmod><changefreq>></changefreq><lastmod>"],
  ["コメントの前後", "]]<!-- c -->>"],
  ["処理命令の前後", "]]<?probe test?>>"],
]) {
  test(`${label}に分かれた ]] と > は許容する（#488）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, { sitemapXml: withLastmod(body) });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 0, result.stderr);
    });
  });
}

for (const loc of ["<loc/>", "<loc />", "<loc></loc>"]) {
  for (const [file, key, xml, root, parent] of [
    ["sitemap-0.xml", "sitemapXml", VALID_SITEMAP_XML, "urlset", "url"],
    [
      "sitemap-index.xml",
      "indexXml",
      VALID_INDEX_XML,
      "sitemapindex",
      "sitemap",
    ],
  ]) {
    test(`${file} に ${loc} だけを持つ余分な ${parent} があれば失敗する（#492）`, async () => {
      await withTmpDir("check-sitemap-", async (tmp) => {
        setupFixture(tmp, {
          [key]: xml.replace(
            `</${root}>`,
            `<${parent}>${loc}</${parent}>\n</${root}>`
          ),
        });
        const result = runScript(SCRIPT, { cwd: tmp });
        assert.equal(result.status, 1);
      });
    });
  }
}

for (const [label, ref] of [
  ["十進", "&#48;"],
  ["十六進", "&#x30;"],
]) {
  for (const [file, key, xml] of [
    ["sitemap-0.xml", "sitemapXml", VALID_SITEMAP_XML],
    ["sitemap-index.xml", "indexXml", VALID_INDEX_XML],
  ]) {
    test(`${file} の既定 namespace を${label}文字参照で書いても成功する（#513）`, async () => {
      await withTmpDir("check-sitemap-", async (tmp) => {
        setupFixture(tmp, {
          [key]: xml.replace("/0.9", `/${ref}.9`),
        });
        const result = runScript(SCRIPT, { cwd: tmp });
        assert.equal(result.status, 0, result.stderr);
      });
    });
  }
}

test("子要素で標準 namespace を文字参照で再宣言しても成功する（#513）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        "<url>",
        '<url xmlns="http://www.sitemaps.org/schemas/sitemap/&#48;.9">'
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

for (const [label, uri] of [
  ["復号すると異なる URI", "http://www.sitemaps.org/schemas/sitemap/&#49;.9"],
  [
    "二重には復号しない URI",
    "http://www.sitemaps.org/schemas/sitemap/&amp;#48;.9",
  ],
]) {
  test(`既定 namespace が${label}なら失敗する（#513）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        sitemapXml: VALID_SITEMAP_XML.replace(
          "http://www.sitemaps.org/schemas/sitemap/0.9",
          uri
        ),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /標準 namespace .* の宣言がありません/);
    });
  });
}

const NS = "http://www.sitemaps.org/schemas/sitemap/0.9";

// ルート要素に接頭辞付きの namespace 宣言を足す。
const withPrefix = (xml, root, uri) =>
  xml.replace(`<${root} `, `<${root} xmlns:s="${uri}" `);

for (const [file, key, xml, root, parent] of [
  ["sitemap-0.xml", "sitemapXml", VALID_SITEMAP_XML, "urlset", "url"],
  ["sitemap-index.xml", "indexXml", VALID_INDEX_XML, "sitemapindex", "sitemap"],
]) {
  for (const [label, uri] of [
    ["", NS],
    ["（文字参照の宣言）", "http://www.sitemaps.org/schemas/sitemap/&#48;.9"],
  ]) {
    test(`${file} の 1 個の ${parent} に接頭辞付き loc が足されたら失敗する${label}（#556）`, async () => {
      await withTmpDir("check-sitemap-", async (tmp) => {
        setupFixture(tmp, {
          [key]: withPrefix(xml, root, uri).replace(
            "</loc>",
            `</loc><s:loc>${SITE_URL}/unexpected/</s:loc>`
          ),
        });
        const result = runScript(SCRIPT, { cwd: tmp });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /<loc> が 2 個です/);
      });
    });
  }

  test(`${file} の別 namespace の接頭辞付き loc は件数に含めない（#556）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        [key]: withPrefix(xml, root, "urn:other").replace(
          "</loc>",
          "</loc><s:loc>urn:ignored</s:loc>"
        ),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 0, result.stderr);
    });
  });

  test(`${file} の要素がすべて接頭辞付きの標準 namespace でも成功する（#556）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        [key]: xml
          .replace(`xmlns="${NS}"`, `xmlns:s="${NS}"`)
          .replace(/<(\/?)(urlset|sitemapindex|url|sitemap|loc)\b/g, "<$1s:$2"),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 0, result.stderr);
    });
  });
}

test("接頭辞付きの url 要素に隠れた想定外 URL は失敗する（#556）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: withPrefix(VALID_SITEMAP_XML, "urlset", NS).replace(
        "</urlset>",
        `<s:url><s:loc>${SITE_URL}/unexpected/</s:loc></s:url></urlset>`
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /想定外: .*\/unexpected\//);
  });
});

// XML の空白は SP / TAB / CR / LF だけ（XML 1.0 §2.3 の S）。JavaScript の `\s`
// が追加で受理する文字は、属性領域のどこにあっても整形式エラー（#585）。
for (const [label, separator] of [
  ["U+00A0", "\u00a0"],
  ["U+3000", "\u3000"],
]) {
  for (const [position, from, to] of [
    ["属性の前", "<urlset ", `<urlset${separator}`],
    ["= の前", "xmlns=", `xmlns${separator}=`],
    ["= の後", "xmlns=", `xmlns=${separator}`],
    ["開始タグの末尾", '0.9">', `0.9"${separator}>`],
  ]) {
    test(`${position}の区切りが ${label} なら失敗する（#585）`, async () => {
      await withTmpDir("check-sitemap-", async (tmp) => {
        setupFixture(tmp, {
          sitemapXml: VALID_SITEMAP_XML.replace(from, to),
        });
        const result = runScript(SCRIPT, { cwd: tmp });
        assert.equal(result.status, 1);
        assert.match(
          result.stderr,
          /sitemap-0\.xml が正しい XML ではありません/
        );
      });
    });
  }
}

test("属性の区切りがタブ・CR・LF なら成功する（#585）", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp, {
      sitemapXml: VALID_SITEMAP_XML.replace(
        /<urlset xmlns="([^"]*)">/,
        '<urlset\t\r\nxmlns\t=\r\n"$1"\t\r\n>'
      ),
    });
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0, result.stderr);
  });
});

// 属性の外の構文上の空白も XML の S だけ（#591）。
for (const [label, from, to, ok] of [
  ["終了タグの閉じ山括弧の前", "</urlset>", "</urlset?>", "</urlset \t\r\n>"],
  ["ルート終了タグの直後", "</urlset>", "</urlset>?", "</urlset> \t\r\n"],
  ["ルート開始タグの直前", "<urlset", "?<urlset", " \t\r\n<urlset"],
  ["XML 宣言の区切り", "<?xml ", "<?xml?", "<?xml \t\r\n"],
]) {
  for (const [char, separator] of [
    ["U+00A0", "\u00a0"],
    ["U+3000", "\u3000"],
  ]) {
    test(`${label}が ${char} なら失敗する（#591）`, async () => {
      await withTmpDir("check-sitemap-", async (tmp) => {
        setupFixture(tmp, {
          sitemapXml: VALID_SITEMAP_XML.replace(
            from,
            to.replace(/\?(?!xml)/, separator)
          ),
        });
        const result = runScript(SCRIPT, { cwd: tmp });
        assert.equal(result.status, 1);
        assert.match(
          result.stderr,
          /sitemap-0\.xml が正しい XML ではありません/
        );
      });
    });
  }

  test(`${label}が XML の空白なら成功する（#591）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        sitemapXml: VALID_SITEMAP_XML.replace(from, ok),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 0, result.stderr);
    });
  });
}

for (const [label, sitemapXml] of [
  ["XML 宣言あり", `\ufeff${VALID_SITEMAP_XML}`],
  [
    "XML 宣言なし",
    `\ufeff${VALID_SITEMAP_XML.replace(/^<\?xml[^>]*\?>\n/, "")}`,
  ],
]) {
  test(`文書先頭の BOM は成功する・${label}（#591）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, { sitemapXml });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 0, result.stderr);
    });
  });
}

// XML コメント内に任意のバイト列を差し込む（他は正常な文書）。
const withCommentBytes = (xml, bytes) =>
  Buffer.concat([
    Buffer.from(`${xml}\n<!--`),
    Buffer.from(bytes),
    Buffer.from("-->"),
  ]);

for (const [file, key, xml] of [
  ["sitemap-0.xml", "sitemapXml", VALID_SITEMAP_XML],
  ["sitemap-index.xml", "indexXml", VALID_INDEX_XML],
]) {
  test(`${file} に不正な UTF-8 バイトがあれば失敗する（#589）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, { [key]: withCommentBytes(xml, [0xff]) });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 1);
      assert.ok(
        result.stderr.includes(`${file} が正しい UTF-8 ではありません`),
        result.stderr
      );
    });
  });

  test(`${file} の正規に符号化された U+FFFD は成功する（#589）`, async () => {
    await withTmpDir("check-sitemap-", async (tmp) => {
      setupFixture(tmp, {
        [key]: withCommentBytes(xml, [0xef, 0xbf, 0xbd]),
      });
      const result = runScript(SCRIPT, { cwd: tmp });
      assert.equal(result.status, 0, result.stderr);
    });
  });
}

test("すべて整合していれば成功する", async () => {
  await withTmpDir("check-sitemap-", async (tmp) => {
    setupFixture(tmp);
    const result = runScript(SCRIPT, { cwd: tmp });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /OK/);
  });
});
