// Importa o modulo nativo http para enviar requisicoes REST aos servidores
const http = require("http");

// Lista das portas HTTP dos servidores (--httpPort de cada no do cluster)
// Tenta nesta ordem ate algum no responder como lider
const portasServidores = [3001, 3002, 3003];

// Funcao auxiliar que executa uma requisicao HTTP para uma porta especifica
// porta: porta http do no | metodo: verbo http | caminho: rota (ex: /pedidos) | corpo: objeto js que vira json
function requisicaoHttp(porta, metodo, caminho, corpo) {
  // Retorna uma Promise com o status HTTP e os dados da resposta
  return new Promise((resolve, reject) => {
    // Converte o objeto do corpo para string JSON se ele existir
    const corpoJson = corpo ? JSON.stringify(corpo) : null;
    // Configura os parametros da requisicao HTTP
    const opcoes = {
      hostname: "localhost",
      port: porta,
      path: caminho,
      method: metodo,
      headers: {
        "Content-Type": "application/json; charset=utf-8"
      }
    };

    // Se houver corpo JSON, adiciona o cabecalho Content-Length em bytes
    if (corpoJson) {
      opcoes.headers["Content-Length"] = Buffer.byteLength(corpoJson);
    }

    // Cria e envia a requisicao HTTP
    const req = http.request(opcoes, (res) => {
      let texto = "";
      // Acumula os pedacos da resposta recebida do servidor
      res.on("data", (chunk) => (texto += chunk));
      // Quando a resposta termina de chegar
      res.on("end", () => {
        try {
          // Tenta converter o texto da resposta em objeto JSON
          resolve({ statusCode: res.statusCode, dados: JSON.parse(texto || "{}") });
        } catch (_) {
          // Se nao for JSON valido, retorna o texto bruto
          resolve({ statusCode: res.statusCode, dados: texto });
        }
      });
    });

    // Rejeita a Promise em caso de erro de conexao (ex: servidor desligado)
    req.on("error", reject);
    // Escreve o corpo JSON na requisicao caso exista
    if (corpoJson) req.write(corpoJson);
    // Finaliza o envio da requisicao
    req.end();
  });
}

// Tenta enviar a requisicao percorrendo as portas conhecidas ate obter resposta valida
async function enviarComFallback(metodo, caminho, corpo) {
  // Guarda o ultimo erro para exibir caso nenhum servidor responda
  let ultimoErro = null;

  // Testa cada porta da lista em ordem
  for (const porta of portasServidores) {
    try {
      // Faz a chamada HTTP na porta atual
      const resposta = await requisicaoHttp(porta, metodo, caminho, corpo);
      // 409 = o no respondeu, mas nao e o lider atual: tenta o proximo no
      if (resposta.statusCode !== 409) {
        return { porta, ...resposta };
      }
      ultimoErro = new Error(
        `No da porta ${porta} nao e o lider atual.`
      );
    } catch (err) {
      // Salva o erro e tenta a proxima porta
      ultimoErro = err;
    }
  }

  // Se todas as portas falharam, lanca erro
  throw ultimoErro || new Error("Nenhum servidor disponivel no momento.");
}

// Funcao principal que interpreta o comando digitado no terminal
async function executarComando() {
  // Extrai os argumentos passados apos "node client.js"
  const [, , comando, arg1, arg2, arg3] = process.argv;

  // Comando: node client.js criar <cliente> <item> <quantidade>
  if (comando === "criar") {
    const resposta = await enviarComFallback("POST", "/pedidos", {
      cliente: arg1 || "Cliente padrao",
      item: arg2 || "Produto padrao",
      quantidade: Number(arg3) || 1
    });
    console.log("Resposta:", JSON.stringify(resposta, null, 2));
  } else if (comando === "listar") {
    // Comando: node client.js listar
    const resposta = await enviarComFallback("GET", "/pedidos");
    console.log("Resposta:", JSON.stringify(resposta, null, 2));
  } else if (comando === "atualizar") {
    // Comando: node client.js atualizar <id> <status> <quantidade>
    // O servidor so aceita status e quantidade no PUT (item nao e alterado)
    const idAlvo = Number(arg1);
    const corpo = {};
    if (arg2) corpo.status = arg2;
    if (arg3 !== undefined) corpo.quantidade = Number(arg3);
    const resposta = await enviarComFallback("PUT", `/pedidos/${idAlvo}`, corpo);
    console.log("Resposta:", JSON.stringify(resposta, null, 2));
  } else if (comando === "excluir") {
    // Comando: node client.js excluir <id>
    const idAlvo = Number(arg1);
    const resposta = await enviarComFallback("DELETE", `/pedidos/${idAlvo}`);
    console.log("Resposta:", JSON.stringify(resposta, null, 2));
  } else if (comando === "status") {
    // Comando: node client.js status (mostra lider, eleicao e total de pedidos do no)
    const resposta = await enviarComFallback("GET", "/status");
    console.log("Resposta:", JSON.stringify(resposta, null, 2));
  } else if (comando === "concorrente") {
    // Comando: node client.js concorrente <quantidadeRequisicoes> (Requisito 7)
    const total = Number(arg1) || 10;
    // Array que vai armazenar todas as Promises disparadas em paralelo
    const tarefas = [];

    // Cria "total" requisicoes POST sem esperar uma terminar antes de lancar a outra
    for (let i = 1; i <= total; i++) {
      tarefas.push(
        enviarComFallback("POST", "/pedidos", {
          cliente: `Cliente concorrente #${i}`,
          item: `Pedido concorrente #${i}`,
          quantidade: i
        })
      );
    }

    // Aguarda todas as requisicoes simultaneas concluirem
    const resultados = await Promise.all(tarefas);
    console.log(`Concluidas ${resultados.length} requisicoes simultaneas.`);
    // Mostra o resumo de cada resposta obtida (noId/liderId vem do server.js)
    for (const resultado of resultados) {
      console.log(
        `- No ${resultado.dados?.noId ?? "?"} | Porta ${resultado.porta} | Status ${resultado.statusCode} | Pedido ${resultado.dados?.pedido?.id ?? "-"}`
      );
    }
  } else {
    // Exibe a lista de comandos caso nenhum comando valido seja informado
    console.log("Comandos disponiveis:");
    console.log("  node client.js criar <cliente> <item> <quantidade>");
    console.log("  node client.js listar");
    console.log("  node client.js atualizar <id> <status> <quantidade>");
    console.log("  node client.js excluir <id>");
    console.log("  node client.js status");
    console.log("  node client.js concorrente <quantidadeRequisicoes>");
  }
}

// Executa o comando e trata falhas inesperadas no terminal
executarComando().catch((err) => {
  console.error("Erro no cliente:", err.message);
  process.exit(1);
});
