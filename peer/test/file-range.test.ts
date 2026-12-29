import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { test } from "node:test";
import { parseRange, sendFile } from "../src/file-response.ts";

// 内网通里的视频要能拖进度条（用户报的「不能快进」）：浏览器带 `Range` 来取那一段，
// 服务端必须认出它并回 206，否则 Chrome 把这条流当成不能定位。这套区间解析就是那道门。

test("parseRange：单段区间，end 超出文件长度就夹到末尾", () => {
  assert.deepEqual(parseRange("bytes=0-99", 1000), [0, 99]);
  assert.deepEqual(parseRange("bytes=500-", 1000), [500, 999]);
  assert.deepEqual(parseRange("bytes=900-99999", 1000), [900, 999]);
});

test("parseRange：从末尾数（bytes=-N）", () => {
  assert.deepEqual(parseRange("bytes=-100", 1000), [900, 999]);
  // 要的比文件还长：整份给回去，不是越界。
  assert.deepEqual(parseRange("bytes=-5000", 1000), [0, 999]);
  assert.equal(parseRange("bytes=-0", 1000), "unsatisfiable");
});

test("parseRange：起点在末尾之后是 416，不是整份", () => {
  assert.equal(parseRange("bytes=1000-", 1000), "unsatisfiable");
  assert.equal(parseRange("bytes=5000-6000", 1000), "unsatisfiable");
  assert.equal(parseRange("bytes=-5", 0), "unsatisfiable");
});

test("parseRange：不认识 / 多段 / 倒着的区间一律当没这回事（回整份）", () => {
  assert.equal(parseRange(undefined, 1000), null);
  assert.equal(parseRange("", 1000), null);
  assert.equal(parseRange("bytes=", 1000), null);
  assert.equal(parseRange("items=0-99", 1000), null);
  assert.equal(parseRange("bytes=0-99,200-299", 1000), null);
  assert.equal(parseRange("bytes=900-100", 1000), null);
  assert.equal(parseRange("bytes=一百", 1000), null);
});

test("parseRange：空文件不带区间就是整份（0 字节），带区间就越界", () => {
  assert.equal(parseRange(undefined, 0), null);
  assert.equal(parseRange("bytes=0-", 0), "unsatisfiable");
});

test("sendFile：空文件回 content-length: 0，不能按区间算成 1", () => {
  // 按 `end - start + 1` 算空文件会得到 1，身子却是空的：客户端报 ERR_CONTENT_LENGTH_MISMATCH，
  // 代理那一跳的 undici fetch 也会把 body 判成 terminated。改前 peer 是 `content-length: stat.size`（0）。
  const heads: { status: number; headers: Record<string, unknown> }[] = [];
  let ended = 0;
  const res = {
    writeHead: (status: number, headers: Record<string, unknown>) => heads.push({ status, headers }),
    end: () => (ended += 1),
    on: () => undefined,
    destroy: () => undefined,
  } as unknown as Parameters<typeof sendFile>[0];

  sendFile(res, "没必要存在", 0, { "content-type": "text/plain" });

  assert.equal(heads.length, 1);
  assert.equal(heads[0]?.status, 200);
  assert.equal(heads[0]?.headers["content-length"], 0);
  assert.equal(heads[0]?.headers["accept-ranges"], "bytes");
  assert.equal(ended, 1);
});

test("sendFile：媒体 / PDF / 带 Range 的响应走 connection: close，图片照旧 keep-alive", async () => {
  // 媒体元素会读一段停一段：响应很快写完进内核缓冲后，keepAliveTimeout 到期会把 socket 硬关，
  // 对面 undici 剩下没读完的 body 就报 `other side closed`（视频卡在 0:42）。这几类响应不留在
  // keep-alive 上；给缩略图之类的小图片继续留着复用。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "peer-file-response-"));
  const file = path.join(dir, "clip.bin");
  fs.writeFileSync(file, Buffer.alloc(16, 7));
  const capture = () => {
    const heads: { status: number; headers: Record<string, unknown> }[] = [];
    const res = new Writable({
      write(_chunk, _enc, cb) {
        cb();
      },
    }) as Writable & { writeHead: (status: number, headers: Record<string, unknown>) => void };
    res.writeHead = (status, headers) => {
      heads.push({ status, headers });
    };
    return { res: res as unknown as Parameters<typeof sendFile>[0], heads };
  };
  try {
    const cases: [{ "content-type": string }, string | undefined, boolean][] = [
      [{ "content-type": "video/mp4" }, undefined, true],
      [{ "content-type": "audio/mpeg" }, undefined, true],
      [{ "content-type": "application/pdf" }, undefined, true],
      [{ "content-type": "image/png" }, "bytes=0-7", true],
      [{ "content-type": "image/png" }, undefined, false],
    ];
    for (const [headers, range, wantClose] of cases) {
      const { res, heads } = capture();
      sendFile(res, file, 16, headers, range);
      assert.equal(heads.length, 1, JSON.stringify({ headers, range }));
      assert.equal(
        heads[0]?.headers.connection === "close",
        wantClose,
        JSON.stringify({ headers, range, connection: heads[0]?.headers.connection }),
      );
    }
  } finally {
    await new Promise((r) => setImmediate(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
