# Comandos do Cluster

## Subir os 3 nós (em 3 terminais)

```bash
node --no-warnings server.js --id=1 --httpPort=3001 --tcpPort=4001 --peers=127.0.0.1:4002,127.0.0.1:4003
```

```bash
node --no-warnings server.js --id=2 --httpPort=3002 --tcpPort=4002 --peers=127.0.0.1:4001,127.0.0.1:4003
```

```bash
node --no-warnings server.js --id=3 --httpPort=3003 --tcpPort=4003 --peers=127.0.0.1:4001,127.0.0.1:4002
```

## Abrir o cliente (em outro terminal)

```bash
node --no-warnings client.js
```

Para abrir um segundo cliente simultâneo, abra outro terminal e rode o mesmo comando acima.

## Conferir os bancos SQLite

```bash
node --no-warnings -e 'const { DatabaseSync } = require("node:sqlite"); for (const id of [1, 2, 3]) { console.log("NO " + id + ":", new DatabaseSync("banco_no_" + id + ".sqlite").prepare("SELECT * FROM pedidos ORDER BY id").all()); }'
```



EXTENSÃO PARA BAIXAR : SQLITE VIEWER

### Como criar (adicionar) um novo nó (ex.: Nó 4)

1. Abra um novo terminal na pasta do projeto e inicie o Nó 4 apontando para os nós existentes:
   ```bash
   # Inicia o No 4 na porta HTTP 3004 e TCP 4004 conectado aos nos 1, 2 e 3
   node server.js --id=4 --httpPort=3004 --tcpPort=4004 --peers=localhost:4001,localhost:4002,localhost:4003
   ```
2. **Importante — O que ajustar para integração completa:**
   - **No `client.js` (linha 6):** A lista `portasServidores` é fixa (`[3001, 3002, 3003]`). Para o `client.js` enxergar o Nó 4, adicione `3004` no array:
     ```javascript
     // Inclui a porta HTTP do No 4 na lista de fallback do cliente
     const portasServidores = [3001, 3002, 3003, 3004];
     ```
     *(Sem alterar o `client.js`, você ainda consegue testar o Nó 4 diretamente via `curl http://localhost:3004/status`.)*
   - **Nos outros nós (`--peers`):** Os nós 1, 2 e 3 já iniciados só conhecem os peers passados na inicialização. Para que eles também enviem `HEARTBEAT`, `ELEICAO` e `SYNC` para o Nó 4 (caso o Nó 4 não seja o líder), reinicie-os incluindo `localhost:4004` no parâmetro `--peers`.
   - **Comportamento imediato na eleição:** Como o ID `4` é maior que `1`, `2` e `3`, ao subir o Nó 4 ele sincroniza os pedidos com o líder atual (`PEDIR_SYNC`) e, caso inicie uma eleição, assume a liderança do cluster.
