/**
 * 带前缀保留的最小 XML 树（幻灯片 OOXML 解析 + 页级写回共用）。
 * 解析返回文档根元素（片段多根时返回 `#root` 容器），序列化只针对动过的树。
 */
import { defNum, defStr } from "./coerce.ts";

export interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  attrOrder: string[];
  kids: (XmlNode | string)[];
}

const utf8Decoder = new TextDecoder("utf-8");

export function unescXml(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(defNum(d, 0)))
    .replace(/&amp;/g, "&");
}

/** 去掉 XML 1.0 非法控制字符（\x09 / \x0a / \x0d 合法，其余 < 0x20 的去掉）。 */
function stripBadChars(s: string): string {
  let out = "";
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    if (c >= 32 || c === 9 || c === 10 || c === 13) out += ch;
  }
  return out;
}

export function escXml(s: string): string {
  return stripBadChars(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function parseTagAttrs(raw: string): Pick<XmlNode, "attrs" | "attrOrder"> {
  const attrs: Record<string, string> = {};
  const attrOrder: string[] = [];
  const re = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const m of raw.matchAll(re)) {
    const k = defStr(m[1]);
    if (!(k in attrs)) {
      attrOrder.push(k);
      attrs[k] = unescXml(m[2] ?? defStr(m[3]));
    }
  }
  return { attrs, attrOrder };
}

const TOKEN_RE =
  /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[^>]*>|<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[^<>]*?)?)(\/?)>/g;

function closeStackTo(stack: XmlNode[], tag: string): void {
  for (let i = stack.length - 1; i > 0; i--) {
    if (stack[i].tag === tag) {
      stack.length = i;
      return;
    }
  }
}

export function parseXml(xml: string | Uint8Array): XmlNode {
  const text = typeof xml === "string" ? xml : utf8Decoder.decode(xml);
  const root: XmlNode = { tag: "#root", attrs: {}, attrOrder: [], kids: [] };
  const stack: XmlNode[] = [root];
  let last = 0;
  TOKEN_RE.lastIndex = 0;
  for (const m of text.matchAll(TOKEN_RE)) {
    const at = m.index ?? 0;
    const top = stack[stack.length - 1];
    if (at > last) top.kids.push(unescXml(text.slice(last, at)));
    last = at + m[0].length;
    if (m[1] !== undefined) {
      top.kids.push(m[1]);
      continue;
    }
    const tag = m[3];
    if (tag === undefined) continue;
    if (m[2] === "/") {
      closeStackTo(stack, tag);
      continue;
    }
    const node: XmlNode = { tag, ...parseTagAttrs(defStr(m[4])), kids: [] };
    top.kids.push(node);
    if (m[5] !== "/") stack.push(node);
  }
  if (last < text.length) stack[stack.length - 1].kids.push(unescXml(text.slice(last)));
  const topEls = root.kids.filter((k): k is XmlNode => typeof k !== "string");
  return topEls.length === 1 ? topEls[0] : root;
}

function serializeNode(k: XmlNode): string {
  const inOrder = k.attrOrder.filter((a) => k.attrs[a] !== undefined);
  const rest = Object.keys(k.attrs).filter((a) => !k.attrOrder.includes(a));
  const attrs = [...inOrder, ...rest].map((a) => ` ${a}="${escXml(k.attrs[a])}"`).join("");
  const inner = k.kids.map((x) => (typeof x === "string" ? escXml(x) : serializeNode(x))).join("");
  return inner ? `<${k.tag}${attrs}>${inner}</${k.tag}>` : `<${k.tag}${attrs}/>`;
}

export function serializeXml(n: XmlNode): string {
  if (n.tag !== "#root") return serializeNode(n);
  return n.kids.map((k) => (typeof k === "string" ? escXml(k) : serializeNode(k))).join("");
}

export function localName(tag: string): string {
  const i = tag.indexOf(":");
  return i < 0 ? tag : tag.slice(i + 1);
}

export function child(n: XmlNode | undefined, name: string): XmlNode | undefined {
  if (!n) return undefined;
  for (const k of n.kids) {
    if (typeof k !== "string" && localName(k.tag) === name) return k;
  }
  return undefined;
}

export function children(n: XmlNode | undefined, name?: string): XmlNode[] {
  if (!n) return [];
  const out: XmlNode[] = [];
  for (const k of n.kids) {
    if (typeof k === "string") continue;
    if (name === undefined || localName(k.tag) === name) out.push(k);
  }
  return out;
}

export function findDeep(n: XmlNode | undefined, name: string): XmlNode | undefined {
  if (!n) return undefined;
  if (localName(n.tag) === name) return n;
  for (const k of n.kids) {
    if (typeof k !== "string") {
      const hit = findDeep(k, name);
      if (hit) return hit;
    }
  }
  return undefined;
}

export function findAllDeep(n: XmlNode | undefined, name: string, out: XmlNode[] = []): XmlNode[] {
  if (!n) return out;
  for (const k of n.kids) {
    if (typeof k === "string") continue;
    if (localName(k.tag) === name) out.push(k);
    findAllDeep(k, name, out);
  }
  return out;
}

export function descLocal(n: XmlNode | undefined, name: string): XmlNode | undefined {
  if (!n) return undefined;
  for (const k of n.kids) {
    if (typeof k !== "string") {
      if (localName(k.tag) === name) return k;
      const hit = descLocal(k, name);
      if (hit) return hit;
    }
  }
  return undefined;
}

export function textContent(n: XmlNode | undefined): string {
  if (!n) return "";
  let out = "";
  for (const k of n.kids) out += typeof k === "string" ? k : textContent(k);
  return out;
}

export function aNum(n: XmlNode | undefined, name: string, fallback = 0): number {
  return defNum(n?.attrs[name], fallback);
}

export function isTrue(v: string | undefined, def = false): boolean {
  if (v === undefined) return def;
  return v === "1" || v === "true" || v === "on";
}

export function makeNode(tag: string, attrs: Record<string, string> = {}, kids: (XmlNode | string)[] = []): XmlNode {
  return { tag, attrs: { ...attrs }, attrOrder: Object.keys(attrs), kids };
}

export function removeNode(parent: XmlNode, target: XmlNode): boolean {
  const idx = parent.kids.indexOf(target);
  if (idx < 0) return false;
  parent.kids.splice(idx, 1);
  return true;
}
