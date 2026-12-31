/**
 * 图表只读摘要：从 `ppt/charts/chartN.xml` 读 `<c:ser>` 分类与数值缓存，
 * 前端据此直接画矢量柱/折线/饼图（不用低清的回退截图，也不假装支持三维组合图表）。
 */
import { child, children, findAllDeep, findDeep, parseXml, textContent, type XmlNode } from "./xmltree.ts";
import { resolveColor } from "./ooxml-common.ts";
import { defStr } from "./coerce.ts";
import type { SlidesShape } from "./protocol.ts";

type ChartType = "bar" | "line" | "pie" | "area";

function serColor(ser: XmlNode, fallback: string): string {
  const spPr = child(ser, "spPr");
  const c = spPr ? resolveColor(spPr, { theme: { name: "", colors: {}, fonts: {} } }) : undefined;
  return c?.color ?? fallback;
}

function sortedPointsText(parent: XmlNode | undefined): string[] {
  return findAllDeep(parent, "pt")
    .sort((a, b) => Number(a.attrs.idx || 0) - Number(b.attrs.idx || 0))
    .map((pt) => textContent(child(pt, "v")));
}

function chartKindOf(chosen: XmlNode): { type: ChartType; horizontal?: boolean; stacked?: boolean } | null {
  const t = chosen.tag.split(":").pop();
  if (t === "barChart") {
    const grouping = child(chosen, "grouping")?.attrs.val;
    return {
      type: "bar",
      horizontal: child(chosen, "barDir")?.attrs.val === "bar" || undefined,
      stacked: grouping === "stacked" || grouping === "percentStacked" || undefined,
    };
  }
  if (t === "lineChart") return { type: "line" };
  if (t === "pieChart" || t === "doughnutChart") return { type: "pie" };
  if (t === "areaChart") return { type: "area" };
  return null;
}

export function parseChartXml(xml: string | Uint8Array, themeAccents: string[]): SlidesShape["chart"] | undefined {
  const root = parseXml(xml);
  const plotArea = findDeep(root, "plotArea");
  if (!plotArea) return undefined;
  const direct = children(plotArea);
  const chosen = direct.find((n) => chartKindOf(n) !== null);
  if (!chosen) return undefined;
  const kindInfo = chartKindOf(chosen);
  if (!kindInfo) return undefined;

  const kind: NonNullable<SlidesShape["chart"]> = {
    type: kindInfo.type,
    horizontal: kindInfo.horizontal,
    stacked: kindInfo.stacked,
    categories: [],
    series: [],
  };
  const title = textContent(findDeep(root, "title")).trim();
  if (title) kind.title = title;

  const accents = themeAccents.length ? themeAccents : ["#4472c4", "#ed7d31", "#70ad47"];
  children(chosen, "ser").forEach((ser, si) => {
    const nameNode = findDeep(child(ser, "tx"), "v");
    const name = defStr(nameNode ? textContent(nameNode) : "", `系列 ${si + 1}`);
    const cats = sortedPointsText(child(ser, "cat"));
    const vals = sortedPointsText(child(ser, "val")).map((v) => Number(v || 0));
    if (!kind.categories.length && cats.length) kind.categories = cats;
    kind.series.push({ name, values: vals, color: serColor(ser, accents[si % accents.length]) });
  });
  return kind.series.length ? kind : undefined;
}
