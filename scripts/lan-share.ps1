<#
.SYNOPSIS
  Фильмы, музыка, книги и комиксы по домашней сети без интернета и без Tailscale (iPhone, другой компьютер, ТВ).
.DESCRIPTION
  scripts\lan-share.cmd status  - показать, что открыто (ничего не меняет)
  scripts\lan-share.cmd on      - открыть папки ТОЛЬКО ДЛЯ ЧТЕНИЯ одной отдельной учётной записи «semya-media»
  scripts\lan-share.cmd off     - закрыть папки и выключить эту учётную запись

  Что делает «on» (и больше ничего):
    1. Проверяет, что сеть дома отмечена как «Частная». Если она «Общественная» — останавливается и просит
       переключить её самому (Параметры → Сеть → свойства подключения → «Частная»).
    2. Создаёт локальную учётную запись «semya-media» (не администратор, пароль показывается один раз).
    3. Открывает общий доступ (SMB) к папкам медиатеки только на чтение для этой записи.
       Не «Все»: иначе любой гость в Wi-Fi и любое «умное» устройство увидели бы семейные файлы.
    4. Включает стандартные правила брандмауэра «Общий доступ к файлам (SMB-In)» только для частной сети.
  Запускать от имени администратора. Скрипт меняет настройки Windows, поэтому его запускает владелец сам.

  Почему не «vlc://логин:пароль@...»: пароль в ссылке остаётся в истории, в скриншотах и в переписке.
  Пароль вводится один раз в приложении «Файлы» или VLC и хранится в связке ключей iPhone.
#>
[CmdletBinding()]
param(
  [Parameter(Position = 0)][ValidateSet('status', 'on', 'off')][string]$Action = 'status'
)
$ErrorActionPreference = 'Stop'
$User = 'semya-media'
$repo = Split-Path -Parent $PSScriptRoot

function Read-EnvValue([string]$name) {
  $file = Join-Path $repo '.env'
  if (-not (Test-Path -LiteralPath $file)) { return $null }
  foreach ($line in Get-Content -LiteralPath $file -Encoding UTF8) {
    if ($line -match "^\s*$name\s*=\s*(.+)$") { return $Matches[1].Trim().Trim('"') }
  }
  return $null
}

$media = Read-EnvValue 'MEDIA_DIR'
if (-not $media) { $media = Join-Path $env:SystemDrive 'FamilyData\Media' }
$comics = Read-EnvValue 'COMICS_DIR'
if (-not $comics) { $comics = 'D:\FamilyData\Комиксы и манга' }

# Латинские имена папок в сети: их проще набирать на телефоне и понимают все приложения.
$Shares = [ordered]@{
  'Movies'     = Join-Path $media 'Фильмы'
  'Series'     = Join-Path $media 'Сериалы'
  'Cartoons'   = Join-Path $media 'Мультфильмы'
  'Music'      = Join-Path $media 'Музыка'
  'Audiobooks' = Join-Path $media 'Аудиокниги'
  'Books'      = Join-Path $media 'Книги'
  'Comics'     = $comics
}

function Get-LanAddress {
  # The adapter that has the home router as its gateway (not a VPN or a virtual one).
  $config = Get-NetIPConfiguration -ErrorAction SilentlyContinue |
    Where-Object { $_.IPv4DefaultGateway -and $_.IPv4Address } | Select-Object -First 1
  if ($config) { return $config.IPv4Address[0].IPAddress }
  return $null
}

function Show-Status {
  $ip = Get-LanAddress
  Write-Host ''
  Write-Host "Адрес этого компьютера в домашней сети: $ip"
  foreach ($name in $Shares.Keys) {
    $share = Get-SmbShare -Name $name -ErrorAction SilentlyContinue
    if ($share) { Write-Host ("  открыто   \\{0}\{1}  ->  {2}" -f $ip, $name, $share.Path) -ForegroundColor Green }
    else { Write-Host ("  закрыто   {0}  ({1})" -f $name, $Shares[$name]) }
  }
  $account = Get-LocalUser -Name $User -ErrorAction SilentlyContinue
  if ($account) { Write-Host ("Учётная запись {0}: {1}" -f $User, $(if ($account.Enabled) { 'включена' } else { 'выключена' })) }
}

if ($Action -eq 'status') { Show-Status; exit 0 }

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole('Administrator')
if (-not $admin) { Write-Host 'Запустите от имени администратора.' -ForegroundColor Yellow; exit 1 }

if ($Action -eq 'off') {
  foreach ($name in $Shares.Keys) {
    if (Get-SmbShare -Name $name -ErrorAction SilentlyContinue) { Remove-SmbShare -Name $name -Force; Write-Host "закрыто: $name" }
  }
  if (Get-LocalUser -Name $User -ErrorAction SilentlyContinue) { Disable-LocalUser -Name $User; Write-Host "учётная запись $User выключена" }
  exit 0
}

# --- on ---------------------------------------------------------------------------------------------------------
$public = Get-NetConnectionProfile | Where-Object { $_.NetworkCategory -eq 'Public' -and $_.IPv4Connectivity -ne 'Disconnected' }
if ($public) {
  Write-Host ("Сеть «{0}» отмечена как «Общественная». В такой сети папки открывать нельзя." -f $public[0].Name) -ForegroundColor Yellow
  Write-Host 'Если это ваша домашняя сеть: Параметры → Сеть и Интернет → Свойства → «Частные». Затем запустите снова.'
  exit 2
}

$password = $null
if (-not (Get-LocalUser -Name $User -ErrorAction SilentlyContinue)) {
  $chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  $bytes = New-Object byte[] 14
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $password = -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
  $secure = ConvertTo-SecureString $password -AsPlainText -Force
  New-LocalUser -Name $User -Password $secure -FullName 'Семейная медиатека (только чтение)' `
    -Description 'Доступ к фильмам, музыке, книгам и комиксам по домашней сети' -PasswordNeverExpires -UserMayNotChangePassword | Out-Null
} else {
  Enable-LocalUser -Name $User
}

foreach ($name in $Shares.Keys) {
  $path = $Shares[$name]
  New-Item -ItemType Directory -Force -Path $path | Out-Null
  # Чтение на уровне файлов (NTFS) — только чтение и просмотр.
  & icacls.exe $path /grant "${env:COMPUTERNAME}\${User}:(OI)(CI)RX" /T /C /Q | Out-Null
  if (-not (Get-SmbShare -Name $name -ErrorAction SilentlyContinue)) {
    New-SmbShare -Name $name -Path $path -ReadAccess "${env:COMPUTERNAME}\$User" -FolderEnumerationMode AccessBased `
      -Description 'Семейная медиатека, только чтение' | Out-Null
  }
}

# Стандартные правила Windows для общего доступа к файлам — только «Частная сеть».
Get-NetFirewallRule -Name 'FPS-SMB-In-TCP*' -ErrorAction SilentlyContinue |
  Where-Object { $_.Profile -match 'Private' } | Enable-NetFirewallRule

Show-Status
$ip = Get-LanAddress
Write-Host ''
Write-Host 'Как открыть на iPhone без интернета (телефон в домашнем Wi-Fi):' -ForegroundColor Cyan
Write-Host "  Приложение «Файлы» → ⋯ → «Подключиться к серверу» → smb://$ip → «Зарегистрированный пользователь»"
Write-Host "  VLC → «Сеть» → «Подключиться к серверу» → SMB, сервер $ip — фильмы смотрятся прямо оттуда"
Write-Host "  Портал целиком (с читалкой комиксов, фото и книгами): http://${ip}:8070 после scripts\lan-mode.cmd on"
Write-Host "  Другой компьютер: \\$ip в Проводнике"
Write-Host "  Логин: $User"
if ($password) {
  Write-Host "  Пароль: $password" -ForegroundColor Yellow
  Write-Host '  Запишите его сейчас: он показывается один раз. Новый пароль: «Управление компьютером» → «Локальные пользователи».'
}
