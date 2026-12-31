/**
 * 切换那十几秒里打开页面看到的东西（D658）：一张自带样式的小页，隔一会儿问一次进度，做完自己刷新。
 *
 * 不引用任何前端产物：这时候脑只答进度，别的资源一概没有。颜色全用系统色名，深浅跟着系统走。
 */
type PageLang = "zh" | "en" | "ja";

const TEXT: Record<PageLang, { title: string; note: string }> = {
  zh: { title: "正在切换存储位置", note: "数据已经复制好了，正在补最后一点改动。完成后页面会自己打开，别关机。" },
  en: {
    title: "Switching the storage location",
    note: "Your data is already copied; the last changes are being synced. This page opens by itself when it is done. Please keep the computer on.",
  },
  ja: {
    title: "保存場所を切り替えています",
    note: "データのコピーは済んでいて、最後の差分を反映しています。終わるとこの画面は自動で開きます。電源を切らないでください。",
  },
};

function pickLang(header: string | undefined): PageLang {
  const first = (header ?? "").split(",")[0].trim().toLowerCase();
  if (first.startsWith("ja")) return "ja";
  return first.startsWith("zh") || !first ? "zh" : "en";
}

export function moverPage(acceptLanguage: string | undefined): string {
  const lang = pickLang(acceptLanguage);
  const t = TEXT[lang];
  return `<!doctype html>
<html lang="${lang}">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t.title}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: Canvas; color: CanvasText;
    font: 14px/1.6 system-ui, "Microsoft YaHei UI", sans-serif; }
  main { width: min(420px, 86vw); }
  h1 { margin: 0 0 12px; font-size: 17px; font-weight: 600; }
  progress { width: 100%; height: 8px; accent-color: AccentColor; }
  p { margin: 12px 0 0; opacity: .7; }
</style>
<main>
  <h1>${t.title}</h1>
  <progress id="bar" max="100"></progress>
  <p>${t.note}</p>
</main>
<script>
  const bar = document.getElementById("bar");
  // 答的不再是「正在搬」= 平常的脑回来了；一时连不上（两个脑交接的那一秒）就接着等。
  setInterval(async () => {
    const res = await fetch("/api/storage/progress", { cache: "no-store" }).catch(() => null);
    if (!res || res.status >= 502) return;
    const now = res.ok ? await res.json().catch(() => null) : null;
    if (!now || !now.moving) return location.reload();
    if (now.percent > 0) bar.value = now.percent;
  }, 1000);
</script>
</html>
`;
}
