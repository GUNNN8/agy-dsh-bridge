@echo off
node "%~dp0uninstall.mjs" %*
if not errorlevel 1 if "%~1"=="" (
  choice /c YN /n /m "Also delete the DSH profile 'agy-bridge' (~/.dsh/profiles/agy-bridge)? [Y/N]: "
  if errorlevel 1 if not errorlevel 2 node "%~dp0uninstall.mjs" --remove-profile
)
echo.
pause
