@echo off
setlocal
set "viewer=%~dp0replay\target\release\dust-replay.exe"
if not exist "%viewer%" (
    cargo build --release --locked --manifest-path "%~dp0replay\Cargo.toml"
    if errorlevel 1 (
        echo Could not build Dust Replay. See replay\README.md for build requirements.
        pause
        exit /b 1
    )
)
if "%~1"=="" (
    "%viewer%"
) else (
    "%viewer%" "%~f1"
)
