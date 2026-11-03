@echo off
rem Films, music, books and comics over the home network without the internet (read-only, one separate account).
rem Usage (as administrator): scripts\lan-share.cmd status ^| on ^| off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0lan-share.ps1" %*
if not defined NO_PAUSE pause
