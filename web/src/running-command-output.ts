/** 命令原始输出 → 命令进度条要的东西：末尾几行、百分比（#1183）。 */
import { plainTerminalText } from "../../bridge/src/terminal-plain-text.ts";

const TAIL_LINES = 10;
// ConPTY 重画时常用光标定位代替换行：当成换行，免得两行字粘在一起。
const ESC = "\u001b";
const CURSOR_POSITION = new RegExp(`${ESC}\\[[0-9;]*[Hf]`, "g");
// 数字前不能是字母 / 点（"file2%"），`%` 后不能接十六进制位（URL 里的 "%20"）。
const PERCENT = /(?<![\w.])(\d{1,3}(?:\.\d+)?)\s?%(?![0-9a-f])/gi;

export function outputTail(raw: string): string[] {
  const lines = plainTerminalText(raw.replace(CURSOR_POSITION, "\n")).split("\n");
  return lines.filter((line) => line.trim()).slice(-TAIL_LINES);
}

/** 只认最新一行里最后一个百分比；认不出返回 null，不编数值。 */
export function percentOf(line: string): number | null {
  const found = [...line.matchAll(PERCENT)].at(-1);
  const value = found ? Number(found[1]) : NaN;
  return value <= 100 ? value : null;
}
