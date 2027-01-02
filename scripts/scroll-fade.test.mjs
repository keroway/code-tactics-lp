import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

// src/components/ScrollFadeScript.astro の <script is:inline> を抽出して Node VM で実行する。
// 「IntersectionObserver 非対応なら js-fade を付けない (本文は常に可視)」を固定する (#634)。
const SCROLL_FADE_SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "src",
  "components",
  "ScrollFadeScript.astro"
);

function loadInlineScript() {
  const source = readFileSync(SCROLL_FADE_SCRIPT, "utf8");
  const match = source.match(/<script is:inline>([\s\S]*?)<\/script>/);
  assert.ok(
    match,
    "ScrollFadeScript.astro に <script is:inline> が見つからない"
  );
  return match[1];
}

function createClassList() {
  const classes = new Set();
  return {
    add: (name) => classes.add(name),
    has: (name) => classes.has(name),
  };
}

function setupHarness({ hasObserver = true, readyState = "complete" } = {}) {
  const root = { classList: createClassList() };
  const sections = [
    { classList: createClassList() },
    { classList: createClassList() },
  ];
  const observed = [];
  const unobserved = [];
  const listeners = new Map();
  let ioCallback;

  const observer = {
    observe: (target) => observed.push(target),
    unobserve: (target) => unobserved.push(target),
  };

  class FakeIntersectionObserver {
    constructor(cb) {
      ioCallback = cb;
      // biome-ignore lint/correctness/noConstructorReturn: 通知先を共有するスタブ
      return observer;
    }
  }

  const document = {
    documentElement: root,
    readyState,
    querySelectorAll: (selector) =>
      selector === "[data-animate]" ? sections : [],
    addEventListener: (type, cb) => listeners.set(type, cb),
  };

  // 非対応環境では window とグローバルの両方からキー自体を省く。
  const observerGlobals = hasObserver
    ? { IntersectionObserver: FakeIntersectionObserver }
    : {};

  vm.runInNewContext(loadInlineScript(), {
    document,
    window: { ...observerGlobals },
    ...observerGlobals,
  });

  return {
    root,
    sections,
    observed,
    unobserved,
    listeners,
    notify: (entries) => {
      assert.ok(ioCallback, "IntersectionObserver が生成されていない");
      ioCallback(entries, observer);
    },
  };
}

for (const readyState of ["loading", "complete"]) {
  test(`IntersectionObserver がなければ js-fade を付けない (readyState: ${readyState}) (#634)`, () => {
    const h = setupHarness({ hasObserver: false, readyState });
    assert.equal(h.root.classList.has("js-fade"), false);
    assert.deepEqual(h.observed, []);
    assert.equal(h.listeners.size, 0);
  });
}

test("対応環境では js-fade を付けて [data-animate] を監視する (#634)", () => {
  const h = setupHarness();
  assert.equal(h.root.classList.has("js-fade"), true);
  assert.deepEqual(h.observed, h.sections);
});

test("読み込み中は DOMContentLoaded の後に監視を始める (#634)", () => {
  const h = setupHarness({ readyState: "loading" });
  assert.deepEqual(h.observed, []);
  const onReady = h.listeners.get("DOMContentLoaded");
  assert.ok(onReady, "DOMContentLoaded リスナーが登録されていない");
  onReady();
  assert.deepEqual(h.observed, h.sections);
});

test("交差した要素だけに is-visible を付けて監視を解除する (#634)", () => {
  const h = setupHarness();
  const [shown, hidden] = h.sections;
  h.notify([
    { isIntersecting: true, target: shown },
    { isIntersecting: false, target: hidden },
  ]);
  assert.equal(shown.classList.has("is-visible"), true);
  assert.equal(hidden.classList.has("is-visible"), false);
  assert.deepEqual(h.unobserved, [shown]);
});
