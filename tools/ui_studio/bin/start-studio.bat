@echo off
setlocal
title Brookesia UI Studio
set "SCRIPT_DIR=%~dp0"
set "BUNDLED_NODE=%SCRIPT_DIR%runtime\node.exe"
set "ENTRY=%SCRIPT_DIR%bin\brookesia-ui-studio.mjs"
if not exist "%ENTRY%" set "ENTRY=%SCRIPT_DIR%brookesia-ui-studio.mjs"

if exist "%BUNDLED_NODE%" (
  "%BUNDLED_NODE%" "%ENTRY%" --require-pairing-code %*
  goto :done
)

where node >nul 2>nul
if %ERRORLEVEL%==0 (
  node "%ENTRY%" --require-pairing-code %*
  goto :done
)

echo [brookesia-ui-studio] Embedded runtime\node.exe not found and system Node.js is unavailable.
echo Get the platform bundle (brookesia-ui-studio-v*-win-x64.zip) from your project maintainer,
echo or install Node.js 20+ (https://nodejs.org/).
echo.
if not defined CI pause
exit /b 1

:done
set "STUDIO_EXIT_CODE=%ERRORLEVEL%"
if not "%STUDIO_EXIT_CODE%"=="0" (
  echo.
  if not defined CI pause
)
exit /b %STUDIO_EXIT_CODE%
