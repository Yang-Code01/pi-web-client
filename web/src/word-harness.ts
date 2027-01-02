/**
 * 临时 harness（P2/P3 验证用）：parse → layout → 每页 DOM 渲染；探针截图目验。
 * 渲染逻辑已搬进 word/render.ts（P4 起与主界面共用），这里只留取 fixtures + 摘要。
 */
import { layoutWord } from "./word/layout.ts";
import { parseWordDoc } from "./word/parse.ts";
import { buildWordView, makeMeasurer, revokeWordViewUrls } from "./word/render.ts";

const w = window as unknown as Record<string, unknown>;
w.__render = async (name: string) => {
  const res = await fetch(`/tests/fixtures/${encodeURIComponent(name)}`);
  if (!res.ok) throw new Error(`fixture ${name}: ${res.status}`);
  const doc = await parseWordDoc(await res.arrayBuffer());
  const pages = layoutWord(doc, makeMeasurer());
  const app = document.getElementById("app");
  if (!app) throw new Error("word-harness: 缺 #app 容器（word-harness.html 结构坏了？）");
  const prev = app.querySelector<HTMLElement>(".word-pages");
  if (prev) revokeWordViewUrls(prev);
  app.replaceChildren(buildWordView(doc, pages));
  return {
    pages: pages.length,
    perPage: pages.map((p) => p.blocks.map((b) => (b.kind === "para" ? b.lines.length : b.table.rows.length))),
  };
};
document.title = "word-ready";
