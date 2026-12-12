@echo off
chcp 65001 >nul
title 安装 dsh-skill-observatory
set PY=C:\Users\ASUS\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe

if not exist "%PY%" (
  echo [FAIL] 找不到捆绑 Python: %PY%
  pause
  exit /b 1
)

"%PY%" "%~dp0scripts\install.py" %*

echo.
echo 按任意键关闭...
pause >nul
