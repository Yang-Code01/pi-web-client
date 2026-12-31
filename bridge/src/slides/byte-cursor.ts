/**
 * 有界小端游标：解析 MS-PPT 可选字段（TextPFException / TextCFException）时，
 * 掩码里每一位对应的字段长度不同；游标在剩余字节不足时返回默认值并标记 `overflow`，
 * 调用方见到 `overflow` 立刻停，绝不抛 `RangeError`（畸形/截断文件也能把前面读到的样式用出来）。
 */
export class ByteCursor {
  private readonly dv: DataView;
  pos: number;
  overflow = false;

  private readonly bytes: Uint8Array;
  private readonly limit: number;

  constructor(bytes: Uint8Array, start: number, limit: number) {
    this.bytes = bytes;
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = start;
    this.limit = Math.min(limit, bytes.byteLength);
  }

  private room(n: number): boolean {
    if (this.overflow || this.pos + n > this.limit) {
      this.overflow = true;
      return false;
    }
    return true;
  }

  u16(): number {
    if (!this.room(2)) return 0;
    const v = this.dv.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }

  i16(): number {
    return (this.u16() << 16) >> 16;
  }

  u32(): number {
    if (!this.room(4)) return 0;
    const v = this.dv.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  skip(n: number): void {
    this.room(n);
    if (!this.overflow) this.pos += n;
  }

  tabs(): void {
    const count = Math.min(this.u16(), 1024);
    this.skip(count * 4);
  }
}
