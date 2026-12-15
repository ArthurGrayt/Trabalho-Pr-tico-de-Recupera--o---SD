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