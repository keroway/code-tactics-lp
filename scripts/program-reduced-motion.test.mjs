import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

// src/components/ProgramSection.astro の <script is:inline> を抽出して Node VM で実行する。
// ブラウザは使わず、MediaQueryList と IntersectionObserver の通知をスタブで制御する。
const PROGRAM_SECTION = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "src",
  "components",
  "ProgramSection.astro"
);

const REDUCE_QUERY = "(prefers-reduced-motion: reduce)";

function loadInlineScript() {
  const source = readFileSync(PROGRAM_SECTION, "utf8");
  const match = source.match(/<script is:inline>([\s\S]*?)<\/script>/);
  assert.ok(match, "ProgramSection.astro に <script is:inline> が見つからない");
  return match[1];
}

function setupHarness({ reducedMotion = false, hasObserver = true } = {}) {
  const state = { listeners: 0, disconnected: 0 };
  let ioCallback;
  let changeHandler;
  let intervalActive = false;
  let intervalCallback = null;
  let intervalMs = null;

  // 実マークアップと同じく、左右 2 組 (index 0〜3 が 2 回) の行を用意する。
  const rows = [0, 1, 2, 3, 0, 1, 2, 3].map((i) => {
    const classes = new Set();
    return {
      // 実 DOM と同じく、持っていない属性には null を返す (#576)。
      getAttribute: (name) => (name === "data-rule-index" ? String(i) : null),
      classList: {
        toggle(name, on) {
          if (on) classes.add(name);
          else classes.delete(name);
        },
        remove(name) {
          classes.delete(name);
        },
        has(name) {
          return classes.has(name);
        },
      },
    };
  });

  const mediaQuery = {
    matches: reducedMotion,
    addEventListener(type, cb) {
      state.listeners++;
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

  // 実マークアップに対応する ID・セレクターにだけ要素を返す (#562)。
  const section = {
    querySelectorAll: (selector) =>
      selector === "[data-rule-index]" ? rows : [],
  };

  // 監視登録済みの対象にだけ交差通知を送る。
  function notify(entry) {
    assert.ok(observed.includes(section), "section が observe されていない");
    ioCallback([entry]);
  }

  // 停止/再生ボタンのスタブ。hidden と表示文言、click ハンドラを保持する。
  let clickHandler;
  const toggle = {
    hidden: true,
    textContent: "ルール強調を停止",
    addEventListener(type, cb) {
      state.listeners++;
      if (type === "click") clickHandler = cb;
    },
  };

  const elements = new Map([
    ["program", section],
    ["program-motion-toggle", toggle],
  ]);
  const document = {
    getElementById: (id) => elements.get(id) ?? null,
  };

  // 非対応環境では window とグローバルの両方からキー自体を省く (#577)。
  const observerGlobals = hasObserver
    ? { IntersectionObserver: FakeIntersectionObserver }
    : {};

  vm.runInNewContext(loadInlineScript(), {
    document,
    window: {
      matchMedia: (query) => {
        queries.push(query);
        return query === REDUCE_QUERY
          ? mediaQuery
          : { matches: false, addEventListener() {} };
      },
      ...observerGlobals,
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
    },
    ...observerGlobals,
    Array,
  });

  return {
    state,
    document,
    rows,
    section,
    queries,
    observed,
    intervalMs: () => intervalMs,
    // 登録された周期処理を 1 回分進める。停止中は呼べない。
    tick() {
      assert.ok(intervalCallback, "周期処理が登録されていない");
      intervalCallback();
    },
    // 強調中の行の位置 (rows 配列の添字) を返す
    activePositions: () =>
      rows.flatMap((el, pos) => (el.classList.has("is-active") ? [pos] : [])),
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

test("reduced-motion のクエリを問い合わせ、section を監視する (#529)", () => {
  const h = setupHarness();
  assert.deepEqual(h.queries, [REDUCE_QUERY]);
  assert.deepEqual(h.observed, [h.section]);
});

test("DOM スタブは未知の ID・セレクターに要素を返さない (#562)", () => {
  const { document, section, rows, toggle } = setupHarness();
  assert.equal(document.getElementById("program"), section);
  assert.equal(document.getElementById("program-motion-toggle"), toggle);
  assert.equal(document.getElementById("unknown"), null);
  assert.deepEqual(section.querySelectorAll("[data-rule-index]"), rows);
  assert.deepEqual(section.querySelectorAll("[data-unknown]"), []);
});

test("行のスタブは data-rule-index だけに番号を返す (#576)", () => {
  const { rows } = setupHarness();
  assert.deepEqual(
    rows.map((row) => row.getAttribute("data-rule-index")),
    ["0", "1", "2", "3", "0", "1", "2", "3"]
  );
  assert.deepEqual(
    rows.map((row) => row.getAttribute("data-unknown")),
    Array(rows.length).fill(null)
  );
});

test("読み込み時点で reduced-motion なら監視も強調もせず、ボタンを隠す (#552)", () => {
  const h = setupHarness({ reducedMotion: true });
  assert.deepEqual(h.observed, []);
  assert.equal(h.state.listeners, 0);
  assert.equal(h.isRunning(), false);
  assert.deepEqual(h.activePositions(), []);
  assert.equal(h.toggle.hidden, true);
});

test("IntersectionObserver がなければ強調を開始せず、ボタンを隠したままにする (#577)", () => {
  const h = setupHarness({ hasObserver: false });
  assert.deepEqual(h.observed, []);
  assert.equal(h.state.listeners, 0);
  assert.equal(h.isRunning(), false);
  assert.deepEqual(h.activePositions(), []);
  assert.equal(h.toggle.hidden, true);
});

test("通常設定で viewport に入るとハイライトを開始する", () => {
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

test("開始時に index 0 の左右 2 行が同時に強調される", () => {
  const h = setupHarness();
  h.enter();
  assert.equal(h.intervalMs(), 1600);
  assert.deepEqual(h.activePositions(), [0, 4]);
});

test("tick ごとに左右の同じ index が 0→3 と巡回し、一周して 0 へ戻る", () => {
  const h = setupHarness();
  h.enter();
  const seen = [h.activePositions()];
  for (let i = 0; i < 4; i++) {
    h.tick();
    seen.push(h.activePositions());
  }
  assert.deepEqual(seen, [
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
    [0, 4],
  ]);
});

test("viewport を出ると強調が消え、再入場で再開する", () => {
  const h = setupHarness();
  h.enter();
  h.tick();
  h.leave();
  assert.deepEqual(h.activePositions(), []);
  assert.equal(h.isRunning(), false);
  h.enter();
  assert.equal(h.isRunning(), true);
  assert.equal(h.activePositions().length, 2);
});

test("reduced-motion へ切り替わると強調が消える", () => {
  const h = setupHarness();
  h.enter();
  h.tick();
  h.toggleReduceMotion(true);
  assert.deepEqual(h.activePositions(), []);
});

test("通常設定では停止ボタンが表示される", () => {
  const h = setupHarness();
  assert.equal(h.toggle.hidden, false);
  assert.equal(h.toggle.textContent, "ルール強調を停止");
});

test("停止ボタンで強調が止まり、文言が再生に切り替わる", () => {
  const h = setupHarness();
  h.enter();
  h.tick();
  h.clickToggle();
  assert.equal(h.isRunning(), false);
  assert.deepEqual(h.activePositions(), []);
  assert.equal(h.toggle.textContent, "ルール強調を再生");
});

test("手動停止後は viewport 再入場でも再開しない", () => {
  const h = setupHarness();
  h.enter();
  h.clickToggle();
  h.leave();
  h.enter();
  assert.equal(h.isRunning(), false);
});

test("明示的な再開で画面内なら強調が再開する", () => {
  const h = setupHarness();
  h.enter();
  h.clickToggle();
  h.clickToggle();
  assert.equal(h.isRunning(), true);
  assert.equal(h.toggle.textContent, "ルール強調を停止");
  assert.equal(h.activePositions().length, 2);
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
