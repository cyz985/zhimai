# 用便携工具链启动 / 打包 Tauri（不占用 C 盘，不依赖全局环境变量）
# 用法：powershell -ExecutionPolicy Bypass -File scripts\tauri.ps1 dev
#       powershell -ExecutionPolicy Bypass -File scripts\tauri.ps1 build
#
# 背景：项目路径含中文，MinGW 的 ld.exe 读不了中文路径，且 360 会拦截项目目录下
# 新生成的 exe，因此工具链与编译产物放在 D 盘的纯英文目录。
param(
  [ValidateSet('dev', 'build')]
  [string]$Mode = 'dev'
)

$ErrorActionPreference = 'Stop'
$projectRoot = Resolve-Path (Join-Path $PSScriptRoot '..')

$toolchainRoot = 'D:\zb\toolchain'
if (-not (Test-Path (Join-Path $toolchainRoot 'rustup'))) {
  throw "未找到便携工具链 $toolchainRoot"
}

$env:CARGO_HOME = Join-Path $toolchainRoot 'cargo'
$env:RUSTUP_HOME = Join-Path $toolchainRoot 'rustup'
$env:RUSTUP_TOOLCHAIN = 'stable-x86_64-pc-windows-gnu'
$env:CARGO_TARGET_DIR = 'D:\zb\target'
$env:TEMP = Join-Path $env:CARGO_TARGET_DIR 'temp'
$env:TMP = $env:TEMP
New-Item -ItemType Directory -Path $env:TEMP -Force | Out-Null
$env:PATH = "$(Join-Path $env:CARGO_HOME 'bin');$(Join-Path $toolchainRoot 'msys64\ucrt64\bin');$env:PATH"

Set-Location $projectRoot

# 把项目根目录的 .env 载入当前进程：Rust 侧只从环境变量读密钥，不解析 .env 文件
$envFile = Join-Path $projectRoot '.env'
if (Test-Path $envFile) {
  Get-Content $envFile | ForEach-Object {
    $line = $_.Trim()
    if ($line -and -not $line.StartsWith('#') -and $line.Contains('=')) {
      $name, $value = $line.Split('=', 2)
      $name = $name.Trim()
      $value = $value.Trim().Trim('"')
      if ($name) { [Environment]::SetEnvironmentVariable($name, $value, 'Process') }
    }
  }
}

if ($Mode -eq 'dev') {
  npm run tauri dev
} else {
  npm run tauri build
}
