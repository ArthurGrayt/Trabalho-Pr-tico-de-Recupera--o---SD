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

### Opção Rápida (1 clique no Windows)
Dê um duplo clique no arquivo `iniciar_cluster.bat` na raiz do projeto (ou execute `.\iniciar_cluster.bat` no terminal). Ele abrirá automaticamente **3 janelas de terminal** já identificadas com o título de cada nó (Nó 1, Nó 2 e Nó 3).

### Opção Manual (3 Terminais Separados)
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

### Exemplos Prontos

```powershell
# Verifica qual nó é o líder atual e quantos pedidos existem
node client.js status

# Cria um pedido (use aspas se o nome tiver espaços)
node client.js criar "Maria" "Notebook" 2

# Lista todos os pedidos armazenados no cluster
node client.js listar

# Atualiza o pedido de ID 1 para status PAGO e quantidade 3
node client.js atualizar 1 PAGO 3

# Remove o pedido de ID 1 do cluster
node client.js excluir 1

# Dispara 10 criações de pedidos ao mesmo tempo para testar a fila de escrita
node client.js concorrente 10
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

> **Nota sobre `409 Conflict`:** Quando uma operação de escrita (`POST`, `PUT` ou `DELETE`) é enviada para um nó seguidor, ele responde `409` informando que não é o líder atual. O `client.js` trata esse código automaticamente tentando a próxima porta da lista.
