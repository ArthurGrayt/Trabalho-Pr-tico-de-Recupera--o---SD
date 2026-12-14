# Documentação Explicativa do Sistema Distribuído de Pedidos

Esta documentação segue o modelo **Explanation** do framework **Diátaxis**. O objetivo é explicar, de forma clara, detalhada e didática, **como o sistema funciona por dentro**, o papel de cada arquivo, o propósito de cada função e o motivo das decisões técnicas adotadas em [server.js](file:///c:/Users/arthur/Desktop/IF/Trabalho%20Pr%C3%A1tico%20de%20Recupera%C3%A7%C3%A3o/server.js) e [client.js](file:///c:/Users/arthur/Desktop/IF/Trabalho%20Pr%C3%A1tico%20de%20Recupera%C3%A7%C3%A3o/client.js).

---

## 1. Visão Geral do Projeto e Arquitetura

O projeto implementa um **sistema distribuído de gerenciamento de pedidos** em Node.js usando apenas módulos nativos (`http`, `net` e `fs`), sem dependências externas. Ele foi desenhado para rodar múltiplos servidores (chamados de **nós**) em paralelo, formando um **cluster** tolerante a falhas.

### Conceitos-Chave da Arquitetura

- **Modelo Líder–Seguidor (Leader–Follower):** Em qualquer momento, apenas **um nó** do cluster é o **líder**. Somente o líder pode aceitar operações de escrita (`POST`, `PUT` e `DELETE`). Os demais nós são **seguidores**: eles podem responder leituras (`GET`), mas rejeitam escritas com o código HTTP `409 Conflict` e recebem cópias atualizadas dos dados enviadas pelo líder.
- **Replicação de Estado:** Sempre que o líder cria, atualiza ou exclui um pedido, ele salva o estado em disco (em um arquivo JSON local) e envia uma mensagem `SYNC` via TCP para todos os seguidores, garantindo que todos tenham a mesma lista de pedidos.
- **Detecção de Falhas (Heartbeat):** A cada `1 segundo`, o líder envia um sinal de vida (`HEARTBEAT`) para os seguidores. Se um seguidor ficar mais de `3 segundos` sem receber esse sinal, ele assume que o líder caiu e inicia uma nova eleição.
- **Eleição de Líder (estilo algoritmo Bully):** Quando não há líder (ou quando o líder atual cai), os nós trocam mensagens `ELEICAO`. O nó ativo com o **maior ID numérico** vence a eleição, assume a liderança e envia uma mensagem `VITORIA` para todo o cluster.
- **Controle de Concorrência (Fila de Escrita):** Como múltiplas requisições HTTP podem chegar ao líder no mesmo milissegundo, todas as operações que alteram dados entram em uma fila baseada em `Promise`, garantindo que uma escrita termine (inclusive salvando no disco e replicando) antes da próxima começar.

### Papel de Cada Arquivo

| Arquivo | Função no Sistema | Protocolo Usado |
| :--- | :--- | :--- |
| [server.js](file:///c:/Users/arthur/Desktop/IF/Trabalho%20Pr%C3%A1tico%20de%20Recupera%C3%A7%C3%A3o/server.js) | Representa um **nó do cluster**. Expõe a API REST para clientes, armazena pedidos em memória e em JSON, coordena eleições, envia/monitora *heartbeats* e replica dados. | **HTTP** (com clientes) e **TCP** (entre nós) |
| [client.js](file:///c:/Users/arthur/Desktop/IF/Trabalho%20Pr%C3%A1tico%20de%20Recupera%C3%A7%C3%A3o/client.js) | Ferramenta de linha de comando (**CLI**) usada para interagir com o cluster. Descobre automaticamente qual nó está ativo e é o líder usando uma estratégia de *fallback*. | **HTTP** (somente para os nós) |

### Diagrama de Comunicação do Cluster

```mermaid
flowchart LR
    C["client.js (CLI)"] -->|"HTTP REST (Portas 3001, 3002, 3003)"| L["Nó Líder (server.js)"]
    C -.->|"Se 409 ou offline, tenta próxima porta"| S1["Nó Seguidor 1 (server.js)"]
    L -->|"TCP: HEARTBEAT / SYNC / VITORIA"| S1
    L -->|"TCP: HEARTBEAT / SYNC / VITORIA"| S2["Nó Seguidor 2 (server.js)"]
    S1 <-->|"TCP: ELEICAO / OK_ELEICAO / PEDIR_SYNC"| S2
    L -->|"fs.writeFileSync"| DB1[("pedidos_node_X.json")]
    S1 -->|"fs.writeFileSync"| DB2[("pedidos_node_Y.json")]
```

---

## 2. Análise Detalhada do `server.js` (Nó do Cluster)

Cada instância executada de [server.js](file:///c:/Users/arthur/Desktop/IF/Trabalho%20Pr%C3%A1tico%20de%20Recupera%C3%A7%C3%A3o/server.js) é um processo independente que representa um servidor do cluster. A seguir, explicamos cada bloco do arquivo na ordem em que ele é estruturado.

---

### 2.1. Módulos, Argumentos de Inicialização e Estado Global (Linhas 3–49)

Logo no início, o servidor importa três módulos nativos do Node.js:
- `http`: cria a API REST que atende o [client.js](file:///c:/Users/arthur/Desktop/IF/Trabalho%20Pr%C3%A1tico%20de%20Recupera%C3%A7%C3%A3o/client.js) (ou qualquer outro cliente HTTP).
- `net`: cria conexões e servidores TCP puros (sockets) usados na comunicação interna entre os nós do cluster.
- `fs`: lê e grava arquivos no sistema de arquivos (usado para persistir o banco de dados em JSON).

#### Função `lerArgs()` (Linhas 11–20)
Interpreta os argumentos passados no terminal ao iniciar o servidor, como:
```bash
node server.js --id=1 --httpPort=3001 --tcpPort=4001 --peers=localhost:4002,localhost:4003
```
- Ela usa `process.argv.slice(2)` para ignorar os dois primeiros elementos (`node` e o caminho de `server.js`).
- Para cada item que começa com `--`, remove os dois hifens com `slice(2)`, divide no sinal de `=` em `[chave, valor]` e guarda no objeto `args`.

#### Variáveis de Configuração Derivadas (Linhas 22–40)
- `idDoNo`: identificador numérico único do nó (`Number(args.id)`). É esse número que decide quem ganha uma eleição (o maior ID vence).
- `httpPort`: porta onde a API REST ficará escutando.
- `tcpPort`: porta onde o servidor TCP interno ficará escutando mensagens de outros nós.
- `nosVizinhos`: pega a string `--peers`, separa por vírgula (`,`), remove espaços (`trim()`), descarta itens vazios (`filter(Boolean)`), separa cada item em `{ host, port }` e mantém apenas vizinhos válidos (com `host` preenchido e porta numérica maior que zero).
- `arquivoBanco`: define o nome do arquivo de persistência deste nó no formato `pedidos_node_<id>.json` (ex.: `pedidos_node_1.json`).

#### Variáveis de Estado em Memória (Linhas 44–49)
- `pedidos`: array que guarda todos os pedidos armazenados neste nó.
- `proximoIdPedido`: contador incremental (começa em `1`) usado pelo líder para gerar IDs únicos de novos pedidos.
- `idDoLiderAtual`: guarda o ID do nó que atualmente é reconhecido como líder. Começa como `null` (ninguém eleito ainda).
- `eleicaoEmAndamento`: booleano (`false` inicialmente) que impede que o mesmo nó dispare várias eleições simultâneas.
- `timestampUltimoHeartbeat`: registra, em milissegundos (`Date.now()`), o instante do último sinal recebido do líder. É usado para detectar quando o líder parou de responder.
- `filaEscrita`: inicializada com `Promise.resolve()`. Funciona como a ponta de uma fila assíncrona para serializar escritas no estado.

---

### 2.2. Persistência Local em Disco (Linhas 53–89)

O sistema não usa um banco de dados externo (como MySQL ou MongoDB). Em vez disso, cada nó mantém uma cópia local dos dados em um arquivo JSON próprio.

#### Função `salvarBanco()` (Linhas 53–62)
- Usa `fs.writeFileSync` para criar ou sobrescrever o arquivo definido em `arquivoBanco`.
- Serializa o objeto `{ pedidos, proximoIdPedido }` com `JSON.stringify(..., null, 2)`, onde `null` indica que nenhuma propriedade será filtrada e `2` define a indentação de 2 espaços para facilitar a leitura humana.
- A escrita é síncrona (`Sync`) para garantir que o dado esteja gravado no disco antes da função retornar.

#### Função `carregarBanco()` (Linhas 65–89)
- Verifica com `fs.existsSync(arquivoBanco)` se já existe um arquivo salvo de uma execução anterior.
- Se existir: lê o conteúdo em UTF-8 (`fs.readFileSync`), faz `JSON.parse`, restaura o array `pedidos` (validando com `Array.isArray`) e tenta restaurar `proximoIdPedido` a partir de `dados.proximoId` (ou `1` como fallback).
- Se não existir: chama `salvarBanco()` para criar um arquivo inicial vazio.
- *(Veja a Seção 5 para observações importantes sobre o uso desta função no código atual.)*

---

### 2.3. Controle de Concorrência (Linhas 91–97)

#### Função `executarNaFilaDeEscrita(fn)` (Linhas 91–97)

```javascript
// Recebe uma função assíncrona (fn) que altera o estado do servidor
function executarNaFilaDeEscrita(fn) {
  // Encadeia a execução de fn após a Promise anterior terminar (com sucesso ou erro)
  filaEscrita = filaEscrita.then(fn, fn);
  // Retorna a nova ponta da fila para quem chamou poder aguardar com await
  return filaEscrita;
}
```

**Por que isso é importante?**
Em Node.js, embora o JavaScript rode em *single-thread*, operações com `await` (como `await replicarEstadoParaSeguidores()`) liberam o *Event Loop* enquanto aguardam a rede. Se 10 requisições `POST /pedidos` chegassem ao mesmo tempo sem uma fila, duas requisições poderiam intercalar a escrita no array, a gravação no arquivo e a replicação para os seguidores, causando inconsistências ou sobreposição de estado.

Passar `(fn, fn)` para `.then(fn, fn)` garante um detalhe crucial: **mesmo que uma tarefa anterior lance um erro** (por exemplo, uma atualização com quantidade inválida), a fila não fica travada em estado rejeitado e continua executando a próxima tarefa normalmente.

---

### 2.4. Comunicação Interna via TCP e Replicação (Linhas 101–147)

Os nós do cluster se comunicam usando **TCP puro** com mensagens no formato **NDJSON** (cada mensagem é um JSON seguido de uma quebra de linha `\n`). O `\n` funciona como delimitador porque, em TCP, os dados chegam como um fluxo contínuo de bytes (*stream*) e podem chegar fragmentados ou agrupados.

#### Função `enviarTcp(peer, mensagem)` (Linhas 101–127)
- Abre uma conexão TCP (`new net.Socket()`) para `peer.host` e `peer.port`.
- Define um *timeout* de `1000 ms` (`1 segundo`) para evitar que um nó offline trave o remetente.
- Ao conectar: envia `JSON.stringify(mensagem) + "\n"`, encerra a escrita com `socket.end()` e resolve a `Promise` com `true`.
- Se ocorrer `timeout` ou `error` (por exemplo, o vizinho está desligado): destrói o socket (`socket.destroy()`) e resolve com `false`. Note que ela **nunca rejeita** a `Promise`, simplificando o tratamento em chamadas em lote.

#### Função `broadcastTcp(mensagem)` (Linhas 131–135)
- Usa `nosVizinhos.map((peer) => enviarTcp(peer, mensagem))` combinado com `Promise.all(...)`.
- Isso envia a mesma mensagem para **todos os vizinhos em paralelo** e aguarda todas as tentativas terminarem (ou darem timeout/erro).

#### Função `replicarEstadoParaSeguidores()` (Linhas 138–147)
- Primeiro verifica uma guarda de segurança: `if (idDoLiderAtual !== idDoNo) return;`. Assim, apenas o líder pode enviar replicações.
- Envia um broadcast TCP do tipo `"SYNC"` contendo o estado completo atual (`pedidos`, `proximoIdPedido`, além de `de` e `idDoLiderAtual`).
- Essa estratégia é chamada de **replicação de estado completo (snapshot)**: em vez de enviar apenas a diferença (*diff*), o líder envia toda a lista atualizada, tornando a sincronização simples e idempotente.

---

### 2.5. Eleição de Líder e Monitoramento por Heartbeat (Linhas 150–240 e 367–381)

Esta é a parte responsável pela **alta disponibilidade** do cluster.

#### Função `iniciarEleicao()` (Linhas 150–192)
Implementa a lógica de eleição inspirada no **algoritmo Bully** (onde o nó vivo com maior ID assume a liderança):

1. **Evita duplicidade:** Se `eleicaoEmAndamento` já for `true`, retorna imediatamente. Caso contrário, marca `eleicaoEmAndamento = true`.
2. **Consulta todos os vizinhos:** Percorre `nosVizinhos` em um laço `for...of`, chamando `await pedirRespostaEleicao(peer)` para cada um.
3. **Verifica se existe nó maior ativo:** Se algum vizinho responder e o `resposta.id` for maior que `idDoNo`, marca `algumMaiorRespondeu = true`.
4. **Decisão:**
   - **Se nenhum nó maior respondeu (`!algumMaiorRespondeu`):** Este nó assume a liderança (`idDoLiderAtual = idDoNo`), encerra a eleição (`eleicaoEmAndamento = false`) e envia um broadcast TCP com `tipo: "VITORIA"`, anunciando seu `liderId` e seu estado atual (`pedidos`, `proximoIdPedido`).
   - **Se algum nó maior respondeu:** Este nó recua e aguarda `1500 ms` (`setTimeout`) para que o nó maior conclua a própria eleição e anuncie vitória. Passados 1,5s, marca `eleicaoEmAndamento = false` e, se ainda não houver um líder válido definido (`idDoLiderAtual === idDoNo || idDoLiderAtual === null`), dispara uma nova eleição como segurança.

#### Função `pedirRespostaEleicao(peer)` (Linhas 195–240)
Diferente de `enviarTcp` (que só envia e fecha), esta função **envia e espera uma resposta** na mesma conexão TCP:
- Conecta ao `peer` com timeout de `800 ms` e envia `{ tipo: "ELEICAO", de: idDoNo }\n`.
- Fica escutando o evento `data` do socket. Quando recebe linhas JSON, verifica se alguma tem `msg.tipo === "OK_ELEICAO"`.
- Se receber `"OK_ELEICAO"`, marca `respondeu = true`, fecha o socket e resolve a `Promise` com o objeto `msg` (que contém o `id` do nó que respondeu).
- Se der `timeout` ou `error` antes de responder, fecha o socket e resolve com `null`.

#### Loop Periódico de Heartbeat (`setInterval` — Linhas 367–381)
Executa a cada `1000 ms` (`1 segundo`):
- **Se este nó é o líder (`idDoLiderAtual === idDoNo`):** Envia `broadcastTcp({ tipo: "HEARTBEAT", liderId: idDoNo })` para avisar todos os seguidores que continua online.
- **Se este nó é seguidor:** Calcula `semSinalHaMs = Date.now() - timestampUltimoHeartbeat`. Se passaram mais de `3000 ms` (`3 segundos`) sem contato do líder, registra no log que o líder sumiu e chama `iniciarEleicao()`.

---

### 2.6. Servidor TCP e Recuperação de Estado (Linhas 243–365)

#### `servidorTcp = net.createServer(...)` (Linhas 243–323)
É o receptor de todas as mensagens internas enviadas por outros nós do cluster.

**Tratamento de Fragmentação de Rede (Buffer):**
- Como TCP entrega dados em pedaços (*chunks*) arbitrários, o servidor mantém uma variável local `buffer = ""` por conexão.
- A cada evento `data`, concatena `chunk.toString("utf8")` ao `buffer`, quebra por `\n` com `buffer.split("\n")` e executa `buffer = linhas.pop()`.
- Por que `linhas.pop()`? Se a mensagem chegou completa terminando em `\n`, o último elemento do array será `""` (vazio), deixando o buffer limpo. Se a última mensagem chegou pela metade (sem `\n` ainda), ela fica guardada no `buffer` esperando o próximo *chunk*.

**Protocolo de Mensagens Tratadas pelo `servidorTcp`:**

| Tipo da Mensagem | Quem Envia | O Que o Nó Receptor Faz |
| :--- | :--- | :--- |
| `HEARTBEAT` | Líder | Atualiza `idDoLiderAtual = msg.liderId` e renova `timestampUltimoHeartbeat = Date.now()`. |
| `ELEICAO` | Qualquer nó em eleição | Responde imediatamente no mesmo socket com `{ tipo: "OK_ELEICAO", id: idDoNo }\n` e chama `iniciarEleicao()` para participar do processo. |
| `VITORIA` | Novo líder eleito | Reconhece `idDoLiderAtual = msg.liderId`, encerra `eleicaoEmAndamento = false` e atualiza `timestampUltimoHeartbeat`. Se a lista local `pedidos` estiver vazia e a do novo líder tiver itens, copia os pedidos e salva no banco local. |
| `SYNC` | Líder | Atualiza `idDoLiderAtual`, `timestampUltimoHeartbeat`, substitui `pedidos` e `proximoIdPedido` pelos dados recebidos e chama `salvarBanco()`. |
| `PEDIR_SYNC` | Nó recém-iniciado ou recuperado | Se o receptor for o líder (`idDoLiderAtual === idDoNo`), responde no mesmo socket com uma mensagem `SYNC` contendo o estado oficial atual. |

#### Função `buscarEstadoAoIniciar()` (Linhas 326–365)
Executada assim que um nó sobe (seja pela primeira vez ou após cair e voltar):
- Percorre todos os `nosVizinhos`, abre um socket TCP (timeout de `800 ms`) e envia `{ tipo: "PEDIR_SYNC", de: idDoNo }\n`.
- Apenas o líder atual responderá com uma mensagem `SYNC`.
- Ao receber o `SYNC`, o nó atualiza `idDoLiderAtual`, `timestampUltimoHeartbeat`, `pedidos`, `proximoIdPedido` e chama `salvarBanco()`, recuperando imediatamente tudo o que aconteceu enquanto estava fora do ar.

---

### 2.7. API HTTP / REST (Linhas 384–633)

Enquanto o TCP cuida da comunicação interna entre servidores, o `servidorHttp` é a porta de entrada para clientes externos (como o [client.js](file:///c:/Users/arthur/Desktop/IF/Trabalho%20Pr%C3%A1tico%20de%20Recupera%C3%A7%C3%A3o/client.js) ou um painel web).

#### Funções Auxiliares HTTP
- **`lerCorpoJson(req)` (Linhas 384–407):** Lê o corpo (*body*) da requisição HTTP em *chunks* via eventos `data` e `end`. Se o corpo estiver vazio, resolve com `{}`. Caso contrário, faz `JSON.parse(raw)` e rejeita a `Promise` se o JSON estiver malformado.
- **`responderJson(res, statusCode, payload)` (Linhas 414–417):** Padroniza todas as respostas da API, definindo o status HTTP, o cabeçalho `Content-Type: application/json; charset=utf-8` e enviando `JSON.stringify(payload)`.

#### `servidorHttp = http.createServer(...)` (Linhas 423–633)

**1. Suporte a CORS (Linhas 426–433):**
Define os cabeçalhos `Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods` e `Access-Control-Allow-Headers` para permitir chamadas vindas de navegadores/front-ends em outras portas. Se o método for `OPTIONS` (*preflight* do navegador), responde imediatamente com status `204 No Content`.

**2. Roteamento (Linhas 436–631):**
Extrai `metodo` (`req.method`) e `pathname` usando `new URL(...)`, tratando as seguintes rotas:

| Método e Rota | Quem Pode Atender | Comportamento e Códigos de Retorno |
| :--- | :--- | :--- |
| `GET /status` | Qualquer nó | Retorna `200` com `noId`, `idDoLiderAtual`, `eleicaoEmAndamento`, `ehLider`, `totalPedidos` e `proximoIdPedido`. |
| `GET /pedidos` | Qualquer nó | Retorna `200` com `noId`, `idDoLiderAtual` e o array `pedidos`. |
| `POST /pedidos` | **Somente o líder** | Se não for líder, retorna `409`. Valida `cliente`, `item` e `quantidade > 0` (senão retorna `400`). Dentro de `executarNaFilaDeEscrita`, cria o pedido com `id: proximoIdPedido++`, `status: "CRIADO"` e `criadoEm`, adiciona ao array, chama `salvarBanco()` e `await replicarEstadoParaSeguidores()`. Retorna `201 Created`. |
| `PUT /pedidos/:id` | **Somente o líder** | Usa regex `/^\/pedidos\/(\d+)$/` para capturar o ID numérico. Se não for líder, retorna `409`. Dentro da fila de escrita, busca o pedido pelo ID (`findIndex`); se não existir, retorna `404`. Permite atualizar `status` (convertido para maiúsculas) e/ou `quantidade` (validando `> 0`, senão `400`). Adiciona `atualizadoEm`, salva no disco, replica aos seguidores e retorna `200`. |
| `DELETE /pedidos/:id` | **Somente o líder** | Se não for líder, retorna `409`. Dentro da fila de escrita, localiza o pedido, remove com `pedidos.splice(indice, 1)`, salva no disco e replica aos seguidores. Retorna `404` se não existir ou `200` com o pedido removido. |
| Qualquer outra rota | Qualquer nó | Retorna `404` com `{ erro: "Rota nao encontrada." }`. |

---

### 2.8. Ciclo de Inicialização do Servidor (Linhas 635–647)

No final do arquivo, os servidores são iniciados em cadeia:
1. Primeiro, `servidorTcp.listen(tcpPort, "0.0.0.0", ...)` coloca a porta TCP interna no ar.
2. Somente depois que o TCP está pronto, o callback inicia `servidorHttp.listen(httpPort, "0.0.0.0", ...)`.
3. Com ambos no ar, chama `buscarEstadoAoIniciar()` para tentar se sincronizar com um líder que já exista no cluster.
4. Agenda um `setTimeout` de `300 ms`: se após esse breve intervalo `idDoLiderAtual` ainda for `null` (ou seja, nenhum líder respondeu ao `PEDIR_SYNC` nem mandou `HEARTBEAT`), chama `iniciarEleicao()` para eleger um líder.

---

## 3. Análise Detalhada do `client.js` (Cliente CLI)

O arquivo [client.js](file:///c:/Users/arthur/Desktop/IF/Trabalho%20Pr%C3%A1tico%20de%20Recupera%C3%A7%C3%A3o/client.js) é uma ferramenta de linha de comando que abstrai a complexidade do cluster para o usuário: você não precisa saber qual nó está vivo ou qual deles é o líder atual.

---

### 3.1. Lista de Portas Conhecidas (Linha 6)

```javascript
// Lista fixa com as portas HTTP dos três nós configurados no cluster
const portasServidores = [3001, 3002, 3003];
```

O cliente sempre percorre essa lista em ordem ao enviar uma requisição.

---

### 3.2. Camada de Requisição HTTP (`requisicaoHttp` — Linhas 10–55)

A função `requisicaoHttp(porta, metodo, caminho, corpo)` encapsula o módulo nativo `http.request` em uma `Promise` fácil de usar com `async/await`:

1. Se `corpo` for informado, converte para JSON (`JSON.stringify(corpo)`) e calcula o cabeçalho `Content-Length` em bytes usando `Buffer.byteLength(corpoJson)` (importante para caracteres acentuados em UTF-8).
2. Monta as opções para `localhost:<porta>`, método HTTP, caminho da rota e `Content-Type: application/json; charset=utf-8`.
3. Dispara `http.request`, acumula os pedaços da resposta (`res.on("data", ...)`) e, no evento `end`, tenta fazer `JSON.parse(texto || "{}")`. Se a resposta não for um JSON válido, devolve o texto bruto mesmo assim, sempre no formato `{ statusCode, dados }`.
4. Em caso de erro de rede (por exemplo, `ECONNREFUSED` quando aquele servidor está desligado), rejeita a `Promise` pelo evento `req.on("error", reject)`.

---

### 3.3. Descoberta do Líder e Tolerância a Falhas (`enviarComFallback` — Linhas 58–82)

A função `enviarComFallback(metodo, caminho, corpo)` é o coração da resiliência do cliente:

- Percorre cada `porta` em `portasServidores` dentro de um `for...of`.
- Tenta executar `await requisicaoHttp(porta, metodo, caminho, corpo)`.
- **Se a resposta NÃO for `409`:** Significa que o nó atendeu à requisição (seja `200`, `201`, `400` ou `404`). Ela retorna imediatamente `{ porta, ...resposta }`.
- **Se a resposta FOR `409`:** Significa que aquele nó está online, mas é um **seguidor** (e a operação era de escrita). O cliente registra esse motivo em `ultimoErro` e **continua o loop para a próxima porta** até encontrar o líder.
- **Se cair no `catch` (ex.: nó desligado):** Salva o erro em `ultimoErro` e tenta a próxima porta.
- **Se todas as portas falharem:** Lança o `ultimoErro` (ou uma mensagem padrão informando que nenhum servidor está disponível).

---

### 3.4. Interpretador de Comandos (`executarComando` — Linhas 85–161)

Extrai os argumentos do terminal com `const [, , comando, arg1, arg2, arg3] = process.argv;` e despacha a ação correspondente:

| Comando no Terminal | Requisição Enviada | Detalhes de Comportamento |
| :--- | :--- | :--- |
| `node client.js criar <cliente> <item> <quantidade>` | `POST /pedidos` | Usa valores padrão (`"Cliente padrao"`, `"Produto padrao"`, `1`) caso algum argumento seja omitido. |
| `node client.js listar` | `GET /pedidos` | Retorna os pedidos do primeiro nó disponível na lista de portas. |
| `node client.js atualizar <id> <status> <quantidade>` | `PUT /pedidos/<id>` | Monta o objeto `corpo` apenas com os campos fornecidos (`status` e/ou `quantidade`). |
| `node client.js excluir <id>` | `DELETE /pedidos/<id>` | Converte `<id>` para `Number` e solicita a exclusão ao líder. |
| `node client.js status` | `GET /status` | Consulta o estado de um nó (líder atual, se há eleição, total de pedidos). |
| `node client.js concorrente <qtd>` | `N` requisições `POST /pedidos` | Padrão `10` requisições. Cria um array `tarefas` com todas as chamadas `enviarComFallback` disparadas **sem `await` dentro do `for`**, e depois usa `await Promise.all(tarefas)` para executá-las **em paralelo**, testando a fila de escrita do líder. Ao final, imprime o resumo de cada resposta. |
| Qualquer outro / sem argumentos | *(nenhuma)* | Exibe o menu de ajuda com todos os comandos disponíveis. |

Por fim, nas linhas 158–161, `executarComando().catch(...)` captura qualquer erro não tratado (como todos os servidores fora do ar), exibe `"Erro no cliente: ..."` no console e encerra o processo com código de saída `1` (`process.exit(1)`).

---

## 4. Fluxos Completos Ponta a Ponta

### Fluxo A: Criação de Pedido com Replicação

```mermaid
sequenceDiagram
    participant CLI as client.js
    participant S1 as Nó 1 (Seguidor :3001)
    participant L as Nó 3 (Líder :3003)
    participant S2 as Nó 2 (Seguidor :3002)

    CLI->>S1: POST /pedidos
    S1-->>CLI: 409 Conflict (Não sou o líder)
    CLI->>L: POST /pedidos (via fallback)
    Note over L: Entra na filaEscrita<br/>Cria pedido e salva JSON
    L->>S1: TCP SYNC (pedidos atualizados)
    L->>S2: TCP SYNC (pedidos atualizados)
    Note over S1,S2: Atualizam memória e salvam JSON
    L-->>CLI: 201 Created (dados do pedido)
```

### Fluxo B: Queda do Líder e Nova Eleição

1. O **Nó 3** (líder) é encerrado ou cai. Ele para de enviar `HEARTBEAT`.
2. Após `3 segundos` sem receber `HEARTBEAT`, o `setInterval` do **Nó 1** ou do **Nó 2** detecta `semSinalHaMs > 3000` e chama `iniciarEleicao()`.
3. O nó que iniciou a eleição envia `ELEICAO` via TCP para os vizinhos:
   - O **Nó 3** não responde (dá erro/timeout → `null`).
   - Se o **Nó 1** iniciou, o **Nó 2** responde `{ tipo: "OK_ELEICAO", id: 2 }` e também inicia sua própria eleição.
4. Como `2 > 1`, o **Nó 1** recua e aguarda. O **Nó 2** não recebe resposta de nenhum nó com ID maior que `2`, então assume `idDoLiderAtual = 2` e faz broadcast de `VITORIA`.
5. O **Nó 1** recebe `VITORIA`, reconhece o **Nó 2** como líder e volta ao ciclo normal de `HEARTBEAT`.

### Fluxo C: Teste de Concorrência (`node client.js concorrente 10`)

1. O [client.js](file:///c:/Users/arthur/Desktop/IF/Trabalho%20Pr%C3%A1tico%20de%20Recupera%C3%A7%C3%A3o/client.js) dispara 10 requisições `POST /pedidos` simultaneamente com `Promise.all`.
2. Todas chegam ao líder quase ao mesmo tempo (após eventual fallback de `409`).
3. No líder, cada requisição chama `executarNaFilaDeEscrita(...)`, formando uma cadeia sequencial de Promises.
4. Os pedidos recebem IDs sequenciais sem colisões (`1, 2, 3, ..., 10`), cada um é salvo em disco e replicado de forma ordenada.

---

## 5. Observações Técnicas e Pontos de Atenção no Código Atual

Durante a análise linha a linha de [server.js](file:///c:/Users/arthur/Desktop/IF/Trabalho%20Pr%C3%A1tico%20de%20Recupera%C3%A7%C3%A3o/server.js) e [client.js](file:///c:/Users/arthur/Desktop/IF/Trabalho%20Pr%C3%A1tico%20de%20Recupera%C3%A7%C3%A3o/client.js), foram identificados alguns detalhes sutis no código atual que vale a pena conhecer para estudo e eventual correção:

1. **Divergência no nome do campo do líder em mensagens `SYNC`:**
   - Em `replicarEstadoParaSeguidores()` (linha 143) e na resposta a `PEDIR_SYNC` (linha 314), o líder envia a propriedade `idDoLiderAtual`.
   - Porém, ao receber `SYNC` no `servidorTcp` (linha 297) e em `buscarEstadoAoIniciar()` (linha 349), o código lê `msg.liderId` (que resulta em `undefined` nessas mensagens). Nas mensagens `HEARTBEAT` e `VITORIA`, o nome usado é `liderId`, o que acaba corrigindo `idDoLiderAtual` logo no próximo heartbeat.

2. **Divergência entre `proximoIdPedido` e `proximoId`:**
   - `salvarBanco()`, `VITORIA`, `SYNC` e `PEDIR_SYNC` gravam/enviam o campo com o nome `proximoIdPedido`.
   - Entretanto, `carregarBanco()` (linha 81), `VITORIA` (linha 291), `SYNC` (linha 302) e `buscarEstadoAoIniciar()` (linha 352) leem `dados.proximoId` / `msg.proximoId`. Como esse campo vem `undefined`, o valor cai no fallback (`|| 1` ou `pedidos.length + 1`).

3. **`carregarBanco()` definida, mas não chamada na inicialização:**
   - A função `carregarBanco()` está implementada nas linhas 65–89 de [server.js](file:///c:/Users/arthur/Desktop/IF/Trabalho%20Pr%C3%A1tico%20de%20Recupera%C3%A7%C3%A3o/server.js), mas não é invocada quando o servidor inicia. Se um nó reiniciar sozinho (sem nenhum outro nó líder vivo para responder ao `buscarEstadoAoIniciar()`), ele começará com `pedidos = []` em memória até que `carregarBanco()` seja chamada no boot.

4. **Log de resumo no comando `concorrente` do `client.js`:**
   - Na linha 142 de [client.js](file:///c:/Users/arthur/Desktop/IF/Trabalho%20Pr%C3%A1tico%20de%20Recupera%C3%A7%C3%A3o/client.js), o resumo imprime `resultado.dados?.noId ?? "?"`. Como o `POST /pedidos` em [server.js](file:///c:/Users/arthur/Desktop/IF/Trabalho%20Pr%C3%A1tico%20de%20Recupera%C3%A7%C3%A3o/server.js) (linhas 504–508) retorna `liderId` em vez de `noId`, esse campo aparece como `?` no resumo do terminal (embora a porta e o ID do pedido apareçam normalmente).

5. **Comentário de timeout em `enviarTcp`:**
   - Na linha 106 de [server.js](file:///c:/Users/arthur/Desktop/IF/Trabalho%20Pr%C3%A1tico%20de%20Recupera%C3%A7%C3%A3o/server.js), o código define `socket.setTimeout(1000)` (1 segundo), enquanto o comentário menciona `2s`.
