@echo off
:: Define a codificacao do terminal para UTF-8 para evitar problemas com acentos
chcp 65001 >nul

:: Muda o diretorio atual para a pasta exata onde este arquivo .bat esta salvo
cd /d "%~dp0"

:: Exibe uma mensagem informando o inicio do cluster no terminal principal
echo Iniciando os 3 nos do cluster em terminais separados...

:: Abre uma nova janela de terminal para o No 1 (HTTP 3001 / TCP 4001) e mantem aberta (/k)
start "No 1 - HTTP 3001 / TCP 4001" cmd /k "chcp 65001 >nul && title No 1 - HTTP 3001 / TCP 4001 && node server.js --id=1 --httpPort=3001 --tcpPort=4001 --peers=localhost:4002,localhost:4003"

:: Abre uma nova janela de terminal para o No 2 (HTTP 3002 / TCP 4002) e mantem aberta (/k)
start "No 2 - HTTP 3002 / TCP 4002" cmd /k "chcp 65001 >nul && title No 2 - HTTP 3002 / TCP 4002 && node server.js --id=2 --httpPort=3002 --tcpPort=4002 --peers=localhost:4001,localhost:4003"

:: Abre uma nova janela de terminal para o No 3 (HTTP 3003 / TCP 4003) e mantem aberta (/k)
start "No 3 - HTTP 3003 / TCP 4003" cmd /k "chcp 65001 >nul && title No 3 - HTTP 3003 / TCP 4003 && node server.js --id=3 --httpPort=3003 --tcpPort=4003 --peers=localhost:4001,localhost:4002"

:: Aguarda 1 segundo antes de fechar esta janela inicializadora
timeout /t 1 /nobreak >nul
