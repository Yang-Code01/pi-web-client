/** 哪些命令算「下载 / 安装」：命令进度条只给它们和打印百分比的命令占行（#1183，D653）。 */

// 一段命令开头允许的前缀：环境变量赋值、sudo / time、timeout N、python -m、带路径的程序名。
const PREFIX = String.raw`^\s*(?:\w+=\S*\s+|(?:sudo|time|nohup|env|&)\s+|timeout\s+\S+\s+|(?:python[\d.]*|py)\s+(?:-\S+\s+)*-m\s+)*(?:\S*[\\/])?`;
// 子命令前允许的选项：`npm --prefix web ci`、`apt-get -y install`。
const OPTS = String.raw`(?:\s+--?\w[\w-]*(?:[= ](?!-)[^\s-]\S*)??)*\s+`;

const LONG_TASKS = [
  String.raw`(?:npm|pnpm|yarn|bun)(?:\.cmd|\.exe)?${OPTS}(?:install|i|ci|add|update|upgrade)\b`,
  String.raw`(?:pip[\d.]*|pipx|poetry|conda|mamba)(?:\.exe)?${OPTS}(?:install|download|sync|update|create)\b`,
  String.raw`uv(?:\.exe)?${OPTS}(?:(?:pip|tool|python)\s+)?(?:install|sync|add)\b`,
  String.raw`(?:winget|choco|scoop|apt|apt-get|yum|dnf|brew|apk)(?:\.exe)?${OPTS}(?:install|upgrade|update|download)\b`,
  String.raw`git(?:\.exe)?(?:\s+-[cC]\s+\S+)*\s+(?:clone|lfs\s+(?:pull|fetch|clone)|submodule\s+update)\b`,
  String.raw`docker\s+(?:compose\s+)?(?:pull|build)\b`,
  String.raw`(?:cargo|gem)\s+install\b`,
  String.raw`go\s+(?:install|get|mod\s+download)\b`,
  String.raw`dotnet\s+(?:restore|tool\s+install)\b`,
  String.raw`(?:(?:npx\s+)?playwright|rustup)\s+(?:install|update)\b`,
  String.raw`(?:huggingface-cli|hf)\s+download\b`,
  String.raw`(?:wget|aria2c|yt-dlp)(?:\.exe)?(?:\s|$)`,
  // 只有落盘的 curl 算下载；`curl -s http://…/health` 这类探测不算。
  String.raw`curl(?:\.exe)?\s(?:.*\s)?(?:-[a-zA-Z]*[oO](?:\s|$)|--output\b|--remote-name\b)`,
  String.raw`(?:Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\s(?:.*\s)?-OutFile\b`,
  String.raw`(?:Install-Module|Install-Package|Start-BitsTransfer)\b`,
].map((body) => new RegExp(PREFIX + body, "i"));

// 丢弃式输出（`-o /dev/null`、`-o NUL`、`-o -`）是探测，不是下载。要在去引号之前摘掉；`-O` 区分大小写。
const DISCARDED = /(?<=\s)(?:-[a-zA-Z]*o|--output)[= ]*(["']?)(?:\/dev\/null|NUL|nul|\$null|-)\1(?=\s|$|[;&|)])/g;

export function isLongTask(command: string): boolean {
  // 引号里的内容不参与：`grep "npm install" .` 不是安装。
  const bare = command.replace(DISCARDED, "").replace(/"[^"]*"|'[^']*'/g, "_");
  return bare.split(/&&|\|\||[;|\n]/).some((part) => LONG_TASKS.some((task) => task.test(part)));
}
