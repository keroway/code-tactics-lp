import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

// src/components/HowItWorksSection.astro の <script is:inline> を抽出して Node VM で実行する。
// ブラウザは使わず、MediaQueryList と IntersectionObserver の通知をスタブで制御する。
const HOW_IT_WORKS_SECTION = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "src",
  "components",
  "HowItWorksSection.astro"
);

const REDUCE_QUERY = "(prefers-reduced-motion: reduce)";

function loadInlineScript() {
  const source = readFileSync(HOW_IT_WORKS_SECTION, "utf8");
  const match = source.match(/<script is:inline>([\s\S]*?)<\/script>/);
  assert.ok(
    match,
    "HowItWorksSection.astro に <script is:inline> が見つからない"
  );
  return match[1];
}

// HTML に静的出力される行 (frontmatter の logLines)。
function loadStaticLines() {
  const source = readFileSync(HOW_IT_WORKS_SECTION, "utf8");
  const match = source.match(/const logLines = (\[[\s\S]*?\]);/);
  assert.ok(match, "HowItWorksSection.astro に logLines が見つからない");
  return Array.from(vm.runInNewContext(match[1]), (text) => `> ${text}`);
}

function makeContainer() {
  const children = loadStaticLines().map((textContent) => ({ textContent }));
  const cursor = { isCursor: true };
  children.push(cursor);
  const attrs = {};
  return {
    attrs,
    setAttribute(name, value) {
      attrs[name] = value;
    },
    // 実マークアップに対応するセレクターにだけ要素を返す (#562)。
    querySelector: (selector) =>
      selector === ".log-stream-cursor" ? cursor : null,
    querySelectorAll: (selector) =>
      selector === "p" ? children.filter((el) => !el.isCursor) : [],
    // 実 DOM と同じく ref の直前へ挿入する (カーソルは常に末尾に残る)。
    insertBefore(row, ref) {
      const i = children.indexOf(ref);
      children.splice(i < 0 ? children.length : i, 0, row);
    },
    get children() {
      return children;
    },
    get firstElementChild() {
      return children[0];
    },
    removeChild(el) {
      const i = children.indexOf(el);
      if (i >= 0) children.splice(i, 1);
    },
  };
}

function setupHarness({ reducedMotion = false, hasObserver = true } = {}) {
  const state = { disconnected: 0 };
  let ioCallback;
  let changeHandler;
  let intervalActive = false;
  let intervalCallback = null;
  let intervalMs = null;

  const container = makeContainer();

  // 停止/再生ボタンのスタブ。hidden と表示文言、click ハンドラを保持する。
  let clickHandler;
  const toggle = {
    hidden: true,
    textContent: "擬似ログを停止",
    addEventListener(type, cb) {
      if (type === "click") clickHandler = cb;
    },
  };

  const mediaQuery = {
    matches: reducedMotion,
    addEventListener(type, cb) {
      if (type === "change") changeHandler = cb;
    },
  };

  // 問い合わせ文字列と observe の対象を記録する (#529)。
  const queries = [];
  const observed = [];

  class FakeIntersectionObserver {
    constructor(cb) {
      ioCallback = cb;
    }
    observe(target) {
      observed.push(target);
    }
    disconnect() {
      state.disconnected++;
    }
  }

  // 監視登録済みの対象にだけ交差通知を送る。
  function notify(entry) {
    assert.ok(
      observed.includes(container),
      "container が observe されていない"
    );
    ioCallback([entry]);
  }

  const elements = new Map([
    ["log-stream", container],
    ["log-stream-toggle", toggle],
  ]);
  const document = {
    getElementById: (id) => elements.get(id) ?? null,
    createElement: () => {
      const classes = new Set();
      return {
        className: "",
        textContent: "",
        classList: {
          add(name) {
            classes.add(name);
          },
          has(name) {
            return classes.has(name);
          },
        },
      };
    },
  };

  vm.runInNewContext(loadInlineScript(), {
    document,
    window: {
      matchMedia: (query) => {
        queries.push(query);
        return query === REDUCE_QUERY
          ? mediaQuery
          : { matches: false, addEventListener() {} };
      },
      ...(hasObserver
        ? { IntersectionObserver: FakeIntersectionObserver }
        : {}),
      setInterval(cb, ms) {
        intervalActive = true;
        intervalCallback = cb;
        intervalMs = ms;
        return 1;
      },
      clearInterval() {
        intervalActive = false;
        intervalCallback = null;
      },
      requestAnimationFrame(cb) {
        cb();
      },
    },
    IntersectionObserver: FakeIntersectionObserver,
    requestAnimationFrame(cb) {
      cb();
    },
  });

  return {
    state,
    container,
    queries,
    observed,
    document,
    cursor: container.querySelector(".log-stream-cursor"),
    intervalMs: () => intervalMs,
    // 登録された周期処理を 1 回分進める。停止中は呼べない。
    tick() {
      assert.ok(intervalCallback, "周期処理が登録されていない");
      intervalCallback();
    },
    // カーソルを除いたログ行のテキスト (DOM 順)
    lines: () =>
      container.children
        .filter((el) => !el.isCursor)
        .map((el) => el.textContent),
    isRunning: () => intervalActive,
    toggle,
    clickToggle() {
      assert.ok(clickHandler, "click リスナーが登録されていない");
      clickHandler();
    },
    enter() {
      notify({ isIntersecting: true });
    },
    leave() {
      notify({ isIntersecting: false });
    },
    toggleReduceMotion(matches) {
      mediaQuery.matches = matches;
      assert.ok(changeHandler, "change リスナーが登録されていない");
      changeHandler({ matches });
    },
  };
}

test("reduced-motion のクエリを問い合わせ、container を監視する (#529)", () => {
  const h = setupHarness();
  assert.deepEqual(h.queries, [REDUCE_QUERY]);
  assert.deepEqual(h.observed, [h.container]);
});

test("DOM スタブは未知の ID・セレクターに要素を返さない (#562)", () => {
  const { document, container, cursor, toggle } = setupHarness({
    reducedMotion: true,
  });
  assert.equal(document.getElementById("log-stream"), container);
  assert.equal(document.getElementById("log-stream-toggle"), toggle);
  assert.equal(document.getElementById("unknown"), null);
  assert.equal(container.querySelector(".log-stream-cursor"), cursor);
  assert.equal(container.querySelector(".unknown"), null);
  assert.equal(container.querySelectorAll("p").length, 8);
  assert.deepEqual(container.querySelectorAll("li"), []);
});

test("script 未実行の HTML でも擬似ログ欄に全行が出力される (#542)", () => {
  const source = readFileSync(HOW_IT_WORKS_SECTION, "utf8");
  const box = source.match(/<div\s+id="log-stream"[^>]*>([\s\S]*?)<\/div>/);
  assert.ok(box, "#log-stream が見つからない");
  // 整形で `<p>` が括弧付きの複数行になっても同じ出力なので、両方を許容する (#580)
  assert.match(
    box[1],
    /\{logLines\.map\(\(text\) =>\s*\(?\s*<p>\{`> \$\{text\}`\}<\/p>\s*\)?\s*\)\}/
  );
  assert.equal(loadStaticLines().length, 8);
});

test("演出を有効化しない場合は静的な全行を重複なく残す (#542)", () => {
  for (const options of [{ reducedMotion: true }, { hasObserver: false }]) {
    const h = setupHarness(options);
    assert.deepEqual(h.lines(), loadStaticLines());
  }
});

test("演出を有効化すると静的な行を取り除いてから流し直す (#542)", () => {
  const h = setupHarness();
  assert.deepEqual(h.lines(), []);
});

test("通常設定で viewport に入るとストリームを開始する", () => {
  const h = setupHarness();
  h.enter();
  assert.equal(h.isRunning(), true);
});

test("再生中に reduced-motion へ切り替わると停止する", () => {
  const h = setupHarness();
  h.enter();
  h.toggleReduceMotion(true);
  assert.equal(h.isRunning(), false);
  assert.equal(h.state.disconnected, 1);
});

test("reduced-motion へ切り替わった後は viewport 再入場でも再開しない", () => {
  const h = setupHarness();
  h.enter();
  h.toggleReduceMotion(true);
  h.leave();
  h.enter();
  assert.equal(h.isRunning(), false);
});

test("開始時に 1 行出力し、tick ごとに順にログが追記されカーソルは末尾に残る", () => {
  const h = setupHarness();
  h.enter();
  assert.equal(h.intervalMs(), 1400);
  assert.deepEqual(h.lines(), [
    "> tick 119  cpu-tank  eval attack-when-ready -> false",
  ]);
  h.tick();
  h.tick();
  assert.deepEqual(h.lines(), [
    "> tick 119  cpu-tank  eval attack-when-ready -> false",
    "> tick 119  cpu-tank  eval approach-detected-enemy -> true",
    "> tick 119  cpu-tank  action move_to(nearest_enemy)",
  ]);
  assert.equal(h.container.children.at(-1), h.cursor);
  const last = h.container.children.at(-2);
  assert.equal(last.className, "log-stream-line");
  assert.equal(last.classList.has("is-visible"), true);
});

test("ログは最大 6 行に間引かれ、古い行から消えてカーソルを保持し、末尾後は先頭へ循環する", () => {
  const h = setupHarness();
  h.enter();
  for (let i = 0; i < 7; i++) h.tick(); // 計 8 行 = 1 周
  assert.equal(h.lines().length, 6);
  assert.equal(h.container.children.length, 7);
  assert.equal(h.container.children.at(-1), h.cursor);
  assert.equal(
    h.lines()[0],
    "> tick 119  cpu-tank  action move_to(nearest_enemy)"
  );
  assert.equal(h.lines().at(-1), "> tick 119  player-tank  moved");
  h.tick(); // 9 行目は先頭の行へ戻る
  assert.equal(
    h.lines().at(-1),
    "> tick 119  cpu-tank  eval attack-when-ready -> false"
  );
  assert.equal(h.lines().length, 6);
});

test("viewport を出ると周期処理が解除され追記が止まる", () => {
  const h = setupHarness();
  h.enter();
  h.tick();
  h.leave();
  assert.equal(h.isRunning(), false);
  assert.throws(() => h.tick(), /周期処理が登録されていない/);
  assert.equal(h.lines().length, 2);
});

test("通常設定では停止ボタンが表示される", () => {
  const h = setupHarness();
  assert.equal(h.toggle.hidden, false);
  assert.equal(h.toggle.textContent, "擬似ログを停止");
});

test("停止ボタンで追記が止まり、表示済みログは残り、文言が再生に切り替わる", () => {
  const h = setupHarness();
  h.enter();
  h.tick();
  h.clickToggle();
  assert.equal(h.isRunning(), false);
  assert.equal(h.lines().length, 2);
  assert.equal(h.toggle.textContent, "擬似ログを再生");
});

test("手動停止でコンテナに data-paused=true が付き、再開で false に戻る (カーソル点滅の CSS 連動, #419)", () => {
  const h = setupHarness();
  h.enter();
  h.clickToggle();
  assert.equal(h.container.attrs["data-paused"], "true");
  h.clickToggle();
  assert.equal(h.container.attrs["data-paused"], "false");
});

test("global.css が data-paused 中のカーソル点滅を止める規則を持つ (#419)", () => {
  const css = readFileSync(
    join(dirname(HOW_IT_WORKS_SECTION), "..", "styles", "global.css"),
    "utf8"
  );
  assert.match(
    css,
    /#log-stream\[data-paused="true"\]\s+\.log-stream-cursor\s*\{[^}]*animation:\s*none/
  );
});

test("擬似ログの高さは行数と行の長さに依存しない指定になっている (#537)", () => {
  const css = readFileSync(
    join(dirname(HOW_IT_WORKS_SECTION), "..", "styles", "global.css"),
    "utf8"
  );
  // ログ 6 行 + カーソル = 7 行 (+ p-3 の上下余白と枠線) を最初から確保する。
  // 静的表示 (8 行) を切らないよう height ではなく min-height にする。
  assert.match(
    css,
    /#log-stream\s*\{\s*min-height:\s*calc\(7lh \+ 1\.5rem \+ 2px\);\s*\}/
  );
  // 追記する行は折り返さない。静的表示の行にはこのクラスが付かず、折り返したまま。
  assert.match(
    css,
    /\.log-stream-line\s*\{\s*overflow:\s*hidden;\s*text-overflow:\s*ellipsis;\s*white-space:\s*nowrap;\s*\}/
  );
  // nowrap の行が狭い画面の grid 列を押し広げないようにする。
  const source = readFileSync(HOW_IT_WORKS_SECTION, "utf8");
  assert.match(source, /class="[^"]*\bgrid-cols-1\b[^"]*\blg:grid-cols-2\b/);
});

test("HTML 初期状態はカーソル点滅停止 (data-paused=true)、有効化時に false になる (#427)", () => {
  const source = readFileSync(HOW_IT_WORKS_SECTION, "utf8");
  assert.match(source, /id="log-stream"[^>]*data-paused="true"/);
  const h = setupHarness();
  assert.equal(h.container.attrs["data-paused"], "false");
});

test("reduced-motion へ切り替わるとカーソル点滅も停止し、通常に戻っても停止のまま (#427)", () => {
  const h = setupHarness();
  h.enter();
  h.toggleReduceMotion(true);
  assert.equal(h.container.attrs["data-paused"], "true");
  assert.equal(h.toggle.hidden, true);
  h.toggleReduceMotion(false);
  assert.equal(h.container.attrs["data-paused"], "true");
});

test("reduced-motion への切り替えで初回表示の前後とも静的な全行に戻り、再入場しても変わらない (#551)", () => {
  const cases = {
    初回表示前: () => {},
    再生開始直後: (h) => h.enter(),
    手動停止後: (h) => {
      h.enter();
      h.clickToggle();
    },
  };
  for (const [name, arrange] of Object.entries(cases)) {
    const h = setupHarness();
    arrange(h);
    h.toggleReduceMotion(true);
    assert.deepEqual(h.lines(), loadStaticLines(), name);
    assert.equal(h.container.children.at(-1), h.cursor, name);
    h.leave();
    h.enter();
    h.toggleReduceMotion(false);
    h.toggleReduceMotion(true);
    assert.equal(h.isRunning(), false, name);
    assert.deepEqual(h.lines(), loadStaticLines(), name);
  }
});

test("手動停止後は viewport 再入場でも再開しない", () => {
  const h = setupHarness();
  h.enter();
  h.clickToggle();
  h.leave();
  h.enter();
  assert.equal(h.isRunning(), false);
});

test("明示的な再開で画面内なら追記が再開する", () => {
  const h = setupHarness();
  h.enter();
  h.clickToggle();
  h.clickToggle();
  assert.equal(h.isRunning(), true);
  assert.equal(h.toggle.textContent, "擬似ログを停止");
});

test("画面外で再開操作をしても開始せず、再入場で開始する", () => {
  const h = setupHarness();
  h.enter();
  h.clickToggle();
  h.leave();
  h.clickToggle();
  assert.equal(h.isRunning(), false);
  h.enter();
  assert.equal(h.isRunning(), true);
});

test("reduced-motion へ切り替わるとボタンが隠れ、再開操作でも動かない", () => {
  const h = setupHarness();
  h.enter();
  h.clickToggle();
  h.toggleReduceMotion(true);
  assert.equal(h.toggle.hidden, true);
  h.clickToggle();
  assert.equal(h.isRunning(), false);
});
