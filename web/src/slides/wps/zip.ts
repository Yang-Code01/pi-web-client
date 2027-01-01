/**
 * 最小 ZIP 读取器（WPS 复刻·第一阶段）：只读不写，够解 .pptx（Office Open XML 包）。
 *
 * 为什么不用 jszip：web/ 的依赖表里没有它，加依赖要动主检出的 node_modules（worktree 是
 * junction 连回去的）。浏览器原生有 DecompressionStream('deflate-raw')，OOXML 包里的条目
 * 要么 stored（method 0）要么 deflate（method 8），手写中央目录 + local header 只要百来行。
 *
 * 只支持 ZIP64 以外的常规包（pptx 实际不会超 4GB 条目偏移；真遇到偏移失效，解析自然抛错，不做特判）。
 */

const SIG_EOCD = 0x06054b50;
const SIG_CEN = 0x02014b50;
const SIG_LOC = 0x04034b50;

interface Entry {
  name: string;
  method: number;
  compSize: number;
  uncompSize: number;
  localOff: number;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream("deflate-raw");
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(ds);
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

/** 解整个包；返回 name → 字节。坏包抛错（上层负责说人话）。 */
export async function readZip(buf: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  // EOCD：从尾巴往前找签名（注释最多 65535）。
  let eocd = -1;
  const start = Math.max(0, u8.length - 22 - 65535);
  for (let i = u8.length - 22; i >= start; i--) {
    if (dv.getUint32(i, true) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("不是有效的 zip 包（找不到 EOCD）");
  const count = dv.getUint16(eocd + 10, true);
  const cdOff = dv.getUint32(eocd + 16, true);
  const entries: Entry[] = [];
  let p = cdOff;
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== SIG_CEN) throw new Error("中央目录损坏");
    const method = dv.getUint16(p + 10, true);
    const compSize = dv.getUint32(p + 20, true);
    const uncompSize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const cmtLen = dv.getUint16(p + 32, true);
    const localOff = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nameLen));
    entries.push({ name, method, compSize, uncompSize, localOff });
    p += 46 + nameLen + extraLen + cmtLen;
  }
  const out = new Map<string, Uint8Array>();
  for (const e of entries) {
    if (e.name.endsWith("/")) continue;
    if (dv.getUint32(e.localOff, true) !== SIG_LOC) throw new Error("local header 损坏: " + e.name);
    const nLen = dv.getUint16(e.localOff + 26, true);
    const eLen = dv.getUint16(e.localOff + 28, true);
    const dataOff = e.localOff + 30 + nLen + eLen;
    const raw = u8.subarray(dataOff, dataOff + e.compSize);
    if (e.method === 0) out.set(e.name, raw.slice());
    else if (e.method === 8) out.set(e.name, await inflateRaw(raw));
    else throw new Error("不支持的压缩方法 " + e.method + ": " + e.name);
  }
  return out;
}

/** 包内文本部件（xml/rels）→ string。 */
export function textOf(zip: Map<string, Uint8Array>, name: string): string {
  const b = zip.get(name);
  return b ? new TextDecoder().decode(b) : "";
}
