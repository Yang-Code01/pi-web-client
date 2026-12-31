/**
 * `p14:sectionLst` 节读写与页归属同步（MS-PPTX 2.2.5 / 2.3.1.25）。
 *
 * PowerPoint / WPS 的节按「节在 `sectionLst` 里的声明顺序」排列，每节列出它包含的
 * `<p14:sldId id="数字 slideId"/>`。本模块保证：**节列表顺序、每节 sldIdLst 顺序、
 * `p:sldIdLst` 里幻灯片的先后顺序三者永远一致**，不会出现「页在中间、节名跑到末尾」的错位。
 */
import { children, makeNode, removeNode, type XmlNode } from "./xmltree.ts";
import { SECTION_EXT_URI } from "./protocol.ts";

const P14_NS = "http://schemas.microsoft.com/office/powerpoint/2010/main";

function findSectionListNode(presRoot: XmlNode, create: boolean): XmlNode | undefined {
  let extLst = children(presRoot, "extLst")[0];
  if (!extLst) {
    if (!create) return undefined;
    extLst = makeNode("p:extLst");
    presRoot.kids.push(extLst);
  }
  let targetExt: XmlNode | undefined;
  for (const ext of children(extLst, "ext")) {
    if (ext.attrs.uri === SECTION_EXT_URI) {
      targetExt = ext;
      break;
    }
  }
  if (!targetExt) {
    if (!create) return undefined;
    targetExt = makeNode("p:ext", { uri: SECTION_EXT_URI });
    extLst.kids.push(targetExt);
  }
  for (const k of targetExt.kids) {
    if (typeof k !== "string" && k.tag.endsWith("sectionLst")) return k;
  }
  if (!create) return undefined;
  const lst = makeNode("p14:sectionLst", { "xmlns:p14": P14_NS });
  targetExt.kids.push(lst);
  return lst;
}

export function cleanupEmptySectionExt(presRoot: XmlNode): void {
  const extLst = children(presRoot, "extLst")[0];
  if (!extLst) return;
  for (const ext of children(extLst, "ext")) {
    if (ext.attrs.uri !== SECTION_EXT_URI) continue;
    const hasNonEmpty = ext.kids.some(
      (k) => typeof k !== "string" && k.tag.endsWith("sectionLst") && children(k).length > 0,
    );
    if (!hasNonEmpty) removeNode(extLst, ext);
  }
  if (!children(extLst).length) removeNode(presRoot, extLst);
}

export function readSections(presRoot: XmlNode): { id: string; name: string; slideIds: number[]; node: XmlNode }[] {
  const lst = findSectionListNode(presRoot, false);
  if (!lst) return [];
  const out: { id: string; name: string; slideIds: number[]; node: XmlNode }[] = [];
  for (const sec of children(lst, "section")) {
    const ids: number[] = [];
    for (const sub of sec.kids) {
      if (typeof sub === "string" || !sub.tag.endsWith("sldIdLst")) continue;
      for (const s of sub.kids) {
        if (typeof s !== "string" && s.tag.endsWith("sldId")) {
          const n = Number(s.attrs.id || 0);
          if (Number.isFinite(n)) ids.push(n);
        }
      }
    }
    out.push({ id: sec.attrs.id || "", name: sec.attrs.name || "节", slideIds: ids, node: sec });
  }
  return out;
}

function writeSectionIds(sec: XmlNode, ids: number[]): void {
  let lst: XmlNode | undefined;
  for (const k of sec.kids) {
    if (typeof k !== "string" && k.tag.endsWith("sldIdLst")) {
      lst = k;
      break;
    }
  }
  if (!lst) {
    lst = makeNode("p14:sldIdLst");
    sec.kids.push(lst);
  }
  lst.kids = ids.map((id) => makeNode("p14:sldId", { id: String(id) }));
}

function randGuid(): string {
  const h = "0123456789ABCDEF";
  const pick = (n: number) => Array.from({ length: n }, () => h[Math.floor(Math.random() * 16)]).join("");
  return `{${pick(8)}-${pick(4)}-4${pick(3)}-A${pick(3)}-${pick(12)}}`;
}

/**
 * 按「有序页 id 列表 + 每节的标记归属」重写节列表：
 * 给每个页位置算出一个 `sectionIndex`（-1 表示不属于任何节，即首节之前的默认页），
 * 顺序扫描页序，把连续的同节页写成节节点（名字/ id 继承该节标记的来源）。
 */
interface SectionSeg {
  key: string | null;
  name: string;
  guid: string;
  ids: number[];
}

function buildSegments(
  orderedSlideIds: number[],
  meta: Map<number, { secKey: string; name: string; guid: string } | undefined>,
): SectionSeg[] {
  const segments: SectionSeg[] = [];
  for (const id of orderedSlideIds) {
    const m = meta.get(id);
    const key = m ? m.secKey : null;
    const last = segments[segments.length - 1];
    if (last?.key === key) last.ids.push(id);
    else segments.push({ key, name: m?.name ?? "", guid: m?.guid ?? "", ids: [id] });
  }
  return segments;
}

function removeSectionList(presRoot: XmlNode): void {
  const lst = findSectionListNode(presRoot, false);
  if (!lst) return;
  const parent = findParent(presRoot, lst);
  if (parent) removeNode(parent, lst);
  cleanupEmptySectionExt(presRoot);
}

export function rebuildSectionsInOrder(
  presRoot: XmlNode,
  orderedSlideIds: number[],
  meta: Map<number, { secKey: string; name: string; guid: string } | undefined>,
): void {
  const oldSecs = readSections(presRoot);
  if (!oldSecs.length && meta.size === 0) return;

  const segments = buildSegments(orderedSlideIds, meta);
  const namedSegs = segments.filter((s) => s.key !== null);
  if (!namedSegs.length) {
    removeSectionList(presRoot);
    return;
  }

  const list = findSectionListNode(presRoot, true)!;
  list.kids = [];
  for (const seg of namedSegs) {
    list.kids.push(makeNode("p14:section", { name: seg.name, id: seg.guid }, []));
  }
  list.kids.forEach((node, i) => {
    if (typeof node !== "string") writeSectionIds(node, namedSegs[i].ids);
  });
}

function findParent(root: XmlNode, target: XmlNode): XmlNode | undefined {
  for (const k of root.kids) {
    if (typeof k !== "string") {
      if (k === target) return root;
      const hit = findParent(k, target);
      if (hit) return hit;
    }
  }
  return undefined;
}

/** 由当前 `p:sldIdLst` 的有序 slideId 与既有节归属，构造「每个页 id 的当前节标记」。 */
export function currentSlideSectionMarks(
  presRoot: XmlNode,
  orderedIds: number[],
): Map<number, { secKey: string; name: string; guid: string } | undefined> {
  const secs = readSections(presRoot);
  const map = new Map<number, { secKey: string; name: string; guid: string } | undefined>();
  for (const id of orderedIds) map.set(id, undefined);
  secs.forEach((s) => {
    const info = { secKey: s.id || s.name, name: s.name, guid: s.id.startsWith("{") ? s.id : randGuid() };
    for (const id of s.slideIds) {
      if (map.has(id)) map.set(id, info);
    }
  });
  // 补齐「没写进任何节 sldIdLst、但按位置落在某两节之间」的页（兼容只写 firstSlideId 的写法）
  const posOf = new Map(orderedIds.map((id, i) => [id, i]));
  for (const id of orderedIds) {
    if (map.get(id)) continue;
    // 向前找最近的已归属节
    let best: { pos: number; info: { secKey: string; name: string; guid: string } } | undefined;
    for (const s of secs) {
      for (const sid of s.slideIds) {
        const p = posOf.get(sid);
        if (p !== undefined && p <= posOf.get(id)! && (!best || p > best.pos)) {
          best = { pos: p, info: { secKey: s.id || s.name, name: s.name, guid: s.id.startsWith("{") ? s.id : "" } };
        }
      }
    }
    if (best) map.set(id, best.info);
  }
  return map;
}
