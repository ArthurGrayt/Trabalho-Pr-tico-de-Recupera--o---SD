const http = require("http");

const portasServidores = [3001, 3002, 3003];

function requisicaoHttp(porta, metodo, caminho, corpo) {
  return new Promise((resolve, reject) => {
    const corpoJson = corpo ? JSON.stringify(corpo) : null;
    const headers = {};

    if (corpoJson) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = Buffer.byteLength(corpoJson);
    }

    const opcoes = {
      hostname: "localhost",
      port: porta,
      path: caminho,
      method: metodo,
      headers
    };

    const req = http.request(opcoes, (res) => {
      let texto = "";
      res.on("data", (chunk) => {
        texto += chunk.toString("utf8");
      });
      res.on("end", () => {
        let dados = texto;
        try {
          dados = JSON.parse(texto);
        } catch (_) {}
        resolve({ statusCode: res.statusCode, dados, porta });
      });
    });

    req.on("error", reject);

    if (corpoJson) {
      req.write(corpoJson);
    }
    req.end();
  });
}

async function enviarComFallback(metodo, caminho, corpo) {
  let ultimoErro = null;

  for (const porta of portasServidores) {
    try {
      const resposta = await requisicaoHttp(porta, metodo, caminho, corpo);
      if (resposta.statusCode !== 409) {
        return resposta;
      }
    } catch (err) {
      ultimoErro = err;
    }
  }

  throw ultimoErro || new Error("Nenhum servidor disponivel no momento.");
}

async function simularClienteIndependente(nomeCliente, item, quantidade, novoStatus) {
  console.log(`[${nomeCliente}] Iniciando operacoes...`);

  const criacao = await enviarComFallback("POST", "/pedidos", {
    cliente: nomeCliente,
    item,
    quantidade
  });

  const pedidoCriado = criacao.dados && criacao.dados.pedido;
  if (!pedidoCriado) {
    console.log(`[${nomeCliente}] Falha ao criar pedido (HTTP ${criacao.statusCode}).`);
    return;
  }

  console.log(
    `[${nomeCliente}] Pedido #${pedidoCriado.id} criado no lider (porta ${criacao.porta}, HTTP ${criacao.statusCode}).`
  );

  if (novoStatus) {
    const atualizacao = await enviarComFallback("PUT", `/pedidos/${pedidoCriado.id}`, {
      status: novoStatus,
      quantidade: quantidade + 1
    });
    console.log(
      `[${nomeCliente}] Pedido #${pedidoCriado.id} atualizado para ${novoStatus} (HTTP ${atualizacao.statusCode}).`
    );
  }

  const consulta = await enviarComFallback("GET", "/pedidos");
  const total = Array.isArray(consulta.dados.pedidos) ? consulta.dados.pedidos.length : 0;
  console.log(
    `[${nomeCliente}] Consulta concluida na porta ${consulta.porta} (${total} pedido(s) no cluster).`
  );
}

async function executarComando() {
  const [, , comando, arg1, arg2, arg3] = process.argv;

  if (comando === "status") {
    const resp = await enviarComFallback("GET", "/status");
    console.log("Status:", resp.statusCode, resp.dados);
    return;
  }

  if (comando === "listar") {
    const resp = await enviarComFallback("GET", "/pedidos");
    console.log("Pedidos:", resp.statusCode, JSON.stringify(resp.dados, null, 2));
    return;
  }

  if (comando === "criar") {
    const cliente = arg1 || "Cliente Padrao";
    const item = arg2 || "Produto";
    const quantidade = Number(arg3 || 1);
    const resp = await enviarComFallback("POST", "/pedidos", {
      cliente,
      item,
      quantidade
    });
    console.log("Criacao:", resp.statusCode, resp.dados);
    return;
  }

  if (comando === "atualizar") {
    const id = arg1;
    const corpo = {};
    if (arg2) corpo.status = arg2;
    if (arg3 !== undefined) corpo.quantidade = Number(arg3);
    const resp = await enviarComFallback("PUT", `/pedidos/${id}`, corpo);
    console.log("Atualizacao:", resp.statusCode, resp.dados);
    return;
  }

  if (comando === "excluir") {
    const id = arg1;
    const resp = await enviarComFallback("DELETE", `/pedidos/${id}`);
    console.log("Exclusao:", resp.statusCode, resp.dados);
    return;
  }

  if (comando === "concorrente") {
    const total = Number(arg1 || 5);
    const tarefas = [];
    for (let i = 1; i <= total; i++) {
      tarefas.push(
        enviarComFallback("POST", "/pedidos", {
          cliente: `Cliente-Concorrente-${i}`,
          item: `Item-${i}`,
          quantidade: i
        })
      );
    }
    const resultados = await Promise.all(tarefas);
    resultados.forEach((r, idx) => {
      const id = r.dados && r.dados.pedido ? r.dados.pedido.id : null;
      console.log(`Requisicao ${idx + 1}: HTTP ${r.statusCode} | Pedido ID=${id}`);
    });
    return;
  }

  if (comando === "multiplos") {
    console.log("=== Simulando 3 clientes independentes em paralelo ===");
    await Promise.all([
      simularClienteIndependente("Cliente-1", "Teclado Mecanico", 1, "CONFIRMADO"),
      simularClienteIndependente("Cliente-2", "Mouse Gamer", 2, null),
      simularClienteIndependente("Cliente-3", "Monitor 24pol", 1, "EM_SEPARACAO")
    ]);
    console.log("=== Operacoes dos 3 clientes finalizadas ===");
    return;
  }

  console.log("Uso:");
  console.log("  node client.js status");
  console.log("  node client.js listar");
  console.log('  node client.js criar "Lucas" "SSD NVMe" 2');
  console.log("  node client.js atualizar 1 CONFIRMADO 3");
  console.log("  node client.js excluir 1");
  console.log("  node client.js concorrente 5");
  console.log("  node client.js multiplos");
}

executarComando().catch((err) => {
  console.error("Erro no cliente:", err.message);
  process.exit(1);
});