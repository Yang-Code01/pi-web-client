/**
 * AI 监视日志（三台服务器）的易读翻译：原样搬 `ai-study/gpu_monitor_20261201_v2/index.html`
 * 的 `humanize()` / `pushLog()` 写法（ninfer 与 strata 两套正则解析 + 连续同类进度行原地合并）。
 */
// i18n-ignore-start 日志译文（仿 ai-study 的 humanize）：日志正文不是界面文案，切界面语言不翻它

export type LogCls = "ok" | "warn" | "err" | "go" | "dim" | "";

export interface HumanizedLine {
  txt: string;
  cls: LogCls;
  kind?: string;
}

export interface LogLine {
  t: number;
  raw: string;
  h: HumanizedLine;
  kind: string | null;
}

const NUM = (s: string): number => Number(String(s).replace(/,/g, ""));
const fmtI = (s: string): string => NUM(s).toLocaleString("en-US");

function secs(s: string): string {
  const t = String(s).trim();
  const mm = /^(\d+)m\s*([\d.]+)s$/.exec(t);
  if (mm) return `${mm[1]} 分 ${Math.round(+mm[2])} 秒`;
  const m = /^([\d.]+)\s*(ms|s)?$/.exec(t);
  if (!m) return t;
  const v = +m[1];
  if (m[2] === "ms") return v < 1000 ? `${Math.round(v)} 毫秒` : `${(v / 1000).toFixed(1)} 秒`;
  if (v < 60) return `${v.toFixed(v < 10 ? 1 : 0)} 秒`;
  return `${Math.floor(v / 60)} 分 ${Math.round(v % 60)} 秒`;
}

const HTTP_CN: Record<string, string> = {
  "service unavailable": "服务正忙/暂不可用",
  "client disconnected": "客户端已断开",
  "internal error": "服务内部错误",
  "thinking budget capacity insufficient": "思考预算超出可用容量",
  "bad request": "请求格式不对",
  "context length exceeded": "超出上下文长度",
};

const cnReason = (r: string): string => HTTP_CN[r.trim().toLowerCase()] || r;
const STAGE: Record<string, string> = {
  prepare: "准备阶段",
  generation: "生成过程中",
  transport: "回传结果时",
  queue: "排队时",
};

function cudaCN(s: string): string {
  if (/LaunchTimeout/i.test(s)) return "GPU 计算超时（cudaErrorLaunchTimeout），推理进程会自动恢复";
  if (/out of memory|OutOfMemory/i.test(s)) return "显存不足（CUDA out of memory）";
  return s;
}

function fields(body: string): Record<string, string> {
  const o: Record<string, string> = {};
  for (const part of body.split("|").map((x) => x.trim())) {
    const m = /^([a-zA-Z][\w ]*?)\s+(.+)$/.exec(part);
    if (m && !(m[1] in o)) o[m[1]] = m[2];
  }
  return o;
}

function nfThroughput(s: string): HumanizedLine | null {
  const m = /^throughput \| ([\d.]+)s \| (.*)$/.exec(s);
  if (!m) return null;
  const parts: string[] = [];
  const b = m[2];
  let x: RegExpMatchArray | null;
  if ((x = /prefill ([\d.]+k?) tok\/s \(([\d,]+) tok\)/.exec(b)))
    parts.push(`读入 ${fmtI(x[2])} token（${x[1]} tok/s）`);
  if ((x = /decode ([\d.]+) tok\/s \(([\d,]+) tok\)/.exec(b))) parts.push(`生成 ${fmtI(x[2])} token（${x[1]} tok/s）`);
  if ((x = /running (\d+)/.exec(b))) parts.push(+x[1] ? `${x[1]} 个请求在跑` : "当前无请求在跑");
  if ((x = /draft accepted [\d,]+\/[\d,]+ \(([\d.]+)%\)/.exec(b))) parts.push(`预测命中 ${x[1]}%`);
  return { txt: `📊 最近 ${m[1]} 秒：${parts.join("，")}`, cls: "dim", kind: "tp" };
}

function nfStarted(s: string): HumanizedLine | null {
  const m = /^req#(\d+) started \| (.*)$/.exec(s);
  if (!m) return null;
  const f = fields(m[2]);
  const stream = m[2].includes("non-stream") ? "（非流式）" : "";
  const msgs = /(\d+) messages/.exec(m[2])?.[1];
  const maxOut = /max output ([\d,]+)/.exec(m[2])?.[1];
  const bits: string[] = [];
  if (msgs) bits.push(`${msgs} 条对话消息`);
  if (f.tools) bits.push(`带 ${f.tools} 个工具`);
  if (maxOut) bits.push(`最多输出 ${maxOut} token`);
  return { txt: `▶ 收到请求 #${m[1]}${stream}：${bits.join("，")}`, cls: "go" };
}

function doneReason(why: string): string {
  if (why.startsWith("tool calls")) return "要调用工具";
  if (why === "stop token") return "正常答完";
  if (why === "cancelled") return "被客户端取消";
  if (why === "output limit") return "写到输出上限被截断";
  return why;
}

function doneBits(f: Record<string, string>): string[] {
  const bits: string[] = [];
  if (f.prompt) bits.push(`读入 ${f.prompt} token`);
  if (f.output) bits.push(`写出 ${f.output} token`);
  if (f.cache) {
    const c = /\(([\d.]+)%/.exec(f.cache);
    if (c && +c[1] > 0) bits.push(`缓存复用 ${Math.round(+c[1])}%`);
  }
  if (f.TTFT) bits.push(`首字等待 ${secs(f.TTFT)}`);
  if (f.total) bits.push(`共 ${secs(f.total)}`);
  if (f.decode) bits.push(`生成速度 ${f.decode}`);
  return bits;
}

function nfDone(s: string): HumanizedLine | null {
  const m = /^req#(\d+) done \| [^|]+\| ([^|]+)\|(.*)$/.exec(s);
  if (!m) return null;
  const why = m[2].trim();
  const bits = doneBits(fields(m[3]));
  const cancelled = why === "cancelled";
  return {
    txt: `${cancelled ? "⚠" : "✓"} 请求 #${m[1]} ${cancelled ? "结束" : "完成"}（${doneReason(why)}）：${bits.join("，")}`,
    cls: cancelled ? "warn" : "ok",
  };
}

function nfFailed(s: string, lvl: string): HumanizedLine | null {
  const m = /^req#(\d+) (failed|rejected) during (\w+) \| (.*)$/.exec(s);
  if (m) {
    const f = m[4].split("|").map((x) => x.trim());
    const hi = f.findIndex((x) => /^HTTP \d+/.test(x));
    const code = hi >= 0 ? f[hi] : "";
    const why =
      hi >= 0
        ? f
            .slice(hi + 1)
            .filter((x) => !/^(messages|tools) \d+$/.test(x))
            .map((x) => cudaCN(cnReason(x)))
            .join("；")
        : m[4];
    const verb = m[2] === "rejected" ? "被拒绝" : "失败";
    const hint = code.includes("503") ? "，客户端会自动重试" : "";
    const cls: LogCls = lvl.startsWith("ERROR") || (m[2] === "failed" && m[3] === "generation") ? "err" : "warn";
    return { txt: `✗ 请求 #${m[1]} 在${STAGE[m[3]] || m[3]}${verb}：${why}（${code}）${hint}`, cls };
  }
  const transport = /^req#(\d+) (?:response failed|cancelled) during transport\b/.exec(s);
  if (transport)
    return {
      txt: `⚠ 请求 #${transport[1]}：客户端提前断开，结果没送达（HTTP 499，一般是用户中止或客户端超时）`,
      cls: "warn",
    };
  const worker = /^NInfer worker failed: ([^|]+)/.exec(s);
  if (worker) return { txt: `✗ 推理进程出错：${cudaCN(worker[1].trim())}`, cls: "err" };
  return null;
}

function humanizeNinfer(s: string, lvl: string): HumanizedLine | null {
  return nfThroughput(s) ?? nfStarted(s) ?? nfDone(s) ?? nfFailed(s, lvl) ?? ninferMisc(s);
}

function ninferMisc(s: string): HumanizedLine | null {
  if (/^\s*request=\d+ lane=\d+/.test(s)) return { txt: `   └ 出错时的内部状态：${s.trim()}`, cls: "dim" };
  return null;
}

function strataProgress(s: string): HumanizedLine | null {
  let m = /^\[strata\] reading the prompt: ([\d,]+) of ([\d,]+) tokens, (\d+) s so far/.exec(s);
  if (m) {
    const p = Math.round((100 * NUM(m[1])) / NUM(m[2]));
    return {
      txt: `📖 读入提示词 ${fmtI(m[1])} / ${fmtI(m[2])} token（${p}%），已用 ${secs(m[3])}`,
      cls: "dim",
      kind: "read",
    };
  }
  m = /^\[strata\] thinking: (\d+) of budget (\d+)(?: \(max \d+\))? tokens, ([\d.]+) tok\/s, (\d+) s/.exec(s);
  if (m)
    return {
      txt: `💭 思考中：已写 ${fmtI(m[1])} token（思考上限 ${fmtI(m[2])}），${m[3]} tok/s，已用 ${secs(m[4])}`,
      cls: "dim",
      kind: "think",
    };
  m = /^\[strata\] writing a tool call: ([^:]+): (\d+) of max (\d+) tokens, ([\d.]+) tok\/s, (\d+) s/.exec(s);
  if (m)
    return {
      txt: `🔧 正在写工具调用「${m[1]}」：已写 ${fmtI(m[2])} token，${m[4]} tok/s，已用 ${secs(m[5])}`,
      cls: "dim",
      kind: "tool",
    };
  m = /^\[strata\] answering: (\d+) of max (\d+) tokens, ([\d.]+) tok\/s, (\d+) s/.exec(s);
  if (m)
    return {
      txt: `✍ 正在回答：已写 ${fmtI(m[1])} token（上限 ${fmtI(m[2])}），${m[3]} tok/s，已用 ${secs(m[4])}`,
      cls: "dim",
      kind: "ans",
    };
  return null;
}

function strataDone(s: string): HumanizedLine | null {
  const m =
    /^\[strata\] done: (\d+) tokens in (\d+) s \(([\d.]+) tok\/s\) \((\w+), cancel=(\w+)\)(?:, expert cache ([\d.]+)% hit)?/.exec(
      s,
    );
  if (!m) return null;
  const r = m[5] === "True" ? "被取消" : m[4] === "stop" ? "正常答完" : m[4] === "length" ? "写到上限被截断" : m[4];
  const tail = m[6] ? `，专家缓存命中 ${m[6]}%` : "";
  return {
    txt: `✓ 请求完成（${r}）：写出 ${fmtI(m[1])} token，用时 ${secs(m[2])}（${m[3]} tok/s）${tail}`,
    cls: m[5] === "True" ? "warn" : "ok",
  };
}

function humanizeStrata(s: string): HumanizedLine | null {
  const progress = strataProgress(s) ?? strataDone(s);
  if (progress) return progress;
  if (!s.startsWith("[strata]")) return null;
  const capped = /^\[strata\] thinking capped at (\d+) of max_tokens (\d+)/.exec(s);
  if (capped)
    return {
      txt: `ℹ 本次思考最多 ${fmtI(capped[1])} token（总输出上限 ${fmtI(capped[2])}，给回答留出空间）`,
      cls: "dim",
    };
  return { txt: `· ${s.slice("[strata]".length).trim()}`, cls: "" };
}

function fallbackLine(s: string, lvl: string): HumanizedLine {
  const cls: LogCls =
    lvl.startsWith("ERROR") || /error|exception|traceback/i.test(s) ? "err" : lvl.startsWith("WARN") ? "warn" : "dim";
  return { txt: s, cls };
}

export function humanize(line: string): HumanizedLine {
  let s = line.replace(/^\d{4}-\d\d-\d\d[ T][\d:.]+\s+/, "");
  let lvl = "";
  const lm = /^(INFO|WARN|WARNING|ERROR|DEBUG)\s+/.exec(s);
  if (lm) {
    lvl = lm[1];
    s = s.slice(lm[0].length);
  }
  return humanizeNinfer(s, lvl) ?? humanizeStrata(s) ?? fallbackLine(s, lvl);
}

/** 照 pushLog 的语义：连续同 kind 的进度行原地覆盖，最后保留最新一条与它的原始行。 */
export function buildLogLines(entries: [number, string][]): LogLine[] {
  const out: LogLine[] = [];
  for (const [t, raw] of entries) {
    const h = humanize(String(raw));
    const prev = out[out.length - 1];
    if (h.kind && prev?.kind === h.kind) {
      prev.t = t;
      prev.raw = String(raw);
      prev.h = h;
    } else {
      out.push({ t, raw: String(raw), h, kind: h.kind ?? null });
    }
  }
  return out;
}

// i18n-ignore-end
