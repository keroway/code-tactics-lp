import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runScript, withTmpDir } from "./lib/spawn-script.mjs";

const SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  "check-repo-gate.mjs"
);
const REPO_LINK = '<a href="https://github.com/keroway/code-tactics">link</a>';

function writeDistHtml(tmp, name, content) {
  const full = join(tmp, "dist", name);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

test("dist/ に HTML が無ければ失敗する", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    mkdirSync(join(tmp, "dist"), { recursive: true });
    const result = runScript(SCRIPT, {
      cwd: tmp,
      unset: ["PUBLIC_REPO_PUBLIC"],
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /pnpm run build/);
  });
});

test("非公開想定なのに本体リンクが残っていれば失敗する", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(tmp, "index.html", REPO_LINK);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      unset: ["PUBLIC_REPO_PUBLIC"],
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /非公開の想定ですが/);
  });
});

test("非公開想定でリンクが無ければ成功する", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(tmp, "index.html", "<p>no link</p>");
    const result = runScript(SCRIPT, {
      cwd: tmp,
      unset: ["PUBLIC_REPO_PUBLIC"],
    });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /OK/);
  });
});

test("base href と相対リンクの組み合わせは本体リンク漏れを隠すため失敗する（#399）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(
      tmp,
      "404.html",
      '<base href="https://github.com/keroway/"><a href="code-tactics">GitHub</a>'
    );
    const result = runScript(SCRIPT, {
      cwd: tmp,
      unset: ["PUBLIC_REPO_PUBLIC"],
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /<base>/);
  });
});

test("コメント内の base は不活性領域として無視する（#399）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      '<!-- <base href="https://github.com/keroway/"> --><p>no link</p>'
    );
    const result = runScript(SCRIPT, {
      cwd: tmp,
      unset: ["PUBLIC_REPO_PUBLIC"],
    });
    assert.equal(result.status, 0);
  });
});

test("公開想定なのにリンクが無ければ失敗する", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(tmp, "index.html", "<p>no link</p>");
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /本体リポジトリへのリンクが 1 件もありません/);
  });
});

test("公開想定でリンクがあれば成功する", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(tmp, "index.html", REPO_LINK);
    writeDistHtml(tmp, "404.html", REPO_LINK);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /OK/);
  });
});

test("否定先読みは別リポジトリの URL を誤検出しない", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      '<a href="https://github.com/keroway/code-tactics-docs">unrelated</a>'
    );
    const result = runScript(SCRIPT, {
      cwd: tmp,
      unset: ["PUBLIC_REPO_PUBLIC"],
    });
    assert.equal(result.status, 0);
  });
});

const FOREIGN_LINK =
  '<a href="https://example.invalid/?next=https://github.com/keroway/code-tactics">x</a>';

test("非公開想定で別サイトのクエリ内の本体 URL は流出と見なさない（#271）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(tmp, "index.html", FOREIGN_LINK);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      unset: ["PUBLIC_REPO_PUBLIC"],
    });
    assert.equal(result.status, 0);
  });
});

test("公開想定で別サイトのクエリ内の本体 URL は本体リンクに数えない（#271）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(tmp, "index.html", FOREIGN_LINK);
    writeDistHtml(tmp, "404.html", REPO_LINK);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /次のページに本体リンクがありません[\s\S]*index\.html/
    );
  });
});

// 引用符なし属性・文字参照・単一引用符の表記ゆれ（#285）。
const NOTATION_VARIANTS = [
  ["引用符なし", "<a href=https://github.com/keroway/code-tactics>x</a>"],
  ["単一引用符", "<a href='https://github.com/keroway/code-tactics'>x</a>"],
  [
    "10 進文字参照",
    '<a href="https&#58;//github.com/keroway/code-tactics">x</a>',
  ],
  [
    "16 進文字参照",
    '<a href="https&#x3a;&#x2F;&#x2f;github.com/keroway/code-tactics">x</a>',
  ],
  [
    "名前付き文字参照",
    '<a href="https&colon;&sol;&sol;github.com/keroway/code-tactics">x</a>',
  ],
  [
    "引用符なしと文字参照の併用",
    "<a href=https&colon;//github.com/keroway/code-tactics>x</a>",
  ],
  // URL として解決すれば本体リポジトリになる表記（#295）。
  ["プロトコル相対", '<a href="//github.com/keroway/code-tactics">x</a>'],
  [
    "明示ポート 443",
    '<a href="https://github.com:443/keroway/code-tactics">x</a>',
  ],
];

for (const [label, link] of NOTATION_VARIANTS) {
  test(`非公開想定で本体リンクの表記ゆれ（${label}）も流出として検出する（#285）`, async () => {
    await withTmpDir("check-repo-gate-", async (tmp) => {
      writeDistHtml(tmp, "index.html", link);
      const result = runScript(SCRIPT, {
        cwd: tmp,
        unset: ["PUBLIC_REPO_PUBLIC"],
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /非公開の想定ですが/);
    });
  });

  test(`公開想定で本体リンクの表記ゆれ（${label}）も本体リンクに数える（#285）`, async () => {
    await withTmpDir("check-repo-gate-", async (tmp) => {
      writeDistHtml(tmp, "index.html", link);
      writeDistHtml(tmp, "404.html", link);
      const result = runScript(SCRIPT, {
        cwd: tmp,
        env: { PUBLIC_REPO_PUBLIC: "true" },
      });
      assert.equal(result.status, 0);
      assert.match(result.stdout, /OK/);
    });
  });
}

test("引用符なし・文字参照でも別リポジトリと別サイトのクエリは本体リンクに数えない（#285）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      [
        "<a href=https://github.com/keroway/code-tactics-docs>a</a>",
        '<a href="https&colon;//github.com/keroway/code-tactics2">b</a>',
        "<a href=https://example.invalid/?next=https://github.com/keroway/code-tactics>c</a>",
        '<a href="//github.com/keroway/code-tactics-docs">d</a>',
        '<a href="https://github.com:8443/other/code-tactics">e</a>',
        '<a href="//example.invalid/github.com/keroway/code-tactics">f</a>',
      ].join("\n")
    );
    const result = runScript(SCRIPT, {
      cwd: tmp,
      unset: ["PUBLIC_REPO_PUBLIC"],
    });
    assert.equal(result.status, 0);
  });
});

test("公開想定でコメント内の URL しかなければ失敗する（#231）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      "<!-- https://github.com/keroway/code-tactics -->"
    );
    writeDistHtml(tmp, "404.html", "<p>GitHub（準備中）</p>");
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /本体リポジトリへのリンクが 1 件もありません/);
  });
});

test("公開想定でプレーンテキストの URL しかなければ失敗する（#231）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(
      tmp,
      "index.html",
      "<p>https://github.com/keroway/code-tactics</p>"
    );
    writeDistHtml(tmp, "404.html", REPO_LINK);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /次のページに本体リンクがありません[\s\S]*index\.html/
    );
  });
});

test("公開想定で 404 ページだけリンクが欠落していれば失敗する（部分欠落, #231）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(tmp, "index.html", REPO_LINK);
    writeDistHtml(tmp, "404.html", "<p>GitHub（準備中）</p>");
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /次のページに本体リンクがありません[\s\S]*404\.html/
    );
  });
});

for (const [label, wrap] of [
  ["template", (h) => `<template>${h}</template>`],
  ["script", (h) => `<script type="text/plain">${h}</script>`],
  ["textarea", (h) => `<textarea>${h}</textarea>`],
  ["title", (h) => `<title>${h}</title>`],
  ["style", (h) => `<style>${h}</style>`],
  ["xmp", (h) => `<xmp>${h}</xmp>`],
  ["iframe", (h) => `<iframe>${h}</iframe>`],
  ["noembed", (h) => `<noembed>${h}</noembed>`],
  ["noframes", (h) => `<noframes>${h}</noframes>`],
  ["plaintext", (h) => `<plaintext>${h}`],
  [
    "入れ子の template",
    (h) => `<template><template>x</template>${h}</template>`,
  ],
]) {
  test(`公開想定で ${label} 内だけの本体リンクは数えず失敗する（#301）`, async () => {
    await withTmpDir("check-repo-gate-", async (tmp) => {
      writeDistHtml(tmp, "index.html", wrap(REPO_LINK));
      writeDistHtml(tmp, "404.html", wrap(REPO_LINK));
      const result = runScript(SCRIPT, {
        cwd: tmp,
        env: { PUBLIC_REPO_PUBLIC: "true" },
      });
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /本体リポジトリへのリンクが 1 件もありません/
      );
    });
  });

  test(`非公開想定で ${label} 内の本体リンクは流出と見なさない（#301）`, async () => {
    await withTmpDir("check-repo-gate-", async (tmp) => {
      writeDistHtml(tmp, "index.html", wrap(REPO_LINK));
      const result = runScript(SCRIPT, {
        cwd: tmp,
        unset: ["PUBLIC_REPO_PUBLIC"],
      });
      assert.equal(result.status, 0);
    });
  });
}

for (const name of [
  "template-widget",
  "script-x",
  "textarea-x",
  "title-x",
  "style-x",
  "xmp-x",
  "iframe-x",
  "noembed-x",
  "noframes-x",
  "plaintext-x",
]) {
  test(`公開想定で ${name} カスタム要素内の実リンクは通常要素として数える（#387）`, async () => {
    await withTmpDir("check-repo-gate-", async (tmp) => {
      const html = `<${name}>${REPO_LINK}</${name}>`;
      writeDistHtml(tmp, "index.html", html);
      writeDistHtml(tmp, "404.html", html);
      const result = runScript(SCRIPT, {
        cwd: tmp,
        env: { PUBLIC_REPO_PUBLIC: "true" },
      });
      assert.equal(result.status, 0, result.stderr);
    });
  });
}

test("公開想定で plaintext より前の実リンクは数えて成功する（#360）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    const html = `${REPO_LINK}<plaintext>x`;
    writeDistHtml(tmp, "index.html", html);
    writeDistHtml(tmp, "404.html", html);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 0);
  });
});

test("公開想定で未閉鎖 script 内だけの本体リンクは数えず失敗する（#389）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    const html = `<script>const unfinished = 1; ${REPO_LINK}`;
    writeDistHtml(tmp, "index.html", html);
    writeDistHtml(tmp, "404.html", html);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /本体リポジトリへのリンクが 1 件もありません/);
  });
});

test("公開想定で未閉鎖 script より前の実リンクは数えて成功する（#389）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    const html = `${REPO_LINK}<script>x`;
    writeDistHtml(tmp, "index.html", html);
    writeDistHtml(tmp, "404.html", html);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 0, result.stderr);
  });
});

for (const name of [
  "textarea",
  "title",
  "style",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
]) {
  test(`公開想定で未閉鎖 ${name} 内だけの本体リンクは数えず失敗する（#391）`, async () => {
    await withTmpDir("check-repo-gate-", async (tmp) => {
      const html = `<${name}>${REPO_LINK}`;
      writeDistHtml(tmp, "index.html", html);
      writeDistHtml(tmp, "404.html", html);
      const result = runScript(SCRIPT, {
        cwd: tmp,
        env: { PUBLIC_REPO_PUBLIC: "true" },
      });
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /本体リポジトリへのリンクが 1 件もありません/
      );
    });
  });

  test(`公開想定で未閉鎖 ${name} より前の実リンクは数えて成功する（#391）`, async () => {
    await withTmpDir("check-repo-gate-", async (tmp) => {
      const html = `${REPO_LINK}<${name}>x`;
      writeDistHtml(tmp, "index.html", html);
      writeDistHtml(tmp, "404.html", html);
      const result = runScript(SCRIPT, {
        cwd: tmp,
        env: { PUBLIC_REPO_PUBLIC: "true" },
      });
      assert.equal(result.status, 0, result.stderr);
    });
  });
}

test("公開想定で未終端コメント内だけの本体リンクは数えず失敗する（#395）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    const html = `<!-- unclosed comment ${REPO_LINK}`;
    writeDistHtml(tmp, "index.html", html);
    writeDistHtml(tmp, "404.html", html);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /本体リポジトリへのリンクが 1 件もありません/);
  });
});

test("公開想定で未終端コメントより前の実リンクは数えて成功する（#395）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    const html = `${REPO_LINK}<!-- unclosed`;
    writeDistHtml(tmp, "index.html", html);
    writeDistHtml(tmp, "404.html", html);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 0, result.stderr);
  });
});

test("公開想定で閉じたコメント後の実リンクは数えて成功する（#395）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    const html = `<!-- closed -->${REPO_LINK}`;
    writeDistHtml(tmp, "index.html", html);
    writeDistHtml(tmp, "404.html", html);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 0, result.stderr);
  });
});

test("公開想定で noscript 内だけの本体リンクは数えず失敗する（#334）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    const html = `<noscript>${REPO_LINK}</noscript>`;
    writeDistHtml(tmp, "index.html", html);
    writeDistHtml(tmp, "404.html", html);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /次のページに本体リンクがありません/);
  });
});

test("公開想定で noscript の外に本体リンクがあれば成功する（#334）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    const html = `<noscript>x</noscript>${REPO_LINK}`;
    writeDistHtml(tmp, "index.html", html);
    writeDistHtml(tmp, "404.html", html);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 0);
  });
});

test("公開想定で未終端 noscript 内だけの本体リンクは数えず失敗する（#405）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    const html = `<noscript>${REPO_LINK}`;
    writeDistHtml(tmp, "index.html", html);
    writeDistHtml(tmp, "404.html", html);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /次のページに本体リンクがありません/);
  });
});

test("公開想定で未終端 noscript の前に本体リンクがあれば成功する（#405）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    const html = `${REPO_LINK}<noscript>x`;
    writeDistHtml(tmp, "index.html", html);
    writeDistHtml(tmp, "404.html", html);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 0);
  });
});

test("非公開想定で未終端 noscript 内の本体リンクも流出として検出する（#405）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(tmp, "index.html", `<noscript>${REPO_LINK}`);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      unset: ["PUBLIC_REPO_PUBLIC"],
    });
    assert.equal(result.status, 1);
  });
});

test("非公開想定で noscript 内の本体リンクも流出として検出する（#334）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(tmp, "index.html", `<noscript>${REPO_LINK}</noscript>`);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      unset: ["PUBLIC_REPO_PUBLIC"],
    });
    assert.equal(result.status, 1);
  });
});

const REPO_URL = "https://github.com/keroway/code-tactics";

// title 属性値内の疑似 href は本体リンクではない（#314）。
for (const [label, anchor] of [
  ["空白", `<a title=" href=${REPO_URL} ">x</a>`],
  ["等号付き", `<a title="href=${REPO_URL}">x</a>`],
  ["単一引用符", `<a title='x href="${REPO_URL}"'>x</a>`],
]) {
  test(`公開想定で属性値内の疑似 href（${label}）は数えず失敗する（#314）`, async () => {
    await withTmpDir("check-repo-gate-", async (tmp) => {
      writeDistHtml(tmp, "index.html", anchor);
      writeDistHtml(tmp, "404.html", anchor);
      const result = runScript(SCRIPT, {
        cwd: tmp,
        env: { PUBLIC_REPO_PUBLIC: "true" },
      });
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /本体リポジトリへのリンクが 1 件もありません/
      );
    });
  });

  test(`非公開想定で属性値内の疑似 href（${label}）は流出と見なさない（#314）`, async () => {
    await withTmpDir("check-repo-gate-", async (tmp) => {
      writeDistHtml(tmp, "index.html", anchor);
      const result = runScript(SCRIPT, {
        cwd: tmp,
        unset: ["PUBLIC_REPO_PUBLIC"],
      });
      assert.equal(result.status, 0);
    });
  });
}

// 引用符内の > でタグ抽出を打ち切らず、後ろの実 href を拾う（#314）。
const QUOTED_GT_ANCHOR = `<a title="a>b" href="${REPO_URL}">x</a>`;

test("公開想定で引用符内の > の後ろにある実 href も数える（#314）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(tmp, "index.html", QUOTED_GT_ANCHOR);
    writeDistHtml(tmp, "404.html", QUOTED_GT_ANCHOR);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 0);
  });
});

test("非公開想定で引用符内の > の後ろにある実 href も流出として検出する（#314）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(tmp, "index.html", QUOTED_GT_ANCHOR);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      unset: ["PUBLIC_REPO_PUBLIC"],
    });
    assert.equal(result.status, 1);
  });
});

// 属性値内の疑似 <template> を template 要素と誤認せず、後ろの実リンクを残す（#316）。
const QUOTED_TEMPLATE_ATTR = `<div data-example="<template>">${REPO_LINK}</div>`;

test("非公開想定で属性値内の <template> の後ろにある実リンクも流出として検出する（#316）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(tmp, "index.html", QUOTED_TEMPLATE_ATTR);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      unset: ["PUBLIC_REPO_PUBLIC"],
    });
    assert.equal(result.status, 1);
  });
});

test("公開想定で属性値内の <template> の後ろにある実リンクも数える（#316）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(tmp, "index.html", QUOTED_TEMPLATE_ATTR);
    writeDistHtml(tmp, "404.html", QUOTED_TEMPLATE_ATTR);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 0);
  });
});

// 別要素の属性値に埋まった疑似 <a> を実リンクと誤認しない（#322）。
const FAKE_ANCHOR_IN_ATTR = `<div title="<a href=${REPO_URL}>">plain text</div>`;

test("公開想定で別要素の属性値内の疑似リンクは数えず失敗する（#322）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(tmp, "index.html", FAKE_ANCHOR_IN_ATTR);
    writeDistHtml(tmp, "404.html", FAKE_ANCHOR_IN_ATTR);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 1);
  });
});

test("非公開想定で別要素の属性値内の疑似リンクは流出と見なさない（#322）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    writeDistHtml(tmp, "index.html", FAKE_ANCHOR_IN_ATTR);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      unset: ["PUBLIC_REPO_PUBLIC"],
    });
    assert.equal(result.status, 0);
  });
});

test("別要素の属性値内に疑似リンクがあっても後ろの実リンクは数える（#322）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    const html = `${FAKE_ANCHOR_IN_ATTR}${REPO_LINK}`;
    writeDistHtml(tmp, "index.html", html);
    writeDistHtml(tmp, "404.html", html);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 0);
  });
});

// URL パーサが前後から除くのは C0 制御文字と半角スペースだけ。U+00A0 は残り、
// 相対 URL として LP 内に解決される（#617）。
for (const [label, prefix, status] of [
  ["生の U+00A0", "\u00a0", 1],
  ["文字参照 &#160; の U+00A0", "&#160;", 1],
  ["半角スペース", " ", 0],
]) {
  test(`公開想定で href 先頭が${label}なら終了コードは ${status}（#617）`, async () => {
    await withTmpDir("check-repo-gate-", async (tmp) => {
      const html = `<a href="${prefix}https://github.com/keroway/code-tactics">x</a>`;
      writeDistHtml(tmp, "index.html", html);
      writeDistHtml(tmp, "404.html", html);
      const result = runScript(SCRIPT, {
        cwd: tmp,
        env: { PUBLIC_REPO_PUBLIC: "true" },
      });
      assert.equal(result.status, status);
    });
  });
}

// pathname に `%` が残る名前は別のパス。末尾と `/` 以外は本体リンクではない（#621）。
for (const [suffix, isRepo] of [
  ["", true],
  ["/", true],
  ["/issues", true],
  ["?tab=readme", true],
  ["#readme", true],
  ["-lp", false],
  ["%2Dlp", false],
  ["%20copy", false],
  ["\u00a0", false],
]) {
  for (const [mode, options, status] of [
    ["公開", { env: { PUBLIC_REPO_PUBLIC: "true" } }, isRepo ? 0 : 1],
    ["非公開", { unset: ["PUBLIC_REPO_PUBLIC"] }, isRepo ? 1 : 0],
  ]) {
    test(`${mode}想定で本体 URL の末尾が ${JSON.stringify(suffix)} なら終了コードは ${status}（#621）`, async () => {
      await withTmpDir("check-repo-gate-", async (tmp) => {
        const html = `<a href="https://github.com/keroway/code-tactics${suffix}">x</a>`;
        writeDistHtml(tmp, "index.html", html);
        writeDistHtml(tmp, "404.html", html);
        const result = runScript(SCRIPT, { cwd: tmp, ...options });
        assert.equal(result.status, status, result.stderr);
      });
    });
  }
}

// `&hyphen;` は ASCII の `-` ではなく U+2010。数値参照と同じく別のパスになる（#628）。
for (const [label, hyphen, isRepo] of [
  ["&hyphen;", "&hyphen;", false],
  ["&#8208;", "&#8208;", false],
  ["ASCII の &#45;", "&#45;", true],
]) {
  for (const [mode, options, status] of [
    ["公開", { env: { PUBLIC_REPO_PUBLIC: "true" } }, isRepo ? 0 : 1],
    ["非公開", { unset: ["PUBLIC_REPO_PUBLIC"] }, isRepo ? 1 : 0],
  ]) {
    test(`${mode}想定で本体 URL のハイフンが ${label} なら終了コードは ${status}（#628）`, async () => {
      await withTmpDir("check-repo-gate-", async (tmp) => {
        const html = `<a href="https://github.com/keroway/code${hyphen}tactics">x</a>`;
        writeDistHtml(tmp, "index.html", html);
        writeDistHtml(tmp, "404.html", html);
        const result = runScript(SCRIPT, { cwd: tmp, ...options });
        assert.equal(result.status, status, result.stderr);
      });
    });
  }
}

test("template や script の外にある実リンクは数える（#301）", async () => {
  await withTmpDir("check-repo-gate-", async (tmp) => {
    const html = `<template>x</template>${REPO_LINK}<script>var a = 1;</script>`;
    writeDistHtml(tmp, "index.html", html);
    writeDistHtml(tmp, "404.html", html);
    const result = runScript(SCRIPT, {
      cwd: tmp,
      env: { PUBLIC_REPO_PUBLIC: "true" },
    });
    assert.equal(result.status, 0);
  });
});
