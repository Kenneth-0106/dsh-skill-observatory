@echo off
chcp 65001 >nul
title 卸载 dsh-skill-observatory
set PY=C:\Users\ASUS\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe

if not exist "%PY%" (
  echo [FAIL] 找不到捆绑 Python: %PY%
  pause
  exit /b 1
)

echo 即将从 DSH profile 卸载本插件（插件源码保留）。
echo.
choice /c YN /m "确认卸载"
if errorlevel 2 (
  echo 已取消。
  pause
  exit /b 0
)

"%PY%" "%~dp0scripts\uninstall.py" %*

echo.
echo 按任意键关闭...
pause >nul
