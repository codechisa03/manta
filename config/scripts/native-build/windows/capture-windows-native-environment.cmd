@echo off
chcp 65001 >nul
call "%MANTA_WINDOWS_VSDEVCMD%" -no_logo -arch=%MANTA_WINDOWS_NATIVE_ARCH% -host_arch=%MANTA_WINDOWS_NATIVE_ARCH%
if errorlevel 1 exit /b 1
echo MANTA_WINDOWS_NATIVE_ENVIRONMENT
set
