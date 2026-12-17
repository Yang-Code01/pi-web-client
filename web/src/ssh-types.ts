/** SSH 对话框与桥端 `/api/ssh*` 的视图类型（与 `bridge/src/ssh*.ts` 对齐）。 */

export interface SshCustomCommand {
  id: string;
  label: string;
  cmd: string;
  confirm: boolean;
}

export interface SshServerView {
  id: string;
  name: string;
  label: string;
  user: string;
  host: string;
  port: number;
  os: string;
  monitor: boolean;
  auth: string;
  keyPath: string;
  hasPassword: boolean;
  hasSudoPassword: boolean;
  commands?: SshCustomCommand[];
  kind?: string;
  logPath?: string;
  modelUrl?: string;
  modelKind?: string;
}

export interface SshServerInput {
  id?: string;
  name?: string;
  label?: string;
  host?: string;
  user?: string;
  port?: number;
  os?: string;
  auth?: string;
  keyPath?: string;
  password?: string;
  sudoPassword?: string;
  clearPassword?: boolean;
  clearSudoPassword?: boolean;
}

export interface SshDashboardOverview {
  host: string;
  os: string;
  kernel: string;
  uptime: string;
}

export interface SshDashboardDisk {
  mount: string;
  usedGb: number;
  totalGb: number;
  pct: number;
}

export interface SshDashboardMem {
  totalGb: number;
  usedGb: number;
  swapTotalGb: number;
  swapUsedGb: number;
}

export interface SshProc {
  user: string;
  pid: number;
  cpu: number;
  mem: number;
  cmd: string;
}

export interface SshService {
  name: string;
  desc: string;
}

export interface SshPort {
  proto: string;
  addr: string;
  proc: string;
}

export interface SshDashLog {
  t: string;
  text: string;
  level: string;
}

export interface SshDashboard {
  overview: SshDashboardOverview;
  disks: SshDashboardDisk[];
  mem: SshDashboardMem;
  procs: SshProc[];
  services: SshService[];
  ports: SshPort[];
  logs: SshDashLog[];
}

export interface SshFileEntry {
  name: string;
  dir: boolean;
  size: number;
  perm: string;
  mtime: number;
}

export interface SshDrive {
  name: string;
  path: string;
  usedGb?: number;
  freeGb?: number;
}

export interface SshExecResult {
  label: string;
  cmd: string;
  output: string;
  exitCode: number;
}

export interface SshActivityEntry {
  at: number;
  tool: string;
  detail: string;
  ok: boolean;
}

export interface SshHistPoint {
  t: number;
  gpu: number[];
  vram: number[];
  cpu: number | null;
  mem: number | null;
  dec: number | null;
  pre: number | null;
  run: number | null;
  wait: number | null;
}

export interface SshMonitorServer {
  id: string;
  label: string;
  host: string;
  user: string;
  status: string;
  err: string;
  last: number;
  gpus: Record<string, unknown>[];
  procs: unknown[];
  load: unknown;
  gpu_err: string;
  log_err: string;
  log_mtime: number;
  hist: SshHistPoint[];
  logs: [number, string][];
  sys: Record<string, unknown> | null;
  sys_static: Record<string, unknown> | null;
  model: Record<string, unknown> | null;
}

export interface SshMonitorSnapshot {
  now: number;
  interval: number;
  servers: SshMonitorServer[];
}

export interface SshFileRead {
  content: string;
  mtime: number;
  size: number;
}
