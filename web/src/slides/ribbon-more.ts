/**
 * 功能区后半组页签（D658）：动画 / 幻灯片放映 / 审阅 / 视图。
 * 拆出来是为了让 ribbon.ts 保持在 800 行以内（每组页签只依赖 RibbonBuilder 提供的构件方法）。
 */
import { tr } from "../i18n/index.ts";
import type { RibbonBuilder, ViewMode } from "./ribbon-types.ts";
import type { SlidesStore } from "./store.ts";

const R_ANIM = tr("动画编辑不在第一期：只读展示已有入场动画并支持预览");

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
const R_COMMENT = tr("批注写回不在第一期：这里只读展示已有批注");

function animInfoLines(store: SlidesStore): string[] {
  const s = store.current();
  if (!s) return [];
  const data = store.cachedSlide(s.key);
  const names = new Map<string, string>();
  for (const sh of data?.shapes ?? []) names.set(sh.id, sh.name || sh.id);
  const lines: string[] = [];
  let clickNo = 0;
  for (const g of data?.anim ?? []) {
    const ids = g.targets.map((t) => names.get(t.spid) ?? `#${t.spid}`);
    if (!ids.length) continue;
    if (g.trigger === "click" || lines.length === 0) clickNo += 1;
    const trigger =
      g.trigger === "click" ? tr("单击") : g.trigger === "withPrev" ? tr("与上一动画同时") : tr("上一动画之后");
    lines.push(tr("第 {p1} 步（{p2}）：{p3}", { p1: String(clickNo), p2: trigger, p3: ids.join(tr("、")) }));
  }
  return lines.length ? lines : [tr("这一页没有动画")];
}

// ---- 动画

export function buildAnimationTab(b: RibbonBuilder, pane: HTMLElement): void {
  b.group(pane, tr("动画序列（只读）"), (row) => {
    b.addInfo(row, () => animInfoLines(b.store), 320);
    b.addBtn(row, {
      label: tr("播放动画预览"),
      icon: "eye",
      title: tr("在画布上重播这一页的入场动画"),
      run: () => b.host.playAnim(),
    });
  });
  b.group(pane, tr("动画"), (row) => {
    for (const label of [tr("添加动画 ▾"), tr("删除动画"), tr("动画窗格"), tr("效果选项 ▾"), tr("开始 ▾")]) {
      b.addBtn(row, { label, disabled: true, reason: R_ANIM, title: R_ANIM });
    }
  });
}

// ---- 幻灯片放映

export function buildShowTab(b: RibbonBuilder, pane: HTMLElement): void {
  b.group(pane, tr("开始放映"), (row) => {
    b.addBtn(row, {
      label: tr("从头开始"),
      icon: "slide",
      big: true,
      title: tr("从头开始放映（F5）"),
      run: () => b.host.startShow(false),
    });
    b.addBtn(row, {
      label: tr("从当前幻灯片开始"),
      icon: "eye",
      big: true,
      title: tr("从当前幻灯片开始放映（Shift+F5）"),
      run: () => b.host.startShow(true),
    });
    b.addBtn(row, {
      label: tr("排练计时"),
      icon: "clock",
      title: tr("带计时器放映，演练每页停留时间"),
      run: () => b.host.startShow(false, true),
    });
  });
  b.group(pane, tr("设置"), (row) => {
    b.addBtn(row, {
      label: () => (b.store.current()?.hidden ? tr("取消隐藏幻灯片") : tr("隐藏幻灯片")),
      icon: "eye",
      edit: true,
      title: tr("隐藏 / 取消隐藏当前幻灯片"),
      run: () => {
        const cur = b.store.current();
        if (cur) b.store.hideSlides([cur.key], !cur.hidden);
      },
    });
    b.addCheck(
      row,
      tr("循环放映"),
      () => b.host.flags().loop,
      (v) => {
        b.host.setLoop(v);
        b.update();
      },
      { title: tr("仅本次预览放映生效，不写回文件") },
    );
    b.addInfo(
      row,
      () => {
        const total = b.store.slides.length;
        const hidden = b.store.slides.filter((s) => s.hidden).length;
        return [tr("放映范围：全部 {p1} 张（隐藏 {p2} 张）", { p1: String(total), p2: String(hidden) })];
      },
      220,
    );
  });
  b.group(pane, tr("高级"), (row) => {
    for (const label of [tr("设置幻灯片放映"), tr("自定义放映 ▾")]) {
      b.addBtn(row, {
        label,
        disabled: true,
        reason: tr("放映范围 / 自定义放映写回不在第一期：循环开关仅对本次预览生效"),
        title: tr("放映设置写回不在第一期"),
      });
    }
  });
}

// ---- 审阅

export function buildReviewTab(b: RibbonBuilder, pane: HTMLElement): void {
  b.group(pane, tr("批注"), (row) => {
    b.addBtn(row, {
      label: tr("批注窗格"),
      icon: "bubble",
      on: () => b.host.flags().comments,
      run: () => b.host.toggle("comments"),
      title: tr("显示 / 隐藏当前页的批注窗格"),
    });
    for (const label of [tr("新建批注"), tr("删除批注"), tr("上一条批注"), tr("下一条批注")]) {
      b.addBtn(row, { label, disabled: true, reason: R_COMMENT, title: R_COMMENT });
    }
  });
  b.group(pane, tr("校对与保护"), (row) => {
    for (const label of [
      tr("简转繁"),
      tr("繁转简"),
      tr("拼写检查"),
      tr("比较演示文稿"),
      tr("接受更改"),
      tr("拒绝更改"),
    ]) {
      b.addBtn(row, {
        label,
        disabled: true,
        reason: tr("校对 / 简繁转换 / 比较不在第一期"),
        title: tr("校对 / 简繁转换 / 比较不在第一期"),
      });
    }
  });
}

// ---- 视图

export function buildViewTab(b: RibbonBuilder, pane: HTMLElement): void {
  b.group(pane, tr("视图"), (row) => {
    const modes: [ViewMode, string, string][] = [
      ["normal", tr("普通"), tr("普通视图")],
      ["browse", tr("幻灯片浏览"), tr("幻灯片浏览（缩略图网格）")],
      ["notes", tr("备注页"), tr("备注页视图")],
      ["reading", tr("阅读视图"), tr("阅读视图（Esc 退出）")],
    ];
    for (const [mode, label, title] of modes) {
      b.addBtn(row, {
        label,
        title: tr(title),
        on: () => b.host.view() === mode,
        run: () => b.host.setView(mode),
      });
    }
    b.addBtn(row, {
      label: tr("母版视图"),
      disabled: true,
      reason: tr("母版与版式编辑不在第一期：只读预览母版装饰"),
      title: tr("母版与版式编辑不在第一期"),
    });
    b.addBtn(row, {
      label: tr("大纲"),
      title: tr("在左侧栏切换到大纲"),
      run: () => b.host.setLeftTab("outline"),
    });
  });
  buildViewDisplayAndZoom(b, pane);
}

function buildViewDisplayAndZoom(b: RibbonBuilder, pane: HTMLElement): void {
  b.group(pane, tr("显示"), (row) => {
    b.addCheck(
      row,
      tr("网格线"),
      () => b.host.flags().grid,
      () => {
        b.host.toggle("grid");
        b.update();
      },
    );
    b.addCheck(
      row,
      tr("参考线"),
      () => b.host.flags().guides,
      () => {
        b.host.toggle("guides");
        b.update();
      },
    );
    b.addCheck(
      row,
      tr("标尺"),
      () => b.host.flags().rulers,
      () => {
        b.host.toggle("rulers");
        b.update();
      },
    );
    b.addCheck(
      row,
      tr("备注"),
      () => b.host.flags().notes,
      () => {
        b.host.toggle("notes");
        b.update();
      },
    );
    b.addBtn(row, {
      label: tr("演讲者视图"),
      disabled: true,
      reason: tr("演讲者视图需要双屏，不在第一期（单屏请用全屏放映的演讲者备注 HUD）"),
      title: tr("演讲者视图需要双屏，不在第一期"),
    });
  });
  b.group(pane, tr("缩放"), (row) => {
    b.addBtn(row, { label: tr("放大"), icon: "plus", title: tr("放大画布"), run: () => b.host.zoomBy(1) });
    b.addBtn(row, { label: tr("缩小"), title: tr("缩小画布"), run: () => b.host.zoomBy(-1) });
    b.addBtn(row, {
      label: tr("适应窗口"),
      title: tr("把整页缩到放得进画布"),
      run: () => b.host.zoomBy("fit"),
    });
    b.addBtn(row, { label: "100%", title: tr("恢复到 100%"), run: () => b.host.zoomBy("reset") });
    const pct = el("span", "sls-rb-note");
    b.addUpdater(() => {
      pct.textContent = tr("当前 {p1}%", { p1: String(Math.round(b.host.zoom())) });
    });
    row.append(pct);
  });
}
