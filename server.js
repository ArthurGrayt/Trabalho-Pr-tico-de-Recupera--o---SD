const http = require("http"); // vai cuidar das requisições REST dos clientes
const net = require("net"); // comunicação via sockets entre servidores
const { DatabaseSync } = require("node:sqlite"); // banco SQLite nativo do Node.js (1 banco por no)

// função para percorrer cada argumento que começa com -- tira o
//  -- e divide no sinal de =  (id = 2 --> separa em chave id e valor 2 )
// e monta objeto com isso 
// função para percorrer cada argumento que começa com -- tira o
//  -- e divide no sinal de =  (id = 2 --> separa em chave id e valor 2 )
// e monta objeto com isso 
function lerArgs() {
  const args = {};
  for (const item of process.argv.slice(2)) { // para nao pegar o "node server.js "
    if (item.startsWith("--")) {
      const [chave, valor] = item.slice(2).split("=");
      args[chave] = valor;
    }
  }
  return args;
}

const args = lerArgs();
const idDoNo = Number(args.id); // pego o id do args e transforma em numero
const httpPort = Number(args.httpPort); // pega a porta que passei no terminal e converte pra numero
const tcpPort = Number(args.tcpPort); // pega a porta que passei no terminal e converte pra numero

// monta a lista de vizinhos a partir de --peers=host:porta,host:porta
// o orquestrador usa esse mesmo parametro para incluir o monitor de heartbeat
const nosVizinhos = String(args.peers || "")
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean)
  .map((item) => {
    const [host, porta] = item.split(":");
    return { host, port: Number(porta) };
  })
  .filter((peer) => peer.host && Number.isFinite(peer.port) && peer.port > 0);

// monta o nome do arquivo do bd SQLite do servidor ex: id = 1 --> banco_no_1.sqlite
const arquivoBanco = `banco_no_${idDoNo}.sqlite`;
const db = new DatabaseSync(arquivoBanco); // abre (ou cria) a conexao sincrona com o arquivo SQLite deste no

let pedidos = []; //array de pedidos do servidor 
let proximoIdPedido = 1; // prox num de um pedido,pra n repetir ids
let idDoLiderAtual = null; // lider atual do cluster (ainda nao foi eleito)
let eleicaoEmAndamento = false; // toggle bool de eleiçoes
let timestampUltimoHeartbeat = Date.now(); //guarda o horario atual em ms
let filaEscrita = Promise.resolve(); // começa com promessa já escrita e serve como fila de espera
const ultimoHeartbeatPorNo = {}; // mapa { [noId]: timestamp } para monitorar todos os nos
const nosInativos = new Set(); // evita repetir o log de no inativo a cada segundo

// Normaliza registros vindos da tabela pedidos do SQLite
function mapearLinhaParaPedido(linha) {
  // converte colunas snake_case do SQLite (criado_em/atualizado_em) para o padrao camelCase usado na API
  return {
    id: Number(linha.id),
    cliente: linha.cliente,
    item: linha.item,
    quantidade: Number(linha.quantidade),
    status: linha.status,
    criadoEm: linha.criado_em || linha.criadoEm || null,
    atualizadoEm: linha.atualizado_em || linha.atualizadoEm || null
  };
}

// Garante que proximoIdPedido fique sempre acima do maior ID ja existente
function recalcularProximoIdPedido() {
  // percorre a lista para encontrar o maior id atual
  const maiorId = pedidos.reduce((max, p) => Math.max(max, Number(p.id) || 0), 0);
  // se o maior id + 1 ultrapassar o contador, atualiza proximoIdPedido
  if (maiorId + 1 > proximoIdPedido) {
    proximoIdPedido = maiorId + 1;
  }
}

// Migration idempotente: garante a tabela pedidos no banco SQLite deste no
function rodarMigration() {
  // executa o DDL diretamente no banco para criar a tabela caso ainda nao exista
  db.exec(`
    CREATE TABLE IF NOT EXISTS pedidos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cliente TEXT NOT NULL,
      item TEXT NOT NULL,
      quantidade INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'CRIADO',
      criado_em TEXT NOT NULL,
      atualizado_em TEXT
    );
  `);
}

function salvarBanco() {  // cria ou sobrescreve os dados na tabela do banco SQLite
  rodarMigration(); // garante que a tabela exista antes de iniciar a gravacao
  db.exec("BEGIN"); // inicia uma transacao para gravar tudo de forma atomica
  try {
    db.prepare("DELETE FROM pedidos").run(); // limpa o estado antigo para espelhar a lista atual
    // prepara a query parametrizada (previne SQL injection e melhora performance no loop)
    const inserir = db.prepare(`
      INSERT INTO pedidos (id, cliente, item, quantidade, status, criado_em, atualizado_em)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    // regrava cada pedido da memoria na tabela pedidos
    for (const p of pedidos) {
      inserir.run(
        p.id,
        p.cliente,
        p.item,
        p.quantidade,
        p.status,
        p.criadoEm || new Date().toISOString(),
        p.atualizadoEm || null
      );
    }
    db.exec("COMMIT"); // confirma todas as alteracoes no disco
  } catch (err) {
    db.exec("ROLLBACK"); // desfaz tudo caso ocorra algum erro no meio da gravacao
    throw err;
  }
}

function carregarBanco() {
  rodarMigration(); // garante que a tabela exista antes de consultar

  // olha se ja existem registros no banco banco_no_<id>.sqlite
  // se existir quer dizer que o servidor ja tem dados de antes
  // vamos ler com SELECT e recuperar os pedidos e o proximo id de pedido
  const linhas = db.prepare("SELECT * FROM pedidos ORDER BY id ASC").all();
  pedidos = linhas.map(mapearLinhaParaPedido); // normaliza cada linha retornada do SQLite
  recalcularProximoIdPedido(); // ajusta o contador para nao colidir com IDs carregados

  console.log(
    `[No ${idDoNo}] Banco SQLite ${arquivoBanco} carregado (${pedidos.length} pedido(s), proximoIdPedido=${proximoIdPedido}).`
  );
}

carregarBanco(); // carrega os dados persistidos assim que o processo sobe

function executarNaFilaDeEscrita(fn) {

  // pega a promessa da ponta da filaEscrita  
  // e agenda outra escrita pra rodar assim qprimeia o utra acabar
  filaEscrita = filaEscrita.then(fn, fn);
  return filaEscrita;
}


// pra enviar msg para um  servidor especifico
function enviarTcp(peer, mensagem) {
  return new Promise((resolve) => {

    // cria um canal de rede TCP para falar com outro processo 
    const socket = new net.Socket();
    socket.setTimeout(1000); // timeout de 2s pra nao travar 

    // tenta conectar com vizinho (host e port)
    socket.connect(peer.port, peer.host, () => {
      // transforma obj js em txt json  e usa /n pra marcar onde termina a msg
      socket.write(JSON.stringify(mensagem) + "\n"); //
      socket.end(); // fecha o socket 
      resolve(true); // avisa que deu certo 
    });

    // se der timeout ou errro fecha o socket forçadamente  com o resolve(false)
    socket.on("timeout", () => {
      socket.destroy();
      resolve(false);
    });

    socket.on("error", () => {
      socket.destroy();
      resolve(false);
    });
  });
}


// funcao pra mandar msg pra todos 
async function broadcastTcp(mensagem) {
  // mapeia os vizinhos e envia mensagem pra todos 
  // manda tudo simultaneamente e espera terminar 
  await Promise.all(nosVizinhos.map((peer) => enviarTcp(peer, mensagem)));
}

// copia o estado do lider pros seguidores
async function replicarEstadoParaSeguidores() {
  if (idDoLiderAtual !== idDoNo) return; // garante que so o lider atual mande sync
  await broadcastTcp({ // manda mensagem com lista de pedidos ,prox id 
    tipo: "SYNC",
    de: idDoNo,
    idDoLiderAtual,
    pedidos,
    proximoIdPedido
  });
}


async function iniciarEleicao() {
  if (eleicaoEmAndamento) return;

  const liderAnterior = idDoLiderAtual;
  // retornar estado de eleicao true pra nao ter mais de uma nunca
  eleicaoEmAndamento = true;
  console.log(
    `[No ${idDoNo}] Eleicao Bully iniciada (lider anterior: ${liderAnterior ?? "nenhum"}).`
  );

  // ainda nao sabe se tem algum no com id maior que esse
  let algumMaiorRespondeu = false;

  for (const peer of nosVizinhos) {
    // pede resposta dos outros nós e espera responderem
    const resposta = await pedirRespostaEleicao(peer);
    // a resposta vai ser uma msg de voto ou null 

    // se algum nó de id maior responder ele vira o lider 
    if (resposta && resposta.id > idDoNo) {
      algumMaiorRespondeu = true;
    }
  }

  // se ninguem maior responder o no atual vira lider
  if (!algumMaiorRespondeu) {
    idDoLiderAtual = idDoNo;
    eleicaoEmAndamento = false; // eleicao acabou 
    console.log(`[No ${idDoNo}] Eleito lider do cluster (idDoLiderAtual=${idDoNo}).`);
    //avisa todo mundo que ele foi eleito 
    await broadcastTcp({
      tipo: "VITORIA",
      liderId: idDoNo,
      pedidos,
      proximoIdPedido
    });
  } else { // caso um no maior responda 
    setTimeout(() => { // espera um tempo pra ele responder 
      eleicaoEmAndamento = false; // eleicao terminada
      // se ninguem se elegeu puxa outra eleição
      if (idDoLiderAtual === idDoNo || idDoLiderAtual === null) {
        iniciarEleicao();
      }
    }, 1500);
  }
}


function pedirRespostaEleicao(peer) {
  return new Promise((resolve) => {
    // cria um conexao com outro no 
    const socket = new net.Socket();
    let respondeu = false;
    socket.setTimeout(800); //timeout pra esperar voto dele 

    // conecta a outro no pela port e host 
    socket.connect(peer.port, peer.host, () => {
      // avisa que tá rolando eleição 
      socket.write(JSON.stringify({ tipo: "ELEICAO", de: idDoNo }) + "\n");
    });

    // escute os dados vindos de outro no 
    socket.on("data", (chunk) => {

      // converte dados em textos,quebra de linha e remoçao de linhas vazias
      const linhas = chunk.toString("utf8").split("\n").filter(Boolean);

      // itera pelas linhas 
      for (const linha of linhas) {
        try {
          // ve se o  nó respondeu que confirma a eleição 
          const msg = JSON.parse(linha);
          if (msg.tipo === "OK_ELEICAO") {
            respondeu = true; // no respondeu 
            socket.destroy(); //fecha o socket 
            resolve(msg); // resolve a promessa de mensagem de confirmação  
            return;
          }
        } catch (_) { }
      }
    });

    // se der erro ou demorar demais a responder 
    socket.on("timeout", () => {
      socket.destroy();
      if (!respondeu) resolve(null);
    });

    socket.on("error", () => {
      socket.destroy();
      if (!respondeu) resolve(null);
    });
  });
}

// servidor ouvindo outro nos 
const servidorTcp = net.createServer((socket) => {

  // guarda txt incompleto 
  let buffer = "";

  // roda sempre que chegam dados 
  socket.on("data", (chunk) => {

    // junta os bytes novos convertidos em txt aos que já tavam no buffer
    buffer += chunk.toString("utf8");
    const linhas = buffer.split("\n"); // quebra de linhas 
    buffer = linhas.pop(); // tira o ultimo elemento do array e devolve pro buffer
    // se veio inteira é /n e se nao guarda e espera o resto

    // lendo as linhas 
    for (const linha of linhas) {
      // pula linha em braanco 
      if (!linha.trim()) continue;
      let msg;
      try { // tenta passsar o texto json para um obj msg
        msg = JSON.parse(linha);
      } catch (_) {
        continue; // se nao der só pula pra proxima linha 
      }

      // qualquer no avisa que ta vivo via heartbeat
      if (msg.tipo === "HEARTBEAT") {
        // identifica qual no enviou o sinal e registra o horario atual
        const remetente = msg.de ?? msg.liderId;
        if (remetente !== undefined && remetente !== null) {
          ultimoHeartbeatPorNo[remetente] = Date.now();
          // se o no estava marcado como inativo, remove do Set e registra o retorno
          if (nosInativos.has(remetente)) {
            nosInativos.delete(remetente);
            console.log(`[No ${idDoNo}] No ${remetente} voltou a ficar ATIVO.`);
          }
        }

        // se o heartbeat veio do lider, atualiza o relogio de lideranca
        if (msg.liderId !== undefined && msg.liderId !== null && remetente === msg.liderId) {
          idDoLiderAtual = msg.liderId;
          timestampUltimoHeartbeat = Date.now();
        }

        // outro no pediu eleição
      } else if (msg.tipo === "ELEICAO") {
        socket.write(JSON.stringify({ tipo: "OK_ELEICAO", id: idDoNo }) + "\n");
        iniciarEleicao();

        // outro no venceu a eleicao 
      } else if (msg.tipo === "VITORIA") {
        idDoLiderAtual = msg.liderId;
        eleicaoEmAndamento = false;
        timestampUltimoHeartbeat = Date.now();
        console.log(`[No ${idDoNo}] Lideranca reconhecida: No ${idDoLiderAtual}.`);

        // se a lista de pedidos do obj msg enviado pelo lider for um array e tiver pelo menos 1 item
        // e se esse no tiver uma lista vazia -> pegamos os pedidos do lider  
        if (Array.isArray(msg.pedidos) && msg.pedidos.length > 0 && pedidos.length === 0) {

          pedidos = msg.pedidos.map(mapearLinhaParaPedido);
          // atualiza o proximo id de pedido e caso nao venha calcula manual
          proximoIdPedido = Number(msg.proximoId ?? msg.proximoIdPedido) || pedidos.length + 1;
          recalcularProximoIdPedido();
          salvarBanco();
        }

        // Lider mandou o estado oficial dos pedidos 
      } else if (msg.tipo === "SYNC") {
        idDoLiderAtual = msg.liderId ?? msg.idDoLiderAtual; // atualizamos o lider nesse nó 
        timestampUltimoHeartbeat = Date.now();

        // atualizamos os pedidos e o proximo num 
        pedidos = Array.isArray(msg.pedidos) ? msg.pedidos.map(mapearLinhaParaPedido) : [];
        proximoIdPedido = Number(msg.proximoId ?? msg.proximoIdPedido) || 1;
        recalcularProximoIdPedido();
        salvarBanco();

        console.log(
          `[No ${idDoNo}] Estado sincronizado com lider No ${idDoLiderAtual} em ${arquivoBanco} (${pedidos.length} pedido(s), proximoIdPedido=${proximoIdPedido}).`
        );

        // um no novo entrou ou voltou a ficar online e pediu o estado atual 
      } else if (msg.tipo === "PEDIR_SYNC") {
        if (idDoLiderAtual === idDoNo) { // se esse no for lider ele responde 
          socket.write(
            JSON.stringify({
              tipo: "SYNC",
              de: idDoNo,
              idDoLiderAtual,
              pedidos,
              proximoIdPedido
            }) + "\n"
          );
        }
      }
    }
  });
});

// funcao pra pedir dados ao lider quando o no liga ou retorna de queda 
function buscarEstadoAoIniciar() {

  // conecta com os outros nos 
  for (const peer of nosVizinhos) {
    const socket = new net.Socket();
    socket.setTimeout(800);

    // envia pedido de sync  
    socket.connect(peer.port, peer.host, () => {
      socket.write(JSON.stringify({ tipo: "PEDIR_SYNC", de: idDoNo }) + "\n");
    });

    // o lider atual vai responder ele 


    // quebra de linhas 
    socket.on("data", (chunk) => {
      const linhas = chunk.toString("utf8").split("\n").filter(Boolean);
      for (const linha of linhas) {
        try {
          // pego o json e transformo em obj js msg
          const msg = JSON.parse(linha);
          if (msg.tipo === "SYNC" && Array.isArray(msg.pedidos)) {
            idDoLiderAtual = msg.liderId ?? msg.idDoLiderAtual;
            timestampUltimoHeartbeat = Date.now();
            pedidos = msg.pedidos.map(mapearLinhaParaPedido);
            proximoIdPedido = Number(msg.proximoId ?? msg.proximoIdPedido) || 1;
            recalcularProximoIdPedido();
            salvarBanco();
            console.log(
              `[No ${idDoNo}] Resync inicial concluido via No ${idDoLiderAtual} em ${arquivoBanco} (${pedidos.length} pedido(s)).`
            );
            // Regra do algoritmo Bully: se este no tem ID maior que o lider atual, assume a lideranca apos sincronizar
            if (idDoLiderAtual !== null && idDoNo > idDoLiderAtual) {
              // Dispara eleicao Bully ja com o banco local atualizado para nao perder pedidos
              iniciarEleicao();
            }
          }
        } catch (_) { }
      }
      socket.destroy(); // fecho a conexao 
    });

    // se ninguem responder ou responder erro eu fecho a conexao
    socket.on("timeout", () => socket.destroy());
    socket.on("error", () => socket.destroy());
  }
}

setInterval(async () => { // a cada 1s todos os nos enviam heartbeat para os vizinhos
  await broadcastTcp({ tipo: "HEARTBEAT", de: idDoNo, liderId: idDoLiderAtual });

  const agora = Date.now();

  // verifica se algum vizinho conhecido ficou inativo (> 3s sem heartbeat)
  for (const [noIdStr, ultimoTs] of Object.entries(ultimoHeartbeatPorNo)) {
    const noId = Number(noIdStr);
    if (agora - ultimoTs > 3000 && !nosInativos.has(noId)) {
      nosInativos.add(noId);
      console.log(`[No ${idDoNo}] No ${noId} detectado como INATIVO (>3000ms sem heartbeat).`);
    }
  }

  if (idDoLiderAtual !== idDoNo) {
    // se esse no nao for lider ele verifica quando foi o ultimo sinal do lider 
    const semSinalHaMs = agora - timestampUltimoHeartbeat;

    // se foi mais de 3s avisa que o lider morreu 
    // e solicita eleição
    if (semSinalHaMs > 3000) {
      console.log(
        `[No ${idDoNo}] Timeout de heartbeat (${semSinalHaMs}ms sem sinal do lider No ${idDoLiderAtual ?? "?"}); disparando eleicao.`
      );
      iniciarEleicao();
    }
  }
}, 1000);


function lerCorpoJson(req) { // le o body do json 
  return new Promise((resolve, reject) => { // retorna promessa de leitura 
    let raw = "";
    // vai convertendo os pedaços aos poucos em texxto 
    req.on("data", (chunk) => {
      raw += chunk.toString("utf8");
    });

    // quando acaba de receber tudo 
    req.on("end", () => {
      if (!raw.trim()) { // se veio vazio 
        resolve({}); // retorna obj vazio 
        return;
      }
      try { // tenta transformar em json 
        resolve(JSON.parse(raw)); // se deu certo retornar o obj 
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject); // se deu errado rejeita a promessa

  });
}


// padrozina as respostas em json
// res obj de resposta http, 
// statuscode :codigo http ( ex: 200 (ok))
// payload o obj ou array js que ira virar texto json 
function responderJson(res, statusCode, payload) {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload)); // encerra conexao e escreve o corpo da resposta 
}

// cria o servidor 
//  req-> requisicao do cliente,
// res -> resposta(obj)
// async -> pra ser assincrona e dar pra usar await
const servidorHttp = http.createServer(async (req, res) => {
  // libera o painel servido em outra origem (ex: http://localhost:8080)
  // sao apenas cabecalhos HTTP, a logica distribuida continua igual
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  // monta a url usando host da req ou entao localhost de fallback
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  // guarda na const o metodo http da req (ex:post)
  const metodo = req.method;
  const pathname = url.pathname; // caminho da rota

  // se for get pra rota /status 
  if (metodo === "GET" && pathname === "/status") {
    return responderJson(res, 200, {
      noId: idDoNo,
      idDoLiderAtual,
      eleicaoEmAndamento,
      ehLider: idDoLiderAtual === idDoNo,
      totalPedidos: pedidos.length,
      proximoIdPedido,
      bancoLocal: arquivoBanco,
      nosInativos: Array.from(nosInativos)
    });
  }

  // se for get pra rota /pedidos 
  if (metodo === "GET" && pathname === "/pedidos") {
    return responderJson(res, 200, {
      noId: idDoNo,
      idDoLiderAtual,
      pedidos
    });
  }
  // verifica se e o lider 
  if (metodo === "POST" && pathname === "/pedidos") {
    // somente o lider pode criar pedidos em outros nos 
    if (idDoLiderAtual !== idDoNo) {
      return responderJson(res, 409, {
        erro: "Este no nao e o lider atual.",
        noId: idDoNo,
        idDoLiderAtual
      });
    }

    try {
      // pega o corpo do json e extrai cliente,item e qtde
      const body = await lerCorpoJson(req);
      const cliente = String(body.cliente || "").trim();
      const item = String(body.item || "").trim();
      const quantidade = Number(body.quantidade ?? 1); // se n vier ,padrão é 1

      // se cliente,item ou numero forem  0 ou menor retorna erro 
      if (!cliente || !item || !Number.isFinite(quantidade) || quantidade <= 0) {
        return responderJson(res, 400, {
          erro: "Informe cliente, item e quantidade maior que zero."
        });
      }

      // monta novo pedido e coloca ele na fila  
      let novoPedido;
      await executarNaFilaDeEscrita(async () => {
        rodarMigration(); // lider garante a migration do banco antes de gravar o pedido
        const idGerado = proximoIdPedido++; // gera o id e ja avanca proximoIdPedido para o proximo pedido
        novoPedido = {
          id: idGerado,
          cliente,
          item,
          quantidade,
          status: "CRIADO",
          criadoEm: new Date().toISOString(),
          atualizadoEm: null
        };
        // adiciona nos pedidos e salva no banco
        pedidos.push(novoPedido);
        recalcularProximoIdPedido();
        salvarBanco();
        // sicroniza com os nos seguidores 
        await replicarEstadoParaSeguidores();
        // registra no log do lider que o pedido foi criado e replicado via SYNC
        console.log(
          `[No ${idDoNo}] Lider criou pedido #${novoPedido.id} (${cliente} - ${item} x${quantidade}) e replicou via SYNC.`
        );
      });

      return responderJson(res, 201, {
        mensagem: "Pedido criado com sucesso.",
        pedido: novoPedido,
        liderId: idDoNo
      });
    } catch (_) {
      // caso o json do cliente seja invalido 
      return responderJson(res, 400, { erro: "JSON invalido no corpo da requisicao." });
    }
  }

  const matchPedido = pathname.match(/^\/pedidos\/(\d+)$/);
  // verifica se o caminho tem o padrao /pedidos/1 
  // e captura numero na const 

  // verifica se é o lider,somente lider escreve
  if (metodo === "PUT" && matchPedido) {
    if (idDoLiderAtual !== idDoNo) {
      return responderJson(res, 409, {
        erro: "Este no nao e o lider atual.",
        noId: idDoNo,
        idDoLiderAtual
      });
    }

    const idAlvo = Number(matchPedido[1]);
    // pega numero de pedido,passa pra num e guarda na const 

    try { // validacao do json 
      const body = await lerCorpoJson(req);
      let pedidoAtualizado = null;
      let naoEncontrado = false;

      // coloca alteracao na fila de escrita do lider 
      await executarNaFilaDeEscrita(async () => {
        // ve no array pedidos se a posicao do elemento é igual ao idAlvo 
        const indice = pedidos.findIndex((p) => p.id === idAlvo);
        if (indice === -1) {  // ve se o pedido com idAlvo nao foi encontrado 
          naoEncontrado = true; // marca que nao achou pra voltar erro 404 dps 
          return;
        }

        const atual = pedidos[indice]; // guarda em atual o pedido original dessa posicao no array
        const proximoStatus = // define novo status do pedido 
          typeof body.status === "string" && body.status.trim() // ve se o status do body foi enviado como txt e nao esta vazio
            ? body.status.trim().toUpperCase()
            : atual.status; // se nao tem status valido usamos o que ja ta 

        const proximaQuantidade =  // se cliente mandou qtde no body convertemos pra num
          // se nao mantemos a atual 
          body.quantidade !== undefined ? Number(body.quantidade) : atual.quantidade;

        //verifica se a qtde é valida  
        if (!Number.isFinite(proximaQuantidade) || proximaQuantidade <= 0) {
          throw new Error("QUANTIDADE_INVALIDA");
        }

        //montagem do obj que vai substituir o pedido antigo 
        pedidoAtualizado = {
          ...atual,
          status: proximoStatus,
          quantidade: proximaQuantidade,
          atualizadoEm: new Date().toISOString()
        };

        // substitui o item antigo pelo novo 
        pedidos[indice] = pedidoAtualizado;
        recalcularProximoIdPedido();
        salvarBanco();
        await replicarEstadoParaSeguidores();
        // registra no log do lider que o pedido foi atualizado e replicado via SYNC
        console.log(
          `[No ${idDoNo}] Lider atualizou pedido #${pedidoAtualizado.id} (status=${pedidoAtualizado.status}, qtd=${pedidoAtualizado.quantidade}) e replicou via SYNC.`
        );
      });

      //verifica se o pedido nao existia 
      if (naoEncontrado) {
        return responderJson(res, 404, { erro: `Pedido ${idAlvo} nao encontrado.` });
      }


      return responderJson(res, 200, {
        mensagem: "Pedido atualizado com sucesso.",
        pedido: pedidoAtualizado,
        liderId: idDoNo
      });

      // retorno de erros 
    } catch (err) {
      if (err && err.message === "QUANTIDADE_INVALIDA") {
        return responderJson(res, 400, { erro: "Quantidade deve ser maior que zero." });
      }
      return responderJson(res, 400, { erro: "JSON invalido no corpo da requisicao." });
    }
  }

  // rota para remover um pedido pelo ID (somente o lider pode excluir)
  if (metodo === "DELETE" && matchPedido) {
    if (idDoLiderAtual !== idDoNo) {
      return responderJson(res, 409, {
        erro: "Este no nao e o lider atual.",
        noId: idDoNo,
        idDoLiderAtual
      });
    }

    const idAlvo = Number(matchPedido[1]); // extrai o ID da URL e converte para numero
    let pedidoRemovido = null;

    // serializa a remocao na fila de escrita do lider
    await executarNaFilaDeEscrita(async () => {
      const indice = pedidos.findIndex((p) => p.id === idAlvo);
      if (indice === -1) { // se nao encontrou o pedido, sai sem alterar nada
        return;
      }

      [pedidoRemovido] = pedidos.splice(indice, 1); // remove o pedido do array e guarda o item removido
      recalcularProximoIdPedido(); // mantem proximoIdPedido consistente
      salvarBanco(); // persiste a remocao no SQLite local
      await replicarEstadoParaSeguidores(); // propaga o estado atualizado via SYNC
      // registra no log do lider que o pedido foi removido e replicado via SYNC
      console.log(
        `[No ${idDoNo}] Lider removeu pedido #${pedidoRemovido.id} e replicou via SYNC.`
      );
    });

    // se nao existia pedido com esse ID, retorna 404
    if (!pedidoRemovido) {
      return responderJson(res, 404, { erro: `Pedido ${idAlvo} nao encontrado.` });
    }

    return responderJson(res, 200, {
      mensagem: "Pedido removido com sucesso.",
      pedido: pedidoRemovido,
      liderId: idDoNo
    });
  }

  // se a req não bater com nenhuma dos ifs
  return responderJson(res, 404, { erro: "Rota nao encontrada." });

});

// Log e encerramento limpo ao interromper o no (Ctrl + C / SIGTERM)
function encerrarNo(sinal) {
  console.log(`\n[No ${idDoNo}] Interrupcao detectada (${sinal}). Encerrando no...`);
  try {
    // fecha os servidores de rede e a conexao com o banco SQLite antes de sair
    servidorHttp.close();
    servidorTcp.close();
    db.close();
  } catch (_) {}
  console.log(`[No ${idDoNo}] Servidor e banco ${arquivoBanco} encerrados.`);
  process.exit(0); // encerra o processo do Node.js
}

// registra os ouvintes para interrupcao manual (Ctrl+C) e encerramento pelo sistema
process.on("SIGINT", () => encerrarNo("SIGINT"));
process.on("SIGTERM", () => encerrarNo("SIGTERM"));

// sobe primeiro o servidor TCP interno em todas as interfaces de rede
servidorTcp.listen(tcpPort, "0.0.0.0", () => {
  console.log(`[No ${idDoNo}] Escutando TCP interno na porta ${tcpPort}`);

  // em seguida sobe a API REST HTTP para atender os clientes
  servidorHttp.listen(httpPort, "0.0.0.0", () => {
    console.log(`[No ${idDoNo}] API HTTP rodando em http://localhost:${httpPort}`);
    buscarEstadoAoIniciar(); // tenta sincronizar com um lider ja ativo antes de iniciar eleicao
    setTimeout(() => {
      // Aguarda 1500ms para os demais nos terminarem de subir em paralelo
      // Dispara a eleicao Bully se nao houver lider ou se este no tiver ID maior que o lider atual
      if (idDoLiderAtual === null || idDoNo > idDoLiderAtual) {
        iniciarEleicao();
      }
    }, 1500);
  });
});