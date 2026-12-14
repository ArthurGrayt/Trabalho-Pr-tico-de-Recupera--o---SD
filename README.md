# Sistema Distribuído de Pedidos (Cluster Líder–Seguidor)

Sistema distribuído de gerenciamento de pedidos desenvolvido em **Node.js puro** (sem dependências externas), utilizando arquitetura **Líder–Seguidor**, replicação de estado via **TCP**, detecção de falhas por **heartbeat**, eleição automática de líder (estilo algoritmo **Bully**) e controle de concorrência por fila de escrita.

> Para uma explicação aprofundada de cada função e bloco interno do código, consulte a documentação técnica completa em [DOCUMENTACAO.md](./DOCUMENTACAO.md) (ou [DOCUMENTACAO.pdf](./DOCUMENTACAO.pdf)).

---

## 1. Visão Geral da Arquitetura

O cluster opera com **3 nós** independentes rodando simultaneamente:

| Nó | ID | Porta HTTP (API REST) | Porta TCP (Cluster Interno) | Arquivo de Persistência |
| :---: | :---: | :---: | :---: | :--- |
| Nó 1 | `1` | `3001` | `4001` | `pedidos_node_1.json` |
| Nó 2 | `2` | `3002` | `4002` | `pedidos_node_2.json` |
| Nó 3 | `3` | `3003` | `4003` | `pedidos_node_3.json` |

- **Líder:** Nó ativo com o **maior ID** (com os 3 ligados, o **Nó 3** assume a liderança). Apenas o líder aceita operações de escrita (`POST`, `PUT`, `DELETE`).
- **Seguidores:** Respondem leituras (`GET`), rejeitam escritas com `409 Conflict` e recebem cópias atualizadas dos pedidos via TCP (`SYNC`).
- **Cliente CLI (`client.js`):** Descobre automaticamente o líder percorrendo as portas `3001`, `3002` e `3003` (*fallback*).

---

## 2. Pré-requisitos e Estrutura do Projeto

- **Node.js** instalado (v18+ recomendada).
- Não é necessário rodar `npm install` — o projeto utiliza apenas os módulos nativos `http`, `net` e `fs`.

### Arquivos Principais

- `server.js` — Código de cada nó do cluster (API HTTP + servidor TCP + eleição + replicação + persistência).
- `client.js` — Cliente de linha de comando (CLI) com *fallback* automático entre os nós.
- `DOCUMENTACAO.md` / `DOCUMENTACAO.pdf` — Explicação didática detalhada de todo o código.

---

## 3. Como Iniciar o Cluster (3 Terminais)

### Opção 1 — VS Code / GitHub Codespaces (Recomendado)
Com o projeto aberto no **VS Code** ou no **GitHub Codespaces**, pressione **`Ctrl + Shift + B`** (ou `Ctrl + Shift + P` → `Tasks: Run Task` → `Iniciar Cluster (3 Nos + Cliente)`).
O arquivo `.vscode/tasks.json` abrirá automaticamente **4 terminais integrados divididos lado a lado**: os 3 nós (`No 1`, `No 2` e `No 3`) e o **4º terminal livre já focado** (`Cliente (Terminal Livre)`) pronto para digitar os comandos do `client.js`.

> Para religar um nó específico depois de derrubá-lo com `Ctrl + C`, pressione `Ctrl + Shift + P` → `Tasks: Run Task` e escolha apenas o nó desejado (ex.: `No 3 (HTTP 3003 / TCP 4003)`).

### Opção 2 — Atalho no Windows (`.bat`)
Se estiver rodando localmente no Windows fora do Codespaces, dê um duplo clique em `iniciar_cluster.bat` na raiz do projeto. Ele abrirá **3 janelas externas** já identificadas com o título de cada nó.

### Opção 3 — Manual (3 Terminais Separados)
Se preferir iniciar manualmente, abra **3 terminais separados** na pasta do projeto e execute um comando em cada terminal:

### Terminal 1 — Nó 1
```powershell
# Inicia o Nó 1 escutando HTTP na porta 3001, TCP na porta 4001 e conectado aos nós 2 e 3
node server.js --id=1 --httpPort=3001 --tcpPort=4001 --peers=localhost:4002,localhost:4003
```

### Terminal 2 — Nó 2
```powershell
# Inicia o Nó 2 escutando HTTP na porta 3002, TCP na porta 4002 e conectado aos nós 1 e 3
node server.js --id=2 --httpPort=3002 --tcpPort=4002 --peers=localhost:4001,localhost:4003
```

### Terminal 3 — Nó 3
```powershell
# Inicia o Nó 3 escutando HTTP na porta 3003, TCP na porta 4003 e conectado aos nós 1 e 2
node server.js --id=3 --httpPort=3003 --tcpPort=4003 --peers=localhost:4001,localhost:4002
```

Em menos de 1 segundo, os nós realizarão a eleição e o **Nó 3** exibirá no terminal:
```text
[No 3] Assumi a lideranca.
```

---

## 4. Referência Rápida de Comandos (`client.js`)

Abra um **4º terminal** na pasta do projeto para enviar comandos ao cluster:

| Ação | Comando | O que faz |
| :--- | :--- | :--- |
| Ver status | `node client.js status` | Exibe o nó consultado, o líder atual, se há eleição ativa e o total de pedidos. |
| Criar pedido | `node client.js criar <cliente> <item> <quantidade>` | Envia `POST /pedidos` ao líder, salva no JSON e replica para os seguidores. |
| Listar pedidos | `node client.js listar` | Consulta `GET /pedidos` no primeiro nó disponível. |
| Atualizar pedido | `node client.js atualizar <id> <status> <quantidade>` | Envia `PUT /pedidos/<id>` ao líder alterando `status` e/ou `quantidade`. |
| Excluir pedido | `node client.js excluir <id>` | Envia `DELETE /pedidos/<id>` ao líder e replica a remoção. |
| Teste de concorrência | `node client.js concorrente <quantidade>` | Dispara várias requisições `POST /pedidos` simultâneas com `Promise.all`. |

### Exemplos Detalhados de Uso de Cada Comando

#### 1. `status` — Consultar o estado do cluster
Mostra qual nó respondeu, quem é o líder atual, se há eleição em andamento e quantos pedidos existem.

```bash
# Consulta o status do primeiro no disponivel no cluster
node client.js status
```

**Exemplo de saída:**
```json
{
  "porta": 3001,
  "statusCode": 200,
  "dados": {
    "noId": 1,
    "idDoLiderAtual": 3,
    "eleicaoEmAndamento": false,
    "ehLider": false,
    "totalPedidos": 0,
    "proximoIdPedido": 1
  }
}
```

---

#### 2. `criar` — Criar um novo pedido
Envia `POST /pedidos` automaticamente até o líder (ignorando `409` nos seguidores). Use aspas se o nome do cliente ou do item tiver espaços.

```bash
# Cria um pedido informando cliente, item e quantidade
node client.js criar "Maria Silva" "Notebook Gamer" 2

# Cria um pedido com nomes simples (sem espacos)
node client.js criar Joao Teclado 1

# Cria um pedido usando os valores padrao ("Cliente padrao", "Produto padrao", quantidade 1)
node client.js criar
```

**Exemplo de saída:**
```json
{
  "porta": 3003,
  "statusCode": 201,
  "dados": {
    "mensagem": "Pedido criado com sucesso.",
    "pedido": {
      "id": 1,
      "cliente": "Maria Silva",
      "item": "Notebook Gamer",
      "quantidade": 2,
      "status": "CRIADO",
      "criadoEm": "2026-12-14T19:30:00.000Z"
    },
    "liderId": 3
  }
}
```

---

#### 3. `listar` — Listar todos os pedidos
Consulta `GET /pedidos` no primeiro nó disponível (qualquer nó — líder ou seguidor — pode responder leituras).

```bash
# Lista todos os pedidos salvos no cluster
node client.js listar
```

**Exemplo de saída:**
```json
{
  "porta": 3001,
  "statusCode": 200,
  "dados": {
    "noId": 1,
    "idDoLiderAtual": 3,
    "pedidos": [
      {
        "id": 1,
        "cliente": "Maria Silva",
        "item": "Notebook Gamer",
        "quantidade": 2,
        "status": "CRIADO",
        "criadoEm": "2026-12-14T19:30:00.000Z"
      }
    ]
  }
}
```

---

#### 4. `atualizar` — Atualizar status e/ou quantidade de um pedido
Envia `PUT /pedidos/<id>` para o líder. O servidor converte o `status` para maiúsculas e aceita atualizar apenas o status ou status + quantidade.

```bash
# Atualiza o status para PAGO e a quantidade para 3 no pedido de ID 1
node client.js atualizar 1 PAGO 3

# Atualiza apenas o status do pedido de ID 1 (mantendo a quantidade atual)
node client.js atualizar 1 ENVIADO
```

**Exemplo de saída:**
```json
{
  "porta": 3003,
  "statusCode": 200,
  "dados": {
    "mensagem": "Pedido atualizado com sucesso.",
    "pedido": {
      "id": 1,
      "cliente": "Maria Silva",
      "item": "Notebook Gamer",
      "quantidade": 3,
      "status": "PAGO",
      "criadoEm": "2026-12-14T19:30:00.000Z",
      "atualizadoEm": "2026-12-14T19:32:10.000Z"
    },
    "liderId": 3
  }
}
```

---

#### 5. `excluir` — Excluir um pedido
Envia `DELETE /pedidos/<id>` para o líder, remove o pedido e replica a exclusão para os seguidores.

```bash
# Remove o pedido de ID 1 do cluster
node client.js excluir 1
```

**Exemplo de saída:**
```json
{
  "porta": 3003,
  "statusCode": 200,
  "dados": {
    "mensagem": "Pedido removido com sucesso.",
    "pedido": {
      "id": 1,
      "cliente": "Maria Silva",
      "item": "Notebook Gamer",
      "quantidade": 3,
      "status": "PAGO",
      "criadoEm": "2026-12-14T19:30:00.000Z",
      "atualizadoEm": "2026-12-14T19:32:10.000Z"
    },
    "liderId": 3
  }
}
```

---

#### 6. `concorrente` — Testar múltiplas requisições simultâneas
Dispara várias requisições `POST /pedidos` em paralelo usando `Promise.all` para comprovar que a fila de escrita do líder evita colisões de ID.

```bash
# Dispara 10 requisicoes simultaneas (valor padrao se nenhum numero for passado)
node client.js concorrente

# Dispara 20 requisicoes simultaneas de criacao de pedidos
node client.js concorrente 20
```

**Exemplo de saída:**
```text
Concluidas 10 requisicoes simultaneas.
- No ? | Porta 3003 | Status 201 | Pedido 2
- No ? | Porta 3003 | Status 201 | Pedido 3
...
- No ? | Porta 3003 | Status 201 | Pedido 11
```

---

## 5. Referência Rápida da API REST

Caso queira testar diretamente via navegador, Postman ou `curl` (substituindo `3003` pela porta do nó desejado):

| Método | Endpoint | Aceito em Seguidor? | Status Esperado | Descrição |
| :---: | :--- | :---: | :---: | :--- |
| `GET` | `/status` | Sim | `200 OK` | Retorna estado do nó, líder atual e total de pedidos. |
| `GET` | `/pedidos` | Sim | `200 OK` | Retorna a lista completa de pedidos do nó. |
| `POST` | `/pedidos` | Não (`409`) | `201 Created` | Cria pedido com `{ cliente, item, quantidade }`. |
| `PUT` | `/pedidos/:id` | Não (`409`) | `200 OK` | Atualiza `{ status, quantidade }` do pedido informado. |
| `DELETE` | `/pedidos/:id` | Não (`409`) | `200 OK` | Remove o pedido pelo ID informado. |

### Exemplos com `curl` (GitHub Codespaces / Linux / macOS)

```bash
# Consultar o status do No 3
curl http://localhost:3003/status

# Listar todos os pedidos a partir do No 1 (seguidor)
curl http://localhost:3001/pedidos

# Criar um novo pedido no No 3 (lider)
curl -X POST http://localhost:3003/pedidos -H "Content-Type: application/json" -d '{"cliente":"Maria","item":"Monitor","quantidade":2}'

# Atualizar status e quantidade do pedido 1 no No 3 (lider)
curl -X PUT http://localhost:3003/pedidos/1 -H "Content-Type: application/json" -d '{"status":"PAGO","quantidade":3}'

# Excluir o pedido 1 no No 3 (lider)
curl -X DELETE http://localhost:3003/pedidos/1
```

> **Nota sobre `409 Conflict`:** Quando uma operação de escrita (`POST`, `PUT` ou `DELETE`) é enviada para um nó seguidor, ele responde `409` informando que não é o líder atual. O `client.js` trata esse código automaticamente tentando a próxima porta da lista.

---

## 6. Como Criar (Adicionar) e Excluir (Remover) um Novo Nó

O projeto **não possui** um comando automático no `client.js` para criar ou excluir nós, mas o `server.js` aceita qualquer `--id`, `--httpPort`, `--tcpPort` e `--peers` via terminal. Portanto, você pode adicionar ou remover nós manualmente a qualquer momento.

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

### Como excluir (remover) um nó

Como cada nó é um processo independente com seu próprio arquivo JSON local, para removê-lo do cluster:

1. **Encerre o processo do nó:** Vá ao terminal onde o nó está rodando e pressione **`Ctrl + C`**.
   - Se ele era o líder, os demais nós detectarão a ausência de *heartbeat* após `3 segundos` e elegerão um novo líder automaticamente.
2. **Apague o arquivo de banco local do nó (opcional):**
   ```bash
   # No GitHub Codespaces / Linux / macOS: remove o arquivo JSON do No 4
   rm pedidos_node_4.json
   ```
   ```powershell
   # No Windows (PowerShell): remove o arquivo JSON do No 4
   Remove-Item pedidos_node_4.json
   ```
3. *(Se você tiver adicionado a porta `3004` em `client.js` ou `localhost:4004` nos `--peers`, basta removê-las novamente.)*
