import assert from "node:assert/strict";
import { test } from "node:test";
import { revealSections } from "./lib/reveal-sections.mjs";

const TARGETS = "[data-animate], [data-stagger] > *";

// data-animate のセクション 1 つと stagger の子 1 つを持つ DOM のスタブ。
// どちらもセクションへのスクロールで opacity が 1 になる。
function createPage(t, { section, child }) {
  const elements = [{ opacity: section }, { opacity: child }];
  const events = [];
  const previous = {
    document: globalThis.document,
    getComputedStyle: globalThis.getComputedStyle,
  };
  globalThis.document = {
    querySelectorAll: (selector) => (selector === TARGETS ? elements : []),
  };
  globalThis.getComputedStyle = (el) => ({ opacity: el.opacity });
  t.after(() => Object.assign(globalThis, previous));

  const page = {
    locator: (selector) => {
      const count = selector === "[data-animate]" ? 1 : 0;
      return {
        count: async () => count,
        nth: () => ({
          scrollIntoViewIfNeeded: async () => {
            events.push("scroll");
            for (const el of elements) el.opacity = "1";
          },
        }),
      };
    },
    evaluate: async (fn) => {
      events.push("inspect");
      return fn();
    },
    waitForFunction: async (fn) => {
      events.push("wait");
      if (!fn()) throw new Error("waitForFunction timeout");
    },
  };
  return { page, events };
}

const HIDDEN_UNTIL_SCROLL = [
  { name: "section", section: "0", child: "1" },
  { name: "stagger child", section: "1", child: "0" },
];

for (const { name, ...initial } of HIDDEN_UNTIL_SCROLL) {
  test(`reduced-motion fails before scrolling when the ${name} starts hidden`, async (t) => {
    const { page, events } = createPage(t, initial);

    await assert.rejects(
      revealSections(page, { label: "reduce", reducedMotion: true }),
      /1 element\(s\) not visible before scrolling/
    );
    assert.deepEqual(events, ["inspect"]);
  });

  test(`motion passes when the ${name} appears after scrolling`, async (t) => {
    const { page, events } = createPage(t, initial);

    assert.equal(await revealSections(page, { label: "motion" }), 1);
    assert.deepEqual(events, ["scroll", "wait"]);
  });
}

test("reduced-motion passes when everything is visible from the start", async (t) => {
  const { page, events } = createPage(t, { section: "1", child: "1" });

  assert.equal(
    await revealSections(page, { label: "reduce", reducedMotion: true }),
    1
  );
  assert.deepEqual(events, ["inspect", "scroll", "wait"]);
});
