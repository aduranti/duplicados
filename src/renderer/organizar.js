'use strict';

// Aba "Organizar por data". Usa os utilitários de app.js ($, el, formatarBytes, plural, avisar).

// ---------- navegação entre abas ----------

for (const botao of document.querySelectorAll('.aba')) {
  botao.addEventListener('click', () => {
    for (const b of document.querySelectorAll('.aba')) b.classList.toggle('ativa', b === botao);
    for (const t of document.querySelectorAll('.tela')) t.hidden = t.id !== botao.dataset.tela;
  });
}

// ---------- estado e formulário ----------

const orgApi = window.api.organizar;
const org = { origem: null, destino: null, plano: null, ocupado: false };
const NOMES_FONTES = {
  exif: ['EXIF da foto', 'Data gravada pela câmera ou pelo celular: a mais confiável'],
  nome: ['Nome do arquivo', 'Ex.: IMG_20230514_103020.jpg, IMG-20230514-WA0001.jpg'],
  modificacao: ['Data de modificação', 'Usada quando não há outra; pode não ser a data da foto'],
  semData: ['Sem data', 'Vão para a pasta "Sem data"'],
};
const NOMES_IGNORADOS = {
  jaExisteNoDestino: 'Já existem no destino (arquivos idênticos)',
  duplicadoNaOrigem: 'Cópias idênticas de outro arquivo da origem',
  jaOrganizado: 'Já estão na pasta certa',
};

function opcoesOrganizar() {
  return {
    modo: document.querySelector('input[name="orgModo"]:checked').value,
    incluirSubpastas: $('orgSub').checked,
    incluirVideos: $('orgVideos').checked,
    usarModificacao: $('orgModificacao').checked,
  };
}

function normalizarPasta(p) {
  return p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

function problemaNasPastas() {
  if (!org.origem || !org.destino) return null;
  const o = normalizarPasta(org.origem);
  const d = normalizarPasta(org.destino);
  if (o === d) return 'A pasta de destino deve ser diferente da pasta de origem.';
  if (d.startsWith(`${o}\\`)) return 'A pasta de destino não pode ficar dentro da pasta de origem. Escolha outra pasta.';
  return null;
}

function atualizarFormulario() {
  const problema = problemaNasPastas();
  $('orgErroPastas').textContent = problema || '';
  $('orgErroPastas').hidden = !problema;
  $('orgBtnAnalisar').disabled = !org.origem || !org.destino || !!problema || org.ocupado;
  $('orgBtnCancelar').hidden = !org.ocupado;
  for (const id of ['orgBtnOrigem', 'orgBtnDestino', 'orgSub', 'orgVideos', 'orgModificacao']) $(id).disabled = org.ocupado;
  for (const r of document.querySelectorAll('input[name="orgModo"]')) r.disabled = org.ocupado;
  const executar = $('orgBtnExecutar');
  if (executar) executar.disabled = org.ocupado || !podeExecutar(org.plano);
}

function invalidarPlano() {
  org.plano = null;
  $('orgPlano').hidden = true;
  $('orgPlano').replaceChildren();
}

async function escolherPastaOrg(campo, titulo) {
  const pasta = await api.escolherPasta(titulo);
  if (!pasta) return;
  org[campo] = pasta;
  const alvo = campo === 'origem' ? $('orgOrigem') : $('orgDestino');
  alvo.textContent = pasta;
  alvo.title = pasta;
  alvo.classList.add('escolhida');
  invalidarPlano();
  atualizarFormulario();
}

$('orgBtnOrigem').addEventListener('click', () => escolherPastaOrg('origem', 'Escolha a pasta onde estão as fotos'));
$('orgBtnDestino').addEventListener('click', () => escolherPastaOrg('destino', 'Escolha a pasta onde as fotos serão organizadas'));
for (const id of ['orgSub', 'orgVideos', 'orgModificacao']) $(id).addEventListener('change', invalidarPlano);
for (const r of document.querySelectorAll('input[name="orgModo"]')) r.addEventListener('change', invalidarPlano);
$('orgBtnAnalisar').addEventListener('click', analisarOrganizacao);
$('orgBtnCancelar').addEventListener('click', () => orgApi.cancelar());

// ---------- progresso ----------

function mostrarProgressoOrg(texto, fracao) {
  $('orgProgresso').hidden = false;
  const barra = $('orgBarra');
  if (fracao === null) {
    barra.classList.add('indeterminado');
    barra.style.width = '';
  } else {
    barra.classList.remove('indeterminado');
    barra.style.width = `${Math.round(fracao * 100)}%`;
  }
  $('orgProgressoTexto').textContent = texto;
}

orgApi.aoProgresso(({ etapa, atual, total }) => {
  if (total > 0) mostrarProgressoOrg(`${etapa}… ${atual.toLocaleString('pt-BR')} de ${total.toLocaleString('pt-BR')}`, atual / total);
  else mostrarProgressoOrg(`${etapa}… ${atual.toLocaleString('pt-BR')} encontrados`, null);
});

orgApi.aoExecutar(({ atual, total, bytes, bytesTotal, nome }) => {
  const verbo = org.plano?.modo === 'mover' ? 'Movendo' : 'Copiando';
  mostrarProgressoOrg(
    `${verbo} ${atual.toLocaleString('pt-BR')} de ${total.toLocaleString('pt-BR')} · ${formatarBytes(bytes)} de ${formatarBytes(bytesTotal)}${nome ? ` · ${nome}` : ''}`,
    bytesTotal ? bytes / bytesTotal : atual / Math.max(total, 1),
  );
});

// ---------- análise (plano) ----------

async function analisarOrganizacao() {
  invalidarPlano();
  org.ocupado = true;
  atualizarFormulario();
  mostrarProgressoOrg('Iniciando…', null);
  try {
    const r = await orgApi.planejar(org.origem, org.destino, opcoesOrganizar());
    if (r.cancelado) {
      mostrarMensagemOrg('Análise cancelada.');
      return;
    }
    org.plano = r;
    renderizarPlano(r);
  } catch (e) {
    mostrarMensagemOrg(mensagemDeErro(e), true);
  } finally {
    org.ocupado = false;
    $('orgProgresso').hidden = true;
    atualizarFormulario();
  }
}

function mensagemDeErro(e) {
  return e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

function mostrarMensagemOrg(texto, erro = false) {
  $('orgPlano').replaceChildren(el('div', { class: `painel mensagem${erro ? ' erro' : ''}`, text: texto }));
  $('orgPlano').hidden = false;
}

function podeExecutar(r) {
  return !!r && r.totais.arquivos > 0 && r.espaco.suficiente !== false;
}

function cartaoNumero(titulo, valor, detalhe, classe = '') {
  return el('div', { class: `cartao-numero ${classe}` },
    el('span', { class: 'titulo', text: titulo }),
    el('strong', { class: 'valor', text: valor }),
    detalhe ? el('span', { class: 'detalhe', text: detalhe }) : null,
  );
}

function cartaoEspaco(r) {
  const e = r.espaco;
  if (e.necessario === 0) {
    return cartaoNumero('Espaço necessário', 'Nenhum', 'Mover no mesmo disco só muda os arquivos de lugar.', 'ok');
  }
  if (e.disponivel === null) {
    return cartaoNumero('Espaço livre no destino', '—', 'Não foi possível verificar o espaço livre.', 'alerta');
  }
  const exigido = e.necessario + e.margem;
  const detalhe = `Necessário: ${formatarBytes(e.necessario)} + ${formatarBytes(e.margem)} de folga`;
  if (e.suficiente) {
    return cartaoNumero('Espaço livre no destino', formatarBytes(e.disponivel), `✓ Suficiente · ${detalhe}`, 'ok');
  }
  return cartaoNumero('Espaço livre no destino', formatarBytes(e.disponivel), `✗ Faltam ${formatarBytes(exigido - e.disponivel)} · ${detalhe}`, 'erro');
}

function linhaPasta(nome, arquivos, bytes, maximo) {
  const preenchimento = el('span');
  preenchimento.style.width = `${maximo ? Math.max(2, Math.round((bytes / maximo) * 100)) : 0}%`;
  return [
    el('span', { class: 'pasta-nome', text: nome }),
    el('span', { class: 'pasta-qtd', text: plural(arquivos, 'arquivo', 'arquivos') }),
    el('span', { class: 'pasta-bytes', text: formatarBytes(bytes) }),
    el('span', { class: 'pasta-barra' }, preenchimento),
  ];
}

function listaDetalhada(titulo, lista, classe = '') {
  if (!lista.total) return null;
  const linhas = lista.itens.map((i) =>
    el('li', {}, el('span', { class: 'de', text: i.origem }), el('span', { class: 'seta', text: ' → ' }), el('span', { text: i.destino })),
  );
  if (lista.total > lista.itens.length) linhas.push(el('li', { class: 'mais', text: `… e mais ${(lista.total - lista.itens.length).toLocaleString('pt-BR')}` }));
  return el('details', { class: `lista-detalhes ${classe}` },
    el('summary', {}, el('strong', { text: lista.total.toLocaleString('pt-BR') }), ` ${titulo}`),
    el('ul', {}, ...linhas),
  );
}

function renderizarPlano(r) {
  const mover = r.modo === 'mover';
  const partes = [];

  // Números principais
  const t = r.totais;
  partes.push(
    el('div', { class: 'cartoes-numero' },
      cartaoNumero('Arquivos a organizar', t.arquivos.toLocaleString('pt-BR'),
        `${plural(t.fotos, 'foto', 'fotos')} · ${plural(t.videos, 'vídeo', 'vídeos')}`),
      cartaoNumero('Tamanho total', formatarBytes(t.bytes), mover ? 'Serão movidos' : 'Serão copiados'),
      cartaoEspaco(r),
    ),
  );

  if (!t.arquivos) {
    partes.push(el('div', { class: 'painel mensagem', text: t.encontrados ? 'Nada a organizar: todos os arquivos encontrados já estão no destino ou foram ignorados (veja abaixo).' : 'Nenhuma foto ou vídeo encontrado na pasta de origem.' }));
  } else {
    // Origem das datas
    const fontes = el('div', { class: 'fontes' });
    for (const [chave, [rotulo, explicacao]] of Object.entries(NOMES_FONTES)) {
      if (!r.fontes[chave]) continue;
      fontes.append(el('span', { class: `fonte ${chave}`, title: explicacao }, el('strong', { text: r.fontes[chave].toLocaleString('pt-BR') }), ` ${rotulo}`));
    }

    // Estrutura de pastas
    const maxMes = Math.max(...r.arvore.flatMap((a) => a.meses.map((m) => m.bytes)), 1);
    const maxAno = Math.max(...r.arvore.map((a) => a.bytes), r.semData.bytes, 1);
    const arvore = el('div', { class: 'arvore' });
    for (const a of r.arvore) {
      const meses = el('div', { class: 'meses' });
      for (const m of a.meses) meses.append(el('div', { class: 'linha-pasta mes' }, ...linhaPasta(m.rotulo, m.arquivos, m.bytes, maxMes)));
      arvore.append(
        el('details', { class: 'ano', open: r.arvore.length <= 3 },
          el('summary', { class: 'linha-pasta' }, ...linhaPasta(String(a.ano), a.arquivos, a.bytes, maxAno)),
          meses,
        ),
      );
    }
    if (r.semData.arquivos) {
      arvore.append(el('div', { class: 'linha-pasta sem-data' }, ...linhaPasta('Sem data', r.semData.arquivos, r.semData.bytes, maxAno)));
    }

    partes.push(
      el('div', { class: 'painel' },
        el('h3', { text: 'De onde vieram as datas' }),
        fontes,
        el('h3', { text: 'Pastas que serão criadas' }),
        el('p', { class: 'ajuda caminho-destino' }, 'Dentro de ', el('code', { text: r.destino })),
        arvore,
      ),
    );
  }

  // Ignorados, renomeados e erros
  const detalhes = [
    listaDetalhada('arquivo(s) com nome repetido serão renomeados, ex.: foto (1).jpg', r.renomeados),
    ...Object.entries(NOMES_IGNORADOS).map(([chave, titulo]) => listaDetalhada(`${titulo.charAt(0).toLowerCase()}${titulo.slice(1)}: serão ignorados`, r.ignorados[chave])),
  ].filter(Boolean);
  if (r.erros.length) {
    detalhes.push(
      el('details', { class: 'lista-detalhes erro' },
        el('summary', {}, el('strong', { text: r.erros.length.toLocaleString('pt-BR') }), ' arquivo(s) não puderam ser lidos'),
        el('ul', {}, ...r.erros.slice(0, 300).map((e) => el('li', {}, el('span', { class: 'de', text: e.caminho }), ` — ${e.erro}`))),
      ),
    );
  }
  if (detalhes.length) partes.push(el('div', { class: 'painel' }, el('h3', { text: 'Observações' }), ...detalhes));

  // Ação
  if (t.arquivos) {
    const bloqueado = r.espaco.suficiente === false;
    partes.push(
      el('div', { class: 'painel acao-final' },
        el('div', {},
          el('strong', { text: mover ? 'Mover os arquivos' : 'Copiar os arquivos' }),
          el('p', {
            class: 'ajuda',
            text: bloqueado
              ? 'Não há espaço suficiente no disco de destino. Libere espaço ou escolha outro destino e analise de novo.'
              : `${mover ? 'Os arquivos sairão da pasta de origem.' : 'Os originais não serão alterados.'} Um relatório (CSV) será salvo no destino.`,
          }),
        ),
        el('button', {
          id: 'orgBtnExecutar',
          class: 'primario grande',
          text: `${mover ? 'Mover' : 'Copiar'} ${plural(t.arquivos, 'arquivo', 'arquivos')}`,
          disabled: bloqueado,
          onclick: executarOrganizacao,
        }),
      ),
    );
  }

  $('orgPlano').replaceChildren(...partes);
  $('orgPlano').hidden = false;
}

// ---------- execução ----------

async function executarOrganizacao() {
  org.ocupado = true;
  atualizarFormulario();
  try {
    const r = await orgApi.executar();
    if (r.naoIniciado) return;
    org.plano = null;
    renderizarResultado(r);
  } catch (e) {
    mostrarMensagemOrg(mensagemDeErro(e), true);
  } finally {
    org.ocupado = false;
    $('orgProgresso').hidden = true;
    atualizarFormulario();
  }
}

function renderizarResultado(r) {
  const verbo = r.modo === 'mover' ? 'movido' : 'copiado';
  const verbos = r.modo === 'mover' ? 'movidos' : 'copiados';
  const titulo = r.cancelado
    ? 'Organização cancelada'
    : r.falhas.length
      ? 'Organização concluída com falhas'
      : 'Organização concluída';
  const linhas = [
    el('li', {}, el('strong', { text: r.concluidos.toLocaleString('pt-BR') }), ` ${r.concluidos === 1 ? `arquivo ${verbo}` : `arquivos ${verbos}`} para ${r.destino}`),
  ];
  if (r.ignorados) linhas.push(el('li', {}, el('strong', { text: r.ignorados.toLocaleString('pt-BR') }), ' ignorado(s): já existiam no destino ou eram cópias idênticas'));
  if (r.cancelado && r.naoProcessados) linhas.push(el('li', {}, el('strong', { text: r.naoProcessados.toLocaleString('pt-BR') }), ' não processado(s): continuam na origem, sem alteração'));
  if (r.falhas.length) linhas.push(el('li', { class: 'erro' }, el('strong', { text: r.falhas.length.toLocaleString('pt-BR') }), ' falha(s): veja abaixo e no relatório'));

  const falhas = r.falhas.length
    ? el('details', { class: 'lista-detalhes erro', open: true },
        el('summary', { text: 'Arquivos com falha' }),
        el('ul', {}, ...r.falhas.slice(0, 300).map((f) => el('li', {}, el('span', { class: 'de', text: f.caminho }), ` — ${f.erro}`))),
      )
    : null;

  $('orgPlano').replaceChildren(
    el('div', { class: `painel resultado ${r.cancelado || r.falhas.length ? 'alerta' : 'ok'}` },
      el('h2', { text: `${r.cancelado || r.falhas.length ? '⚠' : '✓'} ${titulo}` }),
      el('ul', { class: 'resultado-lista' }, ...linhas),
      falhas,
      el('div', { class: 'acoes' },
        el('button', { class: 'primario', text: 'Abrir pasta de destino', onclick: () => api.abrirCaminho(r.destino) }),
        el('button', { text: 'Abrir relatório (CSV)', onclick: () => api.abrirCaminho(r.relatorio) }),
        el('button', { class: 'link', text: 'Mostrar relatório na pasta', onclick: () => api.mostrarNaPasta(r.relatorio) }),
      ),
    ),
  );
  $('orgPlano').hidden = false;
}

atualizarFormulario();
