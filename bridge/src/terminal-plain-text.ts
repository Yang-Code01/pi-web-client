/**
 * 终端输出 → 纯文本。纯函数，页面的命令进度条（#1183）与桥的 `term_read` / 落盘日志共用同一份。
 */

// ESC / BEL 用常量拼进模式串：正则里直接写控制字符会被 lint 的 no-control-regex 拦。
const ESC = "\u001b";
const BEL = "\u0007";
const OSC = new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, "g");
const CSI = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, "g");
const CHARSET = new RegExp(`${ESC}[()][0-9A-Za-z]`, "g");
const SHORT_ESC = new RegExp(`${ESC}[=>78MDEc]`, "g");
// 除制表、换行、回车外的控制字符。
const CONTROL = /(?![\t\n\r])\p{Cc}/gu;

/**
 * 终端输出 → 给模型看的纯文本：去掉 CSI / OSC 控制序列，`\r\n` 归一，
 * 行内的 `\r`（进度条重画）只留最后一段。
 */
export function plainTerminalText(raw: string): string {
  const noEsc = raw.replace(OSC, "").replace(CSI, "").replace(CHARSET, "").replace(SHORT_ESC, "");
  return noEsc
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      const parts = line.split("\r");
      // 末尾的空段是「回车后还没写东西」，取最后一段有内容的。
      for (let i = parts.length - 1; i >= 0; i--) if (parts[i]) return parts[i];
      return "";
    })
    .join("\n")
    .replace(CONTROL, "");
}
