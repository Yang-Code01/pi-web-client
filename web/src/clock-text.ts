/** 秒数 → `m:ss`，超过一小时 `h:mm:ss`。`minuteDigits` 是不足一小时时分钟补到几位。 */
export function clockText(totalSeconds: number, minuteDigits: 1 | 2): string {
  const two = (n: number): string => String(n).padStart(2, "0");
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const seconds = two(totalSeconds % 60);
  return hours ? `${hours}:${two(minutes)}:${seconds}` : `${String(minutes).padStart(minuteDigits, "0")}:${seconds}`;
}
