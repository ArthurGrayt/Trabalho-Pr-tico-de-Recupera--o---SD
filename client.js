const http = require("http"); // modulo nativo do node pra fazer requisicoes HTTP REST pros servidores
const readline = require("readline/promises"); // modulo nativo pra ler o que eu digitar no terminal usando await
const { stdin: input, stdout: output } = require("process"); // pega a entrada (teclado) e saida (tela) do terminal

const portasServidores = [3001, 3002, 3003]; // lista das portas HTTP dos 3 servidores do cluster

// funcao pra mandar uma requisicao HTTP pra uma porta especifica
function requisicaoHttp(porta, metodo, caminho, corpo) {
  return new Promise((resolve, reject) => { // retorna promessa pra poder usar await la na frente
    const corpoJson = corpo ? JSON.stringify(corpo) : null; // se tiver corpo (POST/PUT), transforma o obj js em texto json
    const headers = {}; // obj vazio pra guardar os cabecalhos da requisicao

    if (corpoJson) { // so coloca cabecalho de json se realmente tiver corpo pra enviar
      headers["Content-Type"] = "application/json"; // avisa pro servidor que ta indo um json
      headers["Content-Length"] = Buffer.byteLength(corpoJson); // calcula o tamanho exato em bytes do json
    }

    // monta as configuracoes da requisicao HTTP
    const opcoes = {
      hostname: "127.0.0.1", // usa IPv4 explicito para falar direto com o server.js e evitar conflito com servicos IPv6 em localhost
      port: porta, // porta do no alvo (3001, 3002 ou 3003)
      path: caminho, // rota da API (ex: /pedidos, /status)
      method: metodo, // verbo HTTP (GET, POST, PUT, DELETE)
      headers // cabecalhos montados acima
    };

    // cria a requisicao e fica escutando a resposta do servidor
    const req = http.request(opcoes, (res) => {
      let texto = ""; // vai juntar os pedacos da resposta que chegarem
      res.on("data", (chunk) => { // roda toda vez que chega um pedaco de dados
        texto += chunk.toString("utf8"); // converte o pedaco pra texto e concatena
      });
      res.on("end", () => { // roda quando o servidor termina de mandar a resposta inteira
        let dados = texto; // por padrao guarda como texto puro
        try {
          dados = JSON.parse(texto); // tenta transformar o texto json de volta em obj js
        } catch (_) {} // se nao for json valido, ignora o erro e mantem o texto mesmo
        resolve({ statusCode: res.statusCode, dados, porta }); // entrega codigo HTTP, dados e qual porta respondeu
      });
    });

    req.on("error", reject); // se o servidor estiver desligado ou der erro de rede, rejeita a promessa

    if (corpoJson) { // se tiver corpo json pra mandar
      req.write(corpoJson); // escreve o json na requisicao
    }
    req.end(); // finaliza e dispara a requisicao de fato
  });
}

// tenta enviar a requisicao percorrendo os servidores; pula seguidores (409) e nos caidos
async function enviarComFallback(metodo, caminho, corpo) {
  let ultimoErro = null; // guarda o ultimo erro caso nenhum servidor responda

  for (const porta of portasServidores) { // testa uma porta por vez (3001 -> 3002 -> 3003)
    try {
      const resposta = await requisicaoHttp(porta, metodo, caminho, corpo); // tenta falar com o servidor dessa porta
      if (resposta.statusCode !== 409) { // se nao devolveu 409 (ou seja, aceitou a req ou e o lider)
        return resposta; // ja retorna a resposta e para o loop
      }
    } catch (err) { // se deu erro de conexao (servidor desligado), guarda o erro e tenta a proxima porta
      ultimoErro = err;
    }
  }

  // se passou por todas as portas e nenhuma funcionou, estoura o erro
  throw ultimoErro || new Error("Nenhum servidor disponivel no momento.");
}

// funcao que simula um cliente fazendo varias operacoes em sequencia (criar -> atualizar -> listar)
async function simularClienteIndependente(nomeCliente, item, quantidade, novoStatus) {
  console.log(`[${nomeCliente}] Iniciando operacoes...`); // avisa no log qual cliente comecou

  // manda criar um pedido usando o fallback pra achar o lider automaticamente
  const criacao = await enviarComFallback("POST", "/pedidos", {
    cliente: nomeCliente,
    item,
    quantidade
  });

  const pedidoCriado = criacao.dados && criacao.dados.pedido; // pega o objeto do pedido que voltou na resposta
  if (!pedidoCriado) { // se por algum motivo nao veio o pedido criado
    console.log(`[${nomeCliente}] Falha ao criar pedido (HTTP ${criacao.statusCode}).`);
    return; // para a simulacao desse cliente aqui
  }

  // mostra no terminal o ID gerado, qual porta do lider atendeu e o status HTTP
  console.log(
    `[${nomeCliente}] Pedido #${pedidoCriado.id} criado no lider (porta ${criacao.porta}, HTTP ${criacao.statusCode}).`
  );

  if (novoStatus) { // se foi passado um novo status pra esse cliente testar atualizacao
    const atualizacao = await enviarComFallback("PUT", `/pedidos/${pedidoCriado.id}`, {
      status: novoStatus, // envia o novo status
      quantidade: quantidade + 1 // soma 1 na quantidade pra mostrar alteracao real
    });
    console.log(
      `[${nomeCliente}] Pedido #${pedidoCriado.id} atualizado para ${novoStatus} (HTTP ${atualizacao.statusCode}).`
    );
  }

  const consulta = await enviarComFallback("GET", "/pedidos"); // faz um GET pra listar os pedidos do cluster
  const total = Array.isArray(consulta.dados.pedidos) ? consulta.dados.pedidos.length : 0; // conta quantos pedidos voltaram
  console.log(
    `[${nomeCliente}] Consulta concluida na porta ${consulta.porta} (${total} pedido(s) no cluster).`
  );
}

// funcao principal que abre o menu interativo no terminal
async function iniciarMenu() {
  const rl = readline.createInterface({ input, output }); // cria a interface pra fazer perguntas e ler respostas no terminal

  try {
    while (true) { // loop infinito pra manter o menu aberto ate o usuario escolher 0
      console.log("\n=== LOJA DISTRIBUIDA ===");
      console.log("1 - Ver status do cluster");
      console.log("2 - Listar pedidos");
      console.log("3 - Criar pedido");
      console.log("4 - Atualizar pedido");
      console.log("5 - Excluir pedido");
      console.log("6 - Simular 3 clientes simultaneos");
      console.log("0 - Sair");

      const opcao = (await rl.question("\nEscolha uma opcao: ")).trim(); // espera o usuario digitar e tira espacos extras

      if (opcao === "0") { // se digitou 0, sai do loop e encerra o programa
        console.log("Encerrando cliente...");
        break;
      }

      try { // try interno pra nao derrubar o menu se der algum erro de rede ou troca de lider
        if (opcao === "1") { // opcao 1 -> consulta o /status de um servidor ativo
          const resp = await enviarComFallback("GET", "/status");
          console.log(`\n[Porta ${resp.porta} | HTTP ${resp.statusCode}]`, resp.dados);

        } else if (opcao === "2") { // opcao 2 -> lista todos os pedidos salvos
          const resp = await enviarComFallback("GET", "/pedidos");
          console.log(
            `\n[Porta ${resp.porta} | HTTP ${resp.statusCode}]\n`,
            JSON.stringify(resp.dados, null, 2) // formata o json com 2 espacos de recuo pra ficar legivel
          );

        } else if (opcao === "3") { // opcao 3 -> pergunta os dados e cria um pedido no lider
          const cliente = (await rl.question("Nome do cliente: ")).trim(); // le o nome do cliente
          const item = (await rl.question("Item: ")).trim(); // le o nome do produto
          const quantidade = Number((await rl.question("Quantidade: ")).trim()); // le a quantidade e converte pra numero

          const resp = await enviarComFallback("POST", "/pedidos", { // envia o POST pro lider
            cliente,
            item,
            quantidade
          });
          console.log(`\n[Porta ${resp.porta} | HTTP ${resp.statusCode}]`, resp.dados);

        } else if (opcao === "4") { // opcao 4 -> atualiza status e/ou quantidade de um pedido pelo ID
          const id = (await rl.question("ID do pedido: ")).trim(); // pergunta qual pedido vai alterar
          const status = (await rl.question("Novo status (Enter para manter): ")).trim(); // le status (opcional)
          const qtdTexto = (await rl.question("Nova quantidade (Enter para manter): ")).trim(); // le quantidade (opcional)

          const corpo = {}; // monta o body so com os campos que o usuario preencheu
          if (status) corpo.status = status; // so manda status se nao deixou vazio
          if (qtdTexto) corpo.quantidade = Number(qtdTexto); // so manda quantidade se digitou algo

          const resp = await enviarComFallback("PUT", `/pedidos/${id}`, corpo); // manda o PUT pro lider
          console.log(`\n[Porta ${resp.porta} | HTTP ${resp.statusCode}]`, resp.dados);

        } else if (opcao === "5") { // opcao 5 -> exclui um pedido pelo ID
          const id = (await rl.question("ID do pedido para excluir: ")).trim(); // pega o ID alvo
          const resp = await enviarComFallback("DELETE", `/pedidos/${id}`); // manda o DELETE pro lider
          console.log(`\n[Porta ${resp.porta} | HTTP ${resp.statusCode}]`, resp.dados);

        } else if (opcao === "6") { // opcao 6 -> dispara 3 clientes ao mesmo tempo pra testar concorrencia
          console.log("\n=== Simulando 3 clientes independentes em paralelo ===");
          await Promise.all([ // roda as 3 funcoes simultaneamente e espera todas terminarem
            simularClienteIndependente("Cliente-1", "Teclado Mecanico", 1, "CONFIRMADO"),
            simularClienteIndependente("Cliente-2", "Mouse Gamer", 2, null),
            simularClienteIndependente("Cliente-3", "Monitor 24pol", 1, "EM_SEPARACAO")
          ]);
          console.log("=== Operacoes dos 3 clientes finalizadas ===");

        } else { // se o usuario digitou qualquer coisa fora de 0 a 6
          console.log("Opcao invalida. Digite um numero de 0 a 6.");
        }
      } catch (err) { // captura erros da operacao (ex: cluster fora do ar) sem fechar o menu
        console.error("\nErro na operacao:", err.message);
      }
    }
  } finally { // garante que a interface do terminal seja fechada mesmo se der erro ou sair
    rl.close();
  }
}

iniciarMenu(); // inicia o menu assim que roda "node client.js"