// 全セクション (data-animate) と stagger の子要素を表示完了にする (#299, #568)。
// reduced-motion ではフェード自体が無効なので、スクロールや表示待ちの前に
// 最初から opacity 1 であることを検査する。スクロール後に検査すると
// 「最初は非表示だがスクロールで表示される」状態を見逃すため。
export async function revealSections(page, { label, reducedMotion = false }) {
  const sections = page.locator("[data-animate]");
  const sectionCount = await sections.count();
  if (sectionCount === 0) {
    throw new Error(`all sections (${label}): no [data-animate] elements`);
  }

  if (reducedMotion) {
    const hiddenCount = await page.evaluate(
      () =>
        [
          ...document.querySelectorAll("[data-animate], [data-stagger] > *"),
        ].filter((el) => getComputedStyle(el).opacity !== "1").length
    );
    if (hiddenCount > 0) {
      throw new Error(
        `all sections (${label}): ${hiddenCount} element(s) not visible before scrolling`
      );
    }
  }

  for (let i = 0; i < sectionCount; i++) {
    await sections.nth(i).scrollIntoViewIfNeeded();
  }
  await page.waitForFunction(
    () =>
      [
        ...document.querySelectorAll("[data-animate], [data-stagger] > *"),
      ].every((el) => getComputedStyle(el).opacity === "1"),
    undefined,
    { timeout: 10000 }
  );
  return sectionCount;
}
