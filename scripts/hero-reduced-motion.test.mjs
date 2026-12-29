import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

// src/components/HeroSection.astro の <script is:inline> を抽出して Node VM で実行する。
// ブラウザは使わず、MediaQueryList と IntersectionObserver の通知をスタブで制御する。
const HERO_SECTION = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "src",
  "components",
  "HeroSection.astro"
);

const REDUCE_QUERY = "(prefers-reduced-motion: reduce)";

function loadInlineScript() {
  const source = readFileSync(HERO_SECTION, "utf8");
  const match = source.match(/<script is:inline>([\s\S]*?)<\/script>/);
  assert.ok(match, "HeroSection.astro に <script is:inline> が見つからない");
  return match[1];
}

function setupHarness({ reducedMotion = false, hasObserver = true } = {}) {
  const state = { plays: 0, pauses: 0, listeners: 0, disconnected: 0 };
  let ioCallback;
  let ioOptions;
  let changeHandler;

  const videoHandlers = { pause: [], play: [] };
  class Video {
    addEventListener(type, cb) {
      videoHandlers[type].push(cb);
    }
    paused = true;
    play() {
      this.paused = false;
      state.plays++;
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
      state.pauses++;
    }
  }
  const video = new Video();

  const mediaQuery = {
    matches: reducedMotion,
    addEventListener(type, cb) {
      state.listeners++;
      if (type === "change") changeHandler = cb;
    },
  };

  // 問い合わせ文字列と observe の対象を記録する (#529)。
  // reduced-motion 以外のクエリには change リスナーを持たない別オブジェクトを返す。
  const queries = [];
  const observed = [];

  class FakeIntersectionObserver {
    constructor(cb, options) {
      ioCallback = cb;
      ioOptions = options;
    }
    observe(target) {
      observed.push(target);
    }
    disconnect() {
      state.disconnected++;
    }
  }

  // 実マークアップに対応するセレクターにだけ要素を返す (#562)。
  const document = {
    querySelector: (selector) =>
      selector === "video[data-motion-optional]" ? video : null,
  };

  // 非対応環境では window とグローバルの両方からキー自体を省く (#577)。
  const observerGlobals = hasObserver
    ? { IntersectionObserver: FakeIntersectionObserver }
    : {};

  vm.runInNewContext(loadInlineScript(), {
    document,
    HTMLVideoElement: Video,
    window: {
      matchMedia: (query) => {
        queries.push(query);
        return query === REDUCE_QUERY
          ? mediaQuery
          : { matches: false, addEventListener() {} };
      },
      ...observerGlobals,
    },
    ...observerGlobals,
  });

  // 監視登録済みの対象にだけ交差通知を送る。
  function notify(entry) {
    assert.ok(observed.includes(video), "video が observe されていない");
    ioCallback([entry]);
  }

  return {
    state,
    document,
    video,
    videoHandlers,
    mediaQuery,
    queries,
    observed,
    observerOptions: () => ioOptions,
    // 交差中のまま表示率だけを指定して通知する (#563)。
    intersect(intersectionRatio) {
      notify({ isIntersecting: true, intersectionRatio });
    },
    enter() {
      notify({ isIntersecting: true, intersectionRatio: 1 });
    },
    leave() {
      notify({ isIntersecting: false, intersectionRatio: 0 });
    },
    // 実ブラウザの pause / play イベント (利用者の controls 操作または自動停止・再生の結果)
    fire(type) {
      for (const cb of videoHandlers[type]) cb({ type });
    },
    toggleReduceMotion(matches) {
      mediaQuery.matches = matches;
      assert.ok(changeHandler, "change リスナーが登録されていない");
      changeHandler({ matches });
    },
  };
}

test("reduced-motion のクエリを問い合わせ、video を監視する (#529)", () => {
  const h = setupHarness();
  assert.deepEqual(h.queries, [REDUCE_QUERY]);
  assert.deepEqual(h.observed, [h.video]);
});

test("DOM スタブは未知のセレクターに要素を返さない (#562)", () => {
  const { document, video } = setupHarness();
  assert.equal(document.querySelector("video[data-motion-optional]"), video);
  assert.equal(document.querySelector("video[data-unknown]"), null);
});

test("読み込み時点で reduced-motion なら監視も再生もしない (#552)", () => {
  const h = setupHarness({ reducedMotion: true });
  assert.deepEqual(h.observed, []);
  assert.equal(h.state.listeners, 0);
  assert.deepEqual(h.videoHandlers, { pause: [], play: [] });
  assert.equal(h.state.plays, 0);
});

test("IntersectionObserver がなければイベント登録も再生もしない (#577)", () => {
  const h = setupHarness({ hasObserver: false });
  assert.deepEqual(h.observed, []);
  assert.equal(h.state.listeners, 0);
  assert.deepEqual(h.videoHandlers, { pause: [], play: [] });
  assert.equal(h.state.plays, 0);
});

test("通常設定の初期表示では自動再生する", () => {
  const h = setupHarness();
  h.enter();
  assert.equal(h.state.plays, 1);
});

test("表示率の監視閾値は 0.5 (#563)", () => {
  const h = setupHarness();
  assert.equal(h.observerOptions()?.threshold, 0.5);
});

test("交差中でも表示率 0.5 を境に再生と停止が切り替わる (#563)", () => {
  const h = setupHarness();
  h.intersect(0.49);
  assert.equal(h.state.plays, 0);
  assert.equal(h.video.paused, true);
  h.intersect(0.5);
  assert.equal(h.state.plays, 1);
  assert.equal(h.video.paused, false);
  h.intersect(0.49);
  assert.equal(h.state.plays, 1);
  assert.equal(h.video.paused, true);
});

test("再生中に reduced-motion へ切り替わると一時停止する", () => {
  const h = setupHarness();
  h.enter();
  h.toggleReduceMotion(true);
  assert.equal(h.state.pauses, 1);
  assert.equal(h.state.disconnected, 1);
});

test("reduced-motion へ切り替わった後は viewport 再入場でも再生しない", () => {
  const h = setupHarness();
  h.enter();
  h.toggleReduceMotion(true);
  h.leave();
  h.enter();
  assert.equal(h.state.plays, 1);
});

test("手動停止後は viewport 再入場でも再生しない", () => {
  const h = setupHarness();
  h.enter();
  h.video.paused = true; // 表示中に利用者が controls で停止
  h.fire("pause");
  h.leave();
  h.fire("pause"); // 画面外移動による自動停止の pause イベント
  h.enter();
  assert.equal(h.state.plays, 1);
});

test("自動停止後の再入場では再生する", () => {
  const h = setupHarness();
  h.enter();
  h.leave();
  h.fire("pause");
  h.enter();
  assert.equal(h.state.plays, 2);
});

test("再入場後に遅延して届いた自動停止の pause 通知を手動停止と誤認しない", () => {
  const h = setupHarness();
  h.enter();
  h.leave();
  h.enter();
  h.fire("pause"); // 最初の自動停止に対応する遅延通知
  h.leave();
  h.fire("pause");
  h.enter();
  assert.equal(h.state.plays, 3);
});

test("遅延通知の後でも、表示中の手動停止は尊重する", () => {
  const h = setupHarness();
  h.enter();
  h.leave();
  h.enter();
  h.fire("pause"); // 自動停止の遅延通知
  h.fire("play");
  h.video.paused = true; // 利用者が controls で停止
  h.fire("pause");
  h.leave();
  h.fire("pause");
  h.enter();
  assert.equal(h.state.plays, 2);
});

test("画面外移動後に届いた手動停止の pause 通知も手動停止として保持する", () => {
  const h = setupHarness();
  h.enter();
  h.fire("play");
  h.video.pause(); // 利用者が controls で停止 (通知はまだ届いていない)
  h.leave(); // 既に paused なので自動停止は数えない
  h.fire("pause"); // 手動停止の遅延通知
  h.enter();
  assert.equal(h.state.plays, 1);
});

test("手動停止の pause 通知より先に画面へ戻っても再開しない", () => {
  const h = setupHarness();
  h.enter();
  h.fire("play");
  h.video.pause(); // 利用者が controls で停止 (通知はまだ届いていない)
  h.leave();
  h.enter();
  h.fire("pause"); // 手動停止の遅延通知
  assert.equal(h.state.plays, 1);
  assert.equal(h.video.paused, true);
});

test("一度も再生していない状態で画面外通知が届いても、入場時は再生する", () => {
  const h = setupHarness();
  h.leave();
  h.enter();
  assert.equal(h.state.plays, 1);
});

test("自動停止後に play 通知が遅れて届き、画面外通知が続いても再入場で再生する", () => {
  const h = setupHarness();
  h.enter();
  h.leave();
  h.fire("play"); // 最初の再生の遅延通知
  h.fire("pause"); // 自動停止の遅延通知
  h.leave();
  h.enter();
  assert.equal(h.state.plays, 2);
});

test("自動再生が拒否された後に画面外へ出ても、再入場で再生を試みる", () => {
  const h = setupHarness();
  let attempts = 0;
  h.video.play = () => {
    attempts++; // paused のまま拒否される
    return Promise.reject(new Error("NotAllowedError"));
  };
  h.enter();
  h.leave();
  h.enter();
  assert.equal(attempts, 2);
});

test("手動停止後に利用者が再生し直すと、再入場で再び自動再生する", () => {
  const h = setupHarness();
  h.enter();
  h.video.paused = true; // 利用者が controls で停止
  h.fire("pause");
  h.video.paused = false; // 利用者が controls で再生
  h.fire("play");
  h.leave();
  h.fire("pause");
  h.enter();
  assert.equal(h.state.plays, 2);
  assert.equal(h.video.paused, false);
});

test("手動で再開した直後に画面外へ出て play 通知が遅れても、再入場で再生する (#582)", () => {
  const h = setupHarness();
  h.enter();
  h.video.paused = true; // 利用者が controls で停止
  h.fire("pause");
  h.video.paused = false; // 利用者が controls で再生 (通知はまだ届いていない)
  h.leave();
  h.fire("play");
  h.fire("pause");
  h.enter();
  assert.equal(h.state.plays, 2);
});

test("手動停止後に遅れて届いた play 通知では停止を解除しない (#582)", () => {
  const h = setupHarness();
  h.enter();
  h.video.pause(); // 利用者が controls で停止 (通知はまだ届いていない)
  h.leave();
  h.fire("play"); // 最初の再生の遅延通知
  h.enter();
  h.fire("pause"); // 手動停止の遅延通知
  assert.equal(h.state.plays, 1);
  assert.equal(h.video.paused, true);
});
