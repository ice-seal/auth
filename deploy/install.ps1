# AuthSys 一键安装（Windows）。在「以管理员身份运行」的 PowerShell 里执行：
#
#   irm __AUTHSYS_BASE_URL__/install.ps1 -OutFile $env:TEMP\authsys-install.ps1; powershell -ExecutionPolicy Bypass -File $env:TEMP\authsys-install.ps1
#
# 带参数就加在最后，例如 ... -File $env:TEMP\authsys-install.ps1 -Port 8080
# 用本地的发布包（不联网下载）：powershell -ExecutionPolicy Bypass -File .\install.ps1 -Package .\authsys-1.0.0.tar.gz
#
# 它做的事：装一份独立的 Node.js 到 <安装目录>\runtime → 放好程序 → 注册开机启动的计划任务（崩溃自动重启，
# 以低权限的 LOCAL SERVICE 账号运行）和每天 3 点的自动备份 → 开防火墙端口 → 启动 → 打印安装向导的地址。
# 剩下的（管理员账号、验证码、备份口令、第一个应用）在浏览器里的安装向导设置。
#
# 已经装过的机器再执行一次就是升级：先备份数据目录、停服务、换程序、启动、健康检查；换程序时出错会把旧版本放回去重新启动。
# 卸载：加 -Uninstall（数据目录和升级时留下的备份 upgrade-backups 保留，除非再加 -RemoveData）。
#
# 参数：
#   -Dir <目录>          安装目录，默认 C:\AuthSys
#   -Port <端口>         服务端口，默认 80（只在首次安装时生效；之后改 <安装目录>\server\.env 里的 PORT）
#   -Package <文件>      用本地的发布包，不下载
#   -NodeMirror <地址>   Node.js 下载源，默认 https://nodejs.org/dist；国内可用 https://npmmirror.com/mirrors/node
#   -SkipChecksum        下载地址上没有 .sha256 校验文件时也继续装（默认会停下来；用 -Package 本地文件时不校验）
param(
  [string]$Dir = 'C:\AuthSys',
  [int]$Port = 80,
  [string]$Package = '',
  [string]$NodeMirror = '',
  [string]$BaseUrl = '',
  [switch]$SkipChecksum,
  [switch]$Uninstall,
  [switch]$RemoveData
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # Windows PowerShell 5.1 显示下载进度条会让下载慢很多倍
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

if (-not $BaseUrl) { $BaseUrl = if ($env:AUTHSYS_BASE_URL) { $env:AUTHSYS_BASE_URL } else { '__AUTHSYS_BASE_URL__' } }
if (-not $NodeMirror) { $NodeMirror = if ($env:NODE_MIRROR) { $env:NODE_MIRROR } else { 'https://nodejs.org/dist' } }
$NodeMajor = 24
$TaskName = 'AuthSys'
$BackupTaskName = 'AuthSys Backup'
$FirewallRule = 'AuthSys'
# 发布包里的程序目录：安装、升级时整个换掉（升级时旧的先挪到 upgrade-backups\<时间>\old）
$ProgramDirs = 'server\dist', 'server\node_modules', 'server\scripts', 'admin-web\dist', 'deploy', 'docs'

function Say($msg) { Write-Host ''; Write-Host "== $msg" -ForegroundColor Cyan }
function Fail($msg) { throw $msg }

# 用 SID 找账号名，中文版系统里账号名可能被本地化
function Get-AccountName($sid) { (New-Object System.Security.Principal.SecurityIdentifier $sid).Translate([System.Security.Principal.NTAccount]).Value }

function Get-File($url, $out) {
  for ($i = 1; $i -le 3; $i++) {
    try { Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $out; return } catch { if ($i -eq 3) { throw "下载失败：$url（$($_.Exception.Message)）" }; Start-Sleep -Seconds 2 }
  }
}

function Test-Health($port) {
  try { return (Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$port/healthz" -TimeoutSec 3).StatusCode -eq 200 } catch { return $false }
}

function Wait-Health($port, $seconds) {
  for ($i = 0; $i -lt $seconds; $i++) { if (Test-Health $port) { return $true }; Start-Sleep -Seconds 1 }
  return $false
}

function Get-EnvPort($dir) {
  $f = Join-Path $dir 'server\.env'
  if (Test-Path $f) {
    foreach ($line in Get-Content $f) { if ($line -match '^\s*PORT\s*=\s*"?(\d+)"?\s*$') { return [int]$Matches[1] } }
  }
  return 8080
}

# 解 tar.gz：用刚装好的 node 解（Windows Server 2016 没有 tar.exe），只支持发布包用到的普通文件和目录
$UntarJs = @'
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const [src, dest, strip] = process.argv.slice(2);
const buf = zlib.gunzipSync(fs.readFileSync(src));
const str = (b, s, l) => { const x = b.subarray(s, s + l); const z = x.indexOf(0); return (z < 0 ? x : x.subarray(0, z)).toString('utf8'); };
let off = 0, longName = null, paxPath = null;
const root = path.resolve(dest);
while (off + 512 <= buf.length) {
  const h = buf.subarray(off, off + 512);
  if (h.every((b) => b === 0)) break;
  const size = parseInt(str(h, 124, 12).trim() || '0', 8);
  const type = String.fromCharCode(h[156] || 48);
  const body = buf.subarray(off + 512, off + 512 + size);
  off += 512 + Math.ceil(size / 512) * 512;
  if (type === 'L') { longName = str(body, 0, body.length); continue; }
  if (type === 'x') { const m = /\d+ path=([^\n]*)\n/.exec(body.toString('utf8')); paxPath = m ? m[1] : null; continue; }
  if (type === 'g') continue;
  const prefix = str(h, 345, 155);
  let name = paxPath || longName || (prefix ? prefix + '/' : '') + str(h, 0, 100);
  longName = paxPath = null;
  const parts = name.split('/').filter(Boolean).slice(Number(strip || 0));
  if (!parts.length) continue;
  const target = path.resolve(root, ...parts);
  if (target !== root && !target.startsWith(root + path.sep)) throw new Error('发布包里有越界的路径：' + name);
  if (type === '5') fs.mkdirSync(target, { recursive: true });
  else if (type === '0' || type === '7') { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, body); }
}
'@

function Expand-TarGz($node, $src, $dest) {
  $js = Join-Path $env:TEMP "authsys-untar-$PID.js"
  [IO.File]::WriteAllText($js, $UntarJs, (New-Object Text.UTF8Encoding $false))
  try {
    & $node $js $src $dest 1
    if ($LASTEXITCODE -ne 0) { Fail "发布包解不开" }
  } finally { Remove-Item $js -Force -ErrorAction SilentlyContinue }
}

function Install-Node($dir, $work) {
  $arch = switch ($env:PROCESSOR_ARCHITECTURE) { 'AMD64' { 'x64' } 'ARM64' { 'arm64' } default { Fail "不支持的 CPU 架构：$env:PROCESSOR_ARCHITECTURE" } }
  Say "安装 Node.js $NodeMajor（放在 $dir\runtime，不影响系统）"
  $sums = Join-Path $work 'SHASUMS256.txt'
  try { Get-File "$NodeMirror/latest-v$NodeMajor.x/SHASUMS256.txt" $sums } catch { Fail "下载 Node.js 版本列表失败（$NodeMirror）。国内服务器可以加 -NodeMirror https://npmmirror.com/mirrors/node" }
  $line = Get-Content $sums | Where-Object { $_ -match " node-v$NodeMajor\.\d+\.\d+-win-$arch\.zip$" } | Select-Object -First 1
  if (-not $line) { Fail "版本列表里没有 win-$arch 的 Node.js $NodeMajor" }
  $sum, $file = $line -split '\s+', 2
  Write-Host "下载 $file"
  $zip = Join-Path $work $file
  Get-File "$NodeMirror/latest-v$NodeMajor.x/$file" $zip
  if ((Get-FileHash $zip -Algorithm SHA256).Hash.ToLower() -ne $sum.ToLower()) { Fail 'Node.js 安装包校验失败，请重试' }
  $tmp = Join-Path $work 'node-unzip'
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory($zip, $tmp)
  $inner = Get-ChildItem $tmp -Directory | Select-Object -First 1
  if (Test-Path "$dir\runtime") { Remove-Item "$dir\runtime" -Recurse -Force }
  Move-Item $inner.FullName "$dir\runtime"
  Write-Host "Node.js $(& "$dir\runtime\node.exe" -v)"
}

function Get-Release($work, $node) {
  Say '准备发布包'
  $tgz = Join-Path $work 'authsys.tar.gz'
  if ($Package) {
    if (-not (Test-Path $Package)) { Fail "找不到发布包 $Package" }
    Copy-Item $Package $tgz
    Write-Host "用本地文件 $Package"
  } else {
    if (-not $BaseUrl -or $BaseUrl.StartsWith('__AUTHSYS_BASE_URL')) { Fail '这个脚本里没有下载地址。请用 -Package 指定发布包，或者加 -BaseUrl <下载地址>' }
    Write-Host "下载 $BaseUrl/authsys-latest.tar.gz"
    Get-File "$BaseUrl/authsys-latest.tar.gz" $tgz
    if ($SkipChecksum) { Write-Host '（-SkipChecksum：不核对发布包的 sha256）' }
    else {
      # scripts/package.mjs 每次都会生成 .sha256，下载地址上没有它说明文件没传全，不能当成「不用校验」
      $shaFile = Join-Path $work 'pkg.sha256'
      $shaError = ''
      try { Get-File "$BaseUrl/authsys-latest.tar.gz.sha256" $shaFile } catch { $shaError = $_.Exception.Message }
      if ($shaError) { Fail "下载不到校验文件，没法确认发布包是完整的（$shaError）。请把 release 里的 .sha256 一起传上去；确认发布包来源可靠、就是不想校验的话，加 -SkipChecksum" }
      $want = ("$(Get-Content $shaFile -Raw)".Trim() -split '\s+')[0].ToLower()
      if ($want -notmatch '^[0-9a-f]{64}$') { Fail "校验文件 $BaseUrl/authsys-latest.tar.gz.sha256 的内容不是 sha256 值。请重新上传 release 里的 .sha256" }
      if ((Get-FileHash $tgz -Algorithm SHA256).Hash.ToLower() -ne $want) { Fail '发布包校验失败（sha256 不一致），可能下载不完整或被篡改。请重试' }
      Write-Host 'sha256 校验通过'
    }
  }
  $rel = Join-Path $work 'release'
  New-Item -ItemType Directory -Force $rel | Out-Null
  Expand-TarGz $node $tgz $rel
  foreach ($f in 'server\dist\index.js', 'admin-web\dist\index.html', 'server\node_modules') {
    if (-not (Test-Path (Join-Path $rel $f))) { Fail "发布包不完整（缺 $f）。请用 node scripts/package.mjs 打包" }
  }
  $ver = if (Test-Path "$rel\VERSION") { (Get-Content "$rel\VERSION" -Raw).Trim() } else { '?' }
  Write-Host "版本 $ver"
  return @{ Dir = $rel; Version = $ver }
}

function Stop-AuthSys($dir) {
  if (Test-Path "$dir\runtime\node.exe") { & "$dir\runtime\node.exe" "$dir\deploy\windows\ctl.mjs" stop | Write-Host }
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
}

function Register-AuthSysTasks($dir) {
  $svc = Get-AccountName 'S-1-5-19'   # LOCAL SERVICE
  $node = "$dir\runtime\node.exe"
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
  $principal = New-ScheduledTaskPrincipal -UserId $svc -LogonType ServiceAccount
  $action = New-ScheduledTaskAction -Execute $node -Argument "`"$dir\deploy\windows\service.mjs`"" -WorkingDirectory "$dir\server"
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger (New-ScheduledTaskTrigger -AtStartup) -Principal $principal -Settings $settings `
    -Description 'AuthSys 网络验证服务端（由 AuthSys 安装脚本注册）' -Force | Out-Null

  $bsettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 2)
  $baction = New-ScheduledTaskAction -Execute $node -Argument 'scripts\backup.mjs' -WorkingDirectory "$dir\server"
  Register-ScheduledTask -TaskName $BackupTaskName -Action $baction -Trigger (New-ScheduledTaskTrigger -Daily -At 3am) -Principal $principal -Settings $bsettings `
    -Description 'AuthSys 每日备份到 server\data\backups（由 AuthSys 安装脚本注册）' -Force | Out-Null
}

# 安装目录：只有 SYSTEM 和管理员能改，服务账号只读；数据目录服务账号可写，其他人一律不能读（里面有全部卡密）
function Set-AuthSysAcl($dir) {
  & icacls $dir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-19:(OI)(CI)RX' /T /C /Q | Out-Null
  & icacls "$dir\server\data" /grant:r '*S-1-5-19:(OI)(CI)M' /T /C /Q | Out-Null
}

function Write-Cmd($dir) {
  $cmd = @"
@echo off
rem AuthSys 服务控制（由安装脚本生成）。用管理员身份运行：authsys start ^| stop ^| restart ^| status ^| log
chcp 65001 >nul
set "ROOT=%~dp0"
if /i "%~1"=="start" ( schtasks /Run /TN "$TaskName" >nul && echo 已启动 & exit /b )
if /i "%~1"=="stop" ( "%ROOT%runtime\node.exe" "%ROOT%deploy\windows\ctl.mjs" stop & exit /b )
if /i "%~1"=="restart" ( "%ROOT%runtime\node.exe" "%ROOT%deploy\windows\ctl.mjs" restart & exit /b )
if /i "%~1"=="status" ( "%ROOT%runtime\node.exe" "%ROOT%deploy\windows\ctl.mjs" status & exit /b )
if /i "%~1"=="log" ( powershell -NoProfile -Command "Get-Content -LiteralPath '%ROOT%server\data\logs\server.log' -Tail 60 -Wait -Encoding UTF8" & exit /b )
echo 用法：authsys start ^| stop ^| restart ^| status ^| log
"@
  [IO.File]::WriteAllText("$dir\authsys.cmd", ($cmd -replace "`r?`n", "`r`n"), (New-Object Text.UTF8Encoding $false))
}

function Copy-Program($rel, $dir) {
  foreach ($d in $ProgramDirs) {
    if (Test-Path "$rel\$d") {
      # Copy-Item 往已经存在的目录上复制会在里面再套一层（deploy\deploy\...），旧文件一个也换不掉。
      # 所以目标还在的话先删掉，再整个复制过去
      if (Test-Path "$dir\$d") { Remove-Item "$dir\$d" -Recurse -Force }
      New-Item -ItemType Directory -Force (Split-Path "$dir\$d") | Out-Null
      Copy-Item "$rel\$d" "$dir\$d" -Recurse -Force
    }
  }
  foreach ($f in 'server\package.json', 'server\package-lock.json', 'server\.env.example', 'VERSION') {
    if (Test-Path "$rel\$f") { Copy-Item "$rel\$f" "$dir\$f" -Force }
  }
}

# 升级时换文件出了错（新版本还没启动过，数据没动）：把挪走的旧程序目录放回原处。全部放回去了返回 $true
function Restore-OldProgram($dir, $keep, $moved) {
  $ok = $true
  foreach ($d in $moved) {
    try {
      $old = "$keep\old\$($d -replace '\\', '-')"
      if (-not (Test-Path $old)) { throw "$old 不见了" }
      if (Test-Path "$dir\$d") { Remove-Item "$dir\$d" -Recurse -Force }
      Move-Item $old "$dir\$d"
    } catch {
      $ok = $false
      Write-Host "  没能把 $d 放回去：$($_.Exception.Message)" -ForegroundColor Red
    }
  }
  return $ok
}

# 是不是 AuthSys 的安装目录（卸载要整个删目录，先认清楚再动手）。只剩数据的目录（上次卸载时保留的）也算
function Test-AuthSysDir($dir) {
  if (Test-Path "$dir\deploy\windows\service.mjs") { return $true }
  if (Test-Path "$dir\server\data\authsys.db") { return $true }
  $pkg = "$dir\server\package.json"
  if ((Test-Path "$dir\VERSION") -and (Test-Path $pkg) -and ("$(Get-Content $pkg -Raw)" -match '"name"\s*:\s*"authsys-server"')) { return $true }
  return $false
}

# 当前目录在安装目录里面的话（比如就在 <安装目录>\deploy 里运行本脚本），那一层目录挪不走也删不掉，先退出来
function Exit-InstallDir($dir) {
  foreach ($p in (Get-Location).ProviderPath, [Environment]::CurrentDirectory) {
    if ("$p\".StartsWith("$dir\", [StringComparison]::OrdinalIgnoreCase)) {
      Set-Location $env:TEMP
      [Environment]::CurrentDirectory = $env:TEMP
      return
    }
  }
}

function Show-Done($dir, $port, $ver) {
  $code = ''
  $codeFile = "$dir\server\data\install.code"
  for ($i = 0; $i -lt 10 -and -not (Test-Path $codeFile); $i++) { Start-Sleep -Milliseconds 500 }
  if (Test-Path $codeFile) { $code = (Get-Content $codeFile -Raw).Trim() }
  $ip = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } | Select-Object -First 1).IPAddress
  $hostPart = if ($ip) { $ip } else { '<服务器IP>' }
  if ($port -ne 80) { $hostPart = "${hostPart}:$port" }
  Write-Host ''
  Write-Host "✔ AuthSys $ver 已安装并启动" -ForegroundColor Green
  Write-Host ''
  if ($code) {
    Write-Host '  下一步：用浏览器打开下面的地址，在安装向导里设置管理员账号等（几分钟就好）'
    Write-Host ''
    Write-Host "    http://$hostPart/admin/#/install?code=$code" -ForegroundColor White
    Write-Host ''
    Write-Host "  安装码：$code"
    if ($ip -match '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)') { Write-Host '  上面的 IP 是内网地址：云服务器请换成控制台里的公网 IP。' }
    Write-Host "  打不开的话，检查云服务器控制台的安全组有没有放行 TCP $port 端口。"
  } else {
    Write-Host "  后台地址：http://$hostPart/admin/"
  }
  Write-Host ''
  Write-Host '  常用命令（管理员身份）：'
  Write-Host "    $dir\authsys.cmd status | restart | stop | start | log"
  Write-Host '    再执行一次安装命令          升级到最新版本（自动备份）'
  Write-Host "  程序在 $dir，数据在 $dir\server\data（每天 3 点自动备份到 data\backups）"
}

# ---------------------------------------------------------------- 主流程
function Main {
  $principal = New-Object Security.Principal.WindowsPrincipal ([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Fail '请在「以管理员身份运行」的 PowerShell 里执行' }
  if ($Dir -notmatch '^[A-Za-z]:\\[A-Za-z0-9_.\\ -]*$') { Fail "安装目录只能用英文、数字和 _ . - 空格：$Dir" }
  $Dir = $Dir.TrimEnd('\')

  if ($Uninstall) {
    # 卸载要整个删目录：-Dir 写错了（指到别的目录）的话，在动任何东西之前停下来
    if (-not (Test-AuthSysDir $Dir)) { Fail "$Dir 不像是 AuthSys 的安装目录（里面没有 deploy\windows\service.mjs，也没有 server\data\authsys.db），什么都没有动。请用 -Dir 指定实际的安装目录" }
    Say "卸载 $Dir"
    Stop-AuthSys $Dir
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $BackupTaskName -Confirm:$false -ErrorAction SilentlyContinue
    Remove-NetFirewallRule -DisplayName $FirewallRule -ErrorAction SilentlyContinue
    Exit-InstallDir $Dir
    if ($RemoveData) { Remove-Item $Dir -Recurse -Force -ErrorAction SilentlyContinue; Write-Host "已删除 $Dir（包括数据）" }
    else {
      # upgrade-backups 里是历次升级前的数据副本，和数据目录一样留着
      Get-ChildItem $Dir -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -notin 'server', 'upgrade-backups' } | Remove-Item -Recurse -Force
      Get-ChildItem "$Dir\server" -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -notin 'data', '.env' } | Remove-Item -Recurse -Force
      Write-Host "已卸载。数据保留在 $Dir\server\data（连同 server\.env），重新安装时会接着用；不要了就手动删掉 $Dir"
      if (Test-Path "$Dir\upgrade-backups") { Write-Host "历次升级前的数据副本也留着：$Dir\upgrade-backups（确认不需要的可以手动删掉）" }
    }
    return
  }

  $work = Join-Path $env:TEMP "authsys-install-$PID"
  New-Item -ItemType Directory -Force $work | Out-Null
  try {
    $upgrade = (Test-Path "$Dir\server\dist\index.js") -and (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)
    New-Item -ItemType Directory -Force $Dir | Out-Null
    if (-not (Test-Path "$Dir\runtime\node.exe")) { Install-Node $Dir $work }
    $node = "$Dir\runtime\node.exe"
    $release = Get-Release $work $node
    $rel = $release.Dir

    if ($upgrade) {
      $oldVer = if (Test-Path "$Dir\VERSION") { (Get-Content "$Dir\VERSION" -Raw).Trim() } else { '?' }
      $port = Get-EnvPort $Dir
      $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
      $keep = "$Dir\upgrade-backups\$stamp"
      Say "检测到已经安装（$oldVer），升级到 $($release.Version)"
      Say '1/4 停服务'
      Stop-AuthSys $Dir
      # 从这里到新版本启动之前，不管哪一步出错，数据目录都没有动过：把挪走的旧程序放回去、重新启动旧版本就回到了升级前
      $moved = @()
      try {
        Say "2/4 备份数据目录到 $keep\data（不含 backups）"
        New-Item -ItemType Directory -Force $keep | Out-Null
        & robocopy "$Dir\server\data" "$keep\data" /E /XD backups /NFL /NDL /NJH /NJS /NP | Out-Null
        if ($LASTEXITCODE -ge 8) { Fail "备份数据目录失败（robocopy $LASTEXITCODE）" }
        if (Test-Path "$Dir\server\.env") { Copy-Item "$Dir\server\.env" "$keep\env" }
        Say "3/4 换文件（旧程序挪到 $keep\old）"
        New-Item -ItemType Directory -Force "$keep\old" | Out-Null
        Exit-InstallDir $Dir
        foreach ($d in $ProgramDirs) {
          if (Test-Path "$Dir\$d") { Move-Item "$Dir\$d" "$keep\old\$($d -replace '\\', '-')"; $moved += $d }
        }
        Copy-Program $rel $Dir
        Write-Cmd $Dir
        Register-AuthSysTasks $Dir
        Set-AuthSysAcl $Dir
        Say '4/4 启动并等待健康检查'
        Start-ScheduledTask -TaskName $TaskName
      } catch {
        $why = $_.Exception.Message
        Write-Host ''
        Write-Host "✘ 升级中断：$why" -ForegroundColor Red
        Write-Host '  新版本还没有启动过，数据目录没有动。正在把旧版本的程序放回去并重新启动……'
        Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        $restored = Restore-OldProgram $Dir $keep $moved
        if ($restored) {
          Start-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
          if (Wait-Health $port 60) { Write-Host "  旧版本（$oldVer）已重新启动，线上和升级前一样。" }
          else { Write-Host "  旧版本的程序已经放回原处，但 60 秒内没有通过健康检查。日志：$Dir\server\data\logs\server.log；可以再试 $Dir\authsys.cmd start" -ForegroundColor Red }
        } else {
          Write-Host '  有目录没能放回去，服务现在是停着的。请手动处理：' -ForegroundColor Red
          Write-Host "    1) 把 $keep\old 里的目录挪回原处（先删掉那里的同名目录）：server-dist → server\dist，server-node_modules → server\node_modules，"
          Write-Host '       server-scripts → server\scripts，admin-web-dist → admin-web\dist，deploy → deploy，docs → docs'
          Write-Host "    2) $Dir\authsys.cmd start"
        }
        Write-Host "  升级前的数据副本在 $keep\data（数据目录没有动过，一般用不上）。"
        Fail '升级没有完成（原因见上）。解决之后再执行一次安装命令'
      }
      if (-not (Wait-Health $port 90)) {
        Write-Host "服务没有通过健康检查。日志：$Dir\server\data\logs\server.log" -ForegroundColor Red
        Write-Host '新版本已经启动过，可能已经改了数据库结构，所以没有自动回退。回到升级前：'
        Write-Host "  1) $Dir\authsys.cmd stop"
        Write-Host "  2) 把 $keep\old 里的目录挪回原处（先删掉那里的同名目录）：server-dist → server\dist，server-node_modules → server\node_modules，"
        Write-Host '     server-scripts → server\scripts，admin-web-dist → admin-web\dist，deploy → deploy，docs → docs'
        Write-Host "  3) 数据库结构可能已经升级：把 $Dir\server\data 改名，再把 $keep\data 复制回 $Dir\server\data"
        Write-Host "  4) $Dir\authsys.cmd start"
        Fail '升级没有完成'
      }
      Write-Host ''
      Write-Host "✔ 升级完成：$oldVer → $($release.Version)" -ForegroundColor Green
      Write-Host "  升级前的数据和程序在 $keep（确认没问题后可以删掉）"
      return
    }

    Say "首次安装到 $Dir（端口 $Port）"
    if (Test-Path "$Dir\server\dist") { Fail "$Dir\server 已经存在但没有注册服务。换一个 -Dir，或者确认没用后删掉再装" }
    if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) { Fail "端口 $Port 已经被占用（可能是 IIS）。换一个：加 -Port 8080" }
    Copy-Program $rel $Dir
    New-Item -ItemType Directory -Force "$Dir\server\data" | Out-Null
    if (-not (Test-Path "$Dir\server\.env")) {
      $envText = "# 由安装脚本生成。完整的可选项见同目录的 .env.example；改了以后执行 authsys.cmd restart`r`n" +
                 "# 管理员、验证码、备份口令在第一次打开后台时的安装向导里设置（保存在 data\settings.env）`r`n" +
                 "HOST=0.0.0.0`r`nPORT=$Port`r`n"
      [IO.File]::WriteAllText("$Dir\server\.env", $envText, (New-Object Text.UTF8Encoding $false))
    } else { $Port = Get-EnvPort $Dir }
    Write-Cmd $Dir
    Set-AuthSysAcl $Dir

    Say '注册开机启动的计划任务和每日备份'
    Register-AuthSysTasks $Dir
    Remove-NetFirewallRule -DisplayName $FirewallRule -ErrorAction SilentlyContinue
    New-NetFirewallRule -DisplayName $FirewallRule -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow | Out-Null
    Write-Host "Windows 防火墙：已放行 TCP $Port"

    Say '启动并等待服务就绪'
    Start-ScheduledTask -TaskName $TaskName
    if (-not (Wait-Health $Port 60)) {
      if (Test-Path "$Dir\server\data\logs\server.log") { Get-Content "$Dir\server\data\logs\server.log" -Tail 40 -Encoding UTF8 }
      Fail "服务没有启动起来，上面是日志（$Dir\server\data\logs\server.log）"
    }
    Show-Done $Dir $Port $release.Version
  } finally {
    Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
  }
}

try { Main } catch { Write-Host ''; Write-Host "✘ $($_.Exception.Message)" -ForegroundColor Red; exit 1 }
