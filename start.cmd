@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
set "PYTHONUTF8=1"

py -3 -c "import sys; sys.exit(sys.version_info < (3, 10))" >nul 2>nul
if not errorlevel 1 goto run_launcher

python -c "import sys; sys.exit(sys.version_info < (3, 10))" >nul 2>nul
if not errorlevel 1 goto run_path

for %%R in ("%LOCALAPPDATA%" "%USERPROFILE%\AppData\Local") do (
    for /d %%D in ("%%~R\Programs\Python\Python3*") do (
        "%%~fD\python.exe" -c "import sys; sys.exit(sys.version_info < (3, 10))" >nul 2>nul
        if not errorlevel 1 (
            set "LABQUEUE_PYTHON=%%~fD\python.exe"
            goto run_installed
        )
    )
)

echo Python 3.10 or later is required. See README.md.
pause
exit /b 1

:run_launcher
py -3 -B app.py --open %*
goto finish

:run_path
python -B app.py --open %*
goto finish

:run_installed
"%LABQUEUE_PYTHON%" -B app.py --open %*

:finish
set "LABQUEUE_EXIT=%ERRORLEVEL%"
if not "%LABQUEUE_EXIT%"=="0" pause
exit /b %LABQUEUE_EXIT%
