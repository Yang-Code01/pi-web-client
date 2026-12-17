/**
 * SSH 常用动作的内置目录 + 主机仪表盘的远程命令与解析（Linux / Windows 各一套）。
 * 这些是只读命令；自定义命令不在这里，由调用方直接传 command。
 */
import { decodeB64Text } from "./ssh-exec.ts";
export interface BuiltinAction {
  id: string;
  label: string;
  desc: string;
  linux: string;
  windows: string;
}

export const BUILTIN_ACTIONS: readonly BuiltinAction[] = [
  {
    id: "sys",
    label: "系统概况",
    desc: "主机名、系统版本与运行时间",
    linux: "hostnamectl; echo; uptime",
    windows: "Get-CimInstance Win32_OperatingSystem | Select-Object Caption,Version,LastBootUpTime | Format-List",
  },
  {
    id: "disk",
    label: "磁盘空间",
    desc: "各分区用了多少、剩多少",
    linux: "df -h",
    windows: "Get-PSDrive -PSProvider FileSystem | Format-Table Name,Used,Free,Root",
  },
  {
    id: "mem",
    label: "内存",
    desc: "内存与 Swap 使用情况",
    linux: "free -h",
    windows:
      "Get-CimInstance Win32_OperatingSystem | Select-Object FreePhysicalMemory,TotalVisibleMemorySize | Format-List",
  },
  {
    id: "proc",
    label: "进程 TOP",
    desc: "按 CPU 占用排前几个进程",
    linux: "ps aux --sort=-%cpu | head -n 8",
    windows: "Get-Process | Sort-Object CPU -Descending | Select-Object -First 6 Name,CPU,WS",
  },
  {
    id: "svc",
    label: "服务状态",
    desc: "正在运行的服务列表",
    linux: "systemctl list-units --type=service --state=running --no-pager",
    windows:
      "Get-Service | Where-Object Status -eq Running | Select-Object -First 6 Name,DisplayName | Format-Table -AutoSize",
  },
  {
    id: "log",
    label: "最近日志",
    desc: "系统日志最近几行",
    linux: "journalctl -n 12 --no-pager",
    windows:
      "Get-WinEvent -LogName System -MaxEvents 6 | Format-Table TimeCreated,LevelDisplayName,ProviderName -AutoSize",
  },
  {
    id: "port",
    label: "端口监听",
    desc: "本机正在监听的端口",
    linux: "ss -tuln",
    windows:
      "Get-NetTCPConnection -State Listen | Select-Object -First 6 LocalAddress,LocalPort,OwningProcess | Format-Table -AutoSize",
  },
];

export function findAction(id: string): BuiltinAction | undefined {
  return BUILTIN_ACTIONS.find((a) => a.id === id);
}

export interface DashboardOverview {
  host: string;
  os: string;
  kernel: string;
  uptime: string;
}

export interface DashboardDisk {
  mount: string;
  usedGb: number;
  totalGb: number;
  pct: number;
}

export interface DashboardMem {
  totalGb: number;
  usedGb: number;
  swapTotalGb: number;
  swapUsedGb: number;
}

export interface DashboardProc {
  user: string;
  pid: number;
  cpu: number;
  mem: number;
  cmd: string;
}

export interface DashboardService {
  name: string;
  desc: string;
}

export interface DashboardPort {
  proto: string;
  addr: string;
  proc: string;
}

export interface DashboardLog {
  t: string;
  text: string;
  level: string;
}

export interface DashboardData {
  overview: DashboardOverview;
  disks: DashboardDisk[];
  mem: DashboardMem;
  procs: DashboardProc[];
  services: DashboardService[];
  ports: DashboardPort[];
  logs: DashboardLog[];
}

const LINUX_DASHBOARD_CMD = [
  "printf '__OVERVIEW__\\n'",
  "hostname",
  "uname -sr",
  "( . /etc/os-release 2>/dev/null && printf '%s\\n' \"$PRETTY_NAME\" ) || printf 'Linux\\n'",
  "uptime -p 2>/dev/null || uptime",
  "printf '__DISK__\\n'",
  "df -Pk 2>/dev/null",
  "printf '__MEM__\\n'",
  "grep -E '^(MemTotal|MemFree|MemAvailable|SwapTotal|SwapFree):' /proc/meminfo 2>/dev/null",
  "printf '__PROC__\\n'",
  "ps -eo user,pid,%cpu,%mem,args --sort=-%cpu 2>/dev/null | head -n 7",
  "printf '__SVC__\\n'",
  "systemctl list-units --type=service --state=running --no-pager --no-legend 2>/dev/null | head -n 6",
  "printf '__PORT__\\n'",
  "ss -tulnH 2>/dev/null | head -n 6",
  "printf '__LOG__\\n'",
  "journalctl -n 6 --no-pager -o short-iso 2>/dev/null | tail -n 6",
].join("; ");

const WINDOWS_DASHBOARD_CMD = [
  "$ErrorActionPreference='SilentlyContinue'",
  "$os=Get-CimInstance Win32_OperatingSystem",
  "$disks=Get-PSDrive -PSProvider FileSystem | ForEach-Object { [pscustomobject]@{mount=$_.Name+':';usedGb=[math]::Round(($_.Used/1GB),1);totalGb=[math]::Round((($_.Used+$_.Free)/1GB),1);pct=if(($_.Used+$_.Free) -gt 0){[math]::Round(100*$_.Used/($_.Used+$_.Free),0)}else{0}} }",
  "$mem=[pscustomobject]@{totalGb=[math]::Round($os.TotalVisibleMemorySize/1MB,1);usedGb=[math]::Round(($os.TotalVisibleMemorySize-$os.FreePhysicalMemory)/1MB,1);swapTotalGb=0;swapUsedGb=0}",
  "$procs=Get-Process | Sort-Object CPU -Descending | Select-Object -First 5 | ForEach-Object { [pscustomobject]@{user=$_.ProcessName;pid=$_.Id;cpu=[math]::Round($_.CPU,1);mem=0;cmd=$_.ProcessName} }",
  "$svc=Get-Service | Where-Object Status -eq Running | Select-Object -First 5 | ForEach-Object { [pscustomobject]@{name=$_.Name;desc=$_.DisplayName} }",
  "$ports=Get-NetTCPConnection -State Listen | Select-Object -First 5 | ForEach-Object { [pscustomobject]@{proto='tcp';addr=($_.LocalAddress+':'+$_.LocalPort);proc=[string]$_.OwningProcess} }",
  "$logs=Get-WinEvent -LogName System -MaxEvents 5 | ForEach-Object { $lv=if($_.LevelDisplayName -match 'Error'){'error'}elseif($_.LevelDisplayName -match 'Warning'){'warn'}else{'info'}; [pscustomobject]@{t=$_.TimeCreated.ToString('HH:mm:ss');text=($_.LevelDisplayName+' '+$_.ProviderName+': '+(($_.Message -split \"`n\")[0]));level=$lv} }",
  "$j=[pscustomobject]@{overview=[pscustomobject]@{host=$env:COMPUTERNAME;os=$os.Caption;kernel=$os.Version;uptime=('up '+[math]::Round((New-TimeSpan -Start $os.LastBootUpTime).TotalDays,0)+' days')};disks=@($disks);mem=$mem;procs=@($procs);services=@($svc);ports=@($ports);logs=@($logs)} | ConvertTo-Json -Depth 6 -Compress",
  "$b=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($j))",
  "while ($b.Length -gt 0) { Write-Output $b.Substring(0, [Math]::Min(100, $b.Length)); $b = $b.Substring([Math]::Min(100, $b.Length)) }",
].join("; ");

export function dashboardCommand(osName: string): string {
  return osName === "windows" ? WINDOWS_DASHBOARD_CMD : LINUX_DASHBOARD_CMD;
}

function splitSections(text: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  let cur = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    const m = /^__([A-Z]+)__$/.exec(line);
    if (m) {
      cur = m[1].toLowerCase();
      out[cur] = [];
      continue;
    }
    if (cur) out[cur].push(line);
  }
  return out;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function parseOverviewLines(lines: string[]): DashboardOverview {
  return {
    host: (lines[0] ?? "").trim() || "—",
    kernel: (lines[1] ?? "").trim() || "—",
    os: (lines[2] ?? "").trim() || "—",
    uptime: (lines[3] ?? "").trim() || "—",
  };
}

function parseDisks(lines: string[]): DashboardDisk[] {
  const out: DashboardDisk[] = [];
  for (const line of lines.slice(1)) {
    const p = line.trim().split(/\s+/);
    if (p.length < 6) continue;
    const totalKb = Number(p[1]);
    const usedKb = Number(p[2]);
    if (!Number.isFinite(totalKb) || totalKb <= 0) continue;
    const pct = Number(String(p[4]).replace("%", ""));
    out.push({
      mount: p.slice(5).join(" "),
      usedGb: round1(usedKb / 1024 / 1024),
      totalGb: round1(totalKb / 1024 / 1024),
      pct: Number.isFinite(pct) ? pct : Math.round((usedKb / totalKb) * 100),
    });
    if (out.length >= 6) break;
  }
  return out;
}

function parseMem(lines: string[]): DashboardMem {
  const kv: Record<string, number> = {};
  for (const line of lines) {
    const m = /^(\w+):\s+(\d+)\s+kB/.exec(line);
    if (m) kv[m[1]] = Number(m[2]);
  }
  const total = kv.MemTotal ?? 0;
  const avail = kv.MemAvailable ?? kv.MemFree ?? 0;
  const swapTotal = kv.SwapTotal ?? 0;
  const swapFree = kv.SwapFree ?? 0;
  const toGb = (kb: number) => round1(kb / 1024 / 1024);
  return {
    totalGb: toGb(total),
    usedGb: toGb(Math.max(0, total - avail)),
    swapTotalGb: toGb(swapTotal),
    swapUsedGb: toGb(Math.max(0, swapTotal - swapFree)),
  };
}

function parseProcs(lines: string[]): DashboardProc[] {
  const out: DashboardProc[] = [];
  for (const line of lines) {
    const m = /^(\S+)\s+(\d+)\s+([\d.]+)\s+([\d.]+)\s+(.+)$/.exec(line.trim());
    if (!m) continue;
    if (m[1] === "USER") continue;
    out.push({ user: m[1], pid: Number(m[2]), cpu: Number(m[3]), mem: Number(m[4]), cmd: m[5] });
    if (out.length >= 5) break;
  }
  return out;
}

function parseServices(lines: string[]): DashboardService[] {
  const out: DashboardService[] = [];
  for (const line of lines) {
    const p = line.trim().split(/\s+/);
    if (p.length < 2 || p[0] === "UNIT") continue;
    const desc = p.length >= 5 ? p.slice(4).join(" ") : p.slice(1).join(" ");
    out.push({ name: p[0], desc });
    if (out.length >= 5) break;
  }
  return out;
}

function parsePorts(lines: string[]): DashboardPort[] {
  const out: DashboardPort[] = [];
  for (const line of lines) {
    const p = line.trim().split(/\s+/);
    if (p.length < 5 || p[0] === "Netid") continue;
    out.push({ proto: p[0], addr: p[4], proc: "" });
    if (out.length >= 5) break;
  }
  return out;
}

function logLevel(text: string): string {
  if (/error|fail|fatal/i.test(text)) return "error";
  if (/warn/i.test(text)) return "warn";
  return "info";
}

function parseLogs(lines: string[]): DashboardLog[] {
  const out: DashboardLog[] = [];
  for (const line of lines) {
    const s = line.trim();
    if (!s) continue;
    const m = /^\S*T(\d\d:\d\d:\d\d)\S*\s+\S+\s+(.*)$/.exec(s);
    const text = m ? m[2] : s;
    out.push({ t: m ? m[1] : "", text, level: logLevel(text) });
  }
  return out;
}

function parseLinuxDashboard(text: string): DashboardData {
  const sec = splitSections(text);
  return {
    overview: parseOverviewLines(sec.overview ?? []),
    disks: parseDisks(sec.disk ?? []),
    mem: parseMem(sec.mem ?? []),
    procs: parseProcs(sec.proc ?? []),
    services: parseServices(sec.svc ?? []),
    ports: parsePorts(sec.port ?? []),
    logs: parseLogs(sec.log ?? []),
  };
}

function asArr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : v ? [v] : [];
}

function strOf(v: unknown, d = ""): string {
  return typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : d;
}

function winDisks(raw: unknown): DashboardDisk[] {
  return asArr(raw).map((x) => {
    const o = (x ?? {}) as Record<string, unknown>;
    return {
      mount: strOf(o.mount),
      usedGb: Number(o.usedGb) || 0,
      totalGb: Number(o.totalGb) || 0,
      pct: Number(o.pct) || 0,
    };
  });
}

function parseWindowsDashboard(text: string): DashboardData {
  const empty: DashboardData = {
    overview: { host: "—", os: "—", kernel: "—", uptime: "—" },
    disks: [],
    mem: { totalGb: 0, usedGb: 0, swapTotalGb: 0, swapUsedGb: 0 },
    procs: [],
    services: [],
    ports: [],
    logs: [],
  };
  let root: Record<string, unknown>;
  try {
    root = JSON.parse(decodeB64Text(text).trim()) as Record<string, unknown>;
  } catch {
    return empty;
  }
  const ov = (root.overview ?? {}) as Record<string, unknown>;
  const mem = (root.mem ?? {}) as Record<string, unknown>;
  return {
    overview: {
      host: strOf(ov.host, "—"),
      os: strOf(ov.os, "—"),
      kernel: strOf(ov.kernel, "—"),
      uptime: strOf(ov.uptime, "—"),
    },
    disks: winDisks(root.disks),
    mem: {
      totalGb: Number(mem.totalGb) || 0,
      usedGb: Number(mem.usedGb) || 0,
      swapTotalGb: Number(mem.swapTotalGb) || 0,
      swapUsedGb: Number(mem.swapUsedGb) || 0,
    },
    procs: asArr(root.procs).map((x) => {
      const o = x as Record<string, unknown>;
      return {
        user: strOf(o.user),
        pid: Number(o.pid) || 0,
        cpu: Number(o.cpu) || 0,
        mem: Number(o.mem) || 0,
        cmd: strOf(o.cmd),
      };
    }),
    services: asArr(root.services).map((x) => {
      const o = x as Record<string, unknown>;
      return { name: strOf(o.name), desc: strOf(o.desc) };
    }),
    ports: asArr(root.ports).map((x) => {
      const o = x as Record<string, unknown>;
      return { proto: strOf(o.proto, "tcp"), addr: strOf(o.addr), proc: strOf(o.proc) };
    }),
    logs: asArr(root.logs).map((x) => {
      const o = x as Record<string, unknown>;
      return { t: strOf(o.t), text: strOf(o.text), level: strOf(o.level, "info") };
    }),
  };
}

export function parseDashboard(osName: string, text: string): DashboardData {
  return osName === "windows" ? parseWindowsDashboard(text) : parseLinuxDashboard(text);
}
