/**
 * 读 Windows 防火墙的入站规则。走 COM `HNetCfg.FwPolicy2`：不需要管理员，字段也不随系统语言变
 * （`Get-NetFirewallRule` 的过滤器普通用户直接 Access denied）。
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import type { FirewallInfo } from "./reach-verdict.ts";

/** 防火墙按真实映像路径匹配程序：nvm 之类的链接目录要先解开。 */
export function programPath(): string {
  try {
    return fs.realpathSync.native(process.execPath);
  } catch {
    return process.execPath;
  }
}

function script(program: string, port: number): string {
  return `$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$program='${program.replace(/'/g, "''")}'
$port=${port}
$f=New-Object -ComObject HNetCfg.FwPolicy2
$cur=$f.CurrentProfileTypes
# Hyper-V 之类的虚拟网卡常年算「公用」：有域 / 专用网络时只看这两类。
if($cur -band 3){$cur=$cur -band 3}
$on=$false
foreach($p in 1,2,4){if(($cur -band $p) -and $f.FirewallEnabled($p)){$on=$true}}
function HasPort($s){foreach($x in "$s".Split(',')){$r=$x.Split('-');if($r.Count -eq 2){if($port -ge [int]$r[0] -and $port -le [int]$r[1]){return $true}}elseif($x -eq "$port"){return $true}};return $false}
$allow=$false;$block=$false
foreach($r in $f.Rules){
  if($r.Direction -ne 1 -or -not $r.Enabled -or -not ($r.Profiles -band $cur)){continue}
  if($r.Protocol -ne 6 -and $r.Protocol -ne 256){continue}
  if($r.serviceName){continue}
  $app=[Environment]::ExpandEnvironmentVariables("$($r.ApplicationName)")
  $ports="$($r.LocalPorts)"
  if($app){if($app -ine $program -or ($ports -and $ports -ne '*' -and -not (HasPort $ports))){continue}}
  elseif(-not (HasPort $ports)){continue}
  if($r.Action -eq 1){$allow=$true}else{$block=$true}
}
@{allowed=((-not $on) -or ($allow -and -not $block));locked=($f.LocalPolicyModifyState -ne 0);publicNet=[bool]($cur -band 4)}|ConvertTo-Json -Compress`;
}

/** 读不出来（非 Windows / PowerShell 被禁 / 超时）回 null，判定时当「不知道」。 */
export function readFirewall(port: number, log: (msg: string) => void): Promise<FirewallInfo | null> {
  if (process.platform !== "win32") return Promise.resolve(null);
  const encoded = Buffer.from(script(programPath(), port), "utf16le").toString("base64");
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
      { windowsHide: true, timeout: 30_000 },
      (err, stdout) => {
        try {
          if (err) throw new Error(err.message);
          resolve(JSON.parse(stdout.trim()) as FirewallInfo);
        } catch (e) {
          log(`读防火墙规则失败：${(e as Error).message.slice(0, 200)}`);
          resolve(null);
        }
      },
    );
  });
}
