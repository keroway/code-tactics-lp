// @ts-check

import sitemap from "@astrojs/sitemap";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";

// GitHub Pages (https://keroway.github.io/code-tactics-lp/) でのサブパス配信に合わせ
// site / base を設定。base を誤ると内部リンク・アセットパスが壊れるため必須。
// 内部リンクは import.meta.env.BASE_URL を前置して組み立てること。
// sitemap は site + base から URL を生成する (dist/sitemap-index.xml)。
export default defineConfig({
  site: "https://keroway.github.io",
  base: "/code-tactics-lp",
  integrations: [sitemap()],
  vite: {
    plugins: [tailwindcss()],
    // ポート使用中に Vite が別ポートへ逃げると、検査が別のサーバーを見て成功するため失敗させる。
    preview: { strictPort: true },
  },
});
