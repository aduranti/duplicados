'use strict';

const $ = (id) => document.getElementById(id);

const estado = {
  pasta: null,
  resultado: null,
  grupoSelecionado: null,
  analisando: false,
  liberado: 0,
  marcados: new Set(), // caminhos marcados para exclusão
};
const cachePrevias = new Map();

// ---------- utilitários ----------

function formatarBytes(b) {
  if (b < 1024) return `${b} B`;
  const unidades = ['KB', 'MB', 'GB', 'TB'];
  let v = b / 1024;
  let i = 0;
  while (v >= 1024 && i < unidades.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toLocaleString('pt-BR', { maximumFractionDigits: v < 10 ? 1 : 0 })} ${unidades[i]}`;
}

function formatarData(ms) {
  return new Date(ms).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

function el(tag, props = {}, ...filhos) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const f of filhos) if (f != null) e.append(f);
  return e;
}

function previa(caminho, tamanho) {
  const chave = `${tamanho}|${caminho}`;
  if (!cachePrevias.has(chave)) cachePrevias.set(chave, api.previa(caminho, tamanho));
  return cachePrevias.get(chave);
}

// Miniaturas da lista só são geradas quando ficam visíveis.
const observador = new IntersectionObserver(
  (entradas) => {
    for (const en of entradas) {
      if (!en.isIntersecting) continue;
      observador.unobserve(en.target);
      carregarMiniatura(en.target);
    }
  },
  { root: $('listaGrupos'), rootMargin: '300px' },
);

async function carregarMiniatura(img) {
  const url = await previa(img.dataset.caminho, 160);
  if (url) img.src = url;
  else img.classList.add('falha');
}

// ---------- barra superior ----------

$('btnPasta').addEventListener('click', async () => {
  const pasta = await api.escolherPasta();
  if (!pasta) return;
  estado.pasta = pasta;
  $('pasta').textContent = pasta;
  $('pasta').title = pasta;
  atualizarBotoes();
});

$('limiar').addEventListener('input', () => {
  $('limiarValor').textContent = $('limiar').value;
});

$('chkSemelhantes').addEventListener('change', () => {
  $('limiar').disabled = !$('chkSemelhantes').checked;
});

$('btnAnalisar').addEventListener('click', iniciarAnalise);
$('btnCancelar').addEventListener('click', () => api.cancelar());

function atualizarBotoes() {
  $('btnAnalisar').disabled = !estado.pasta || estado.analisando;
  $('btnPasta').disabled = estado.analisando;
  $('btnCancelar').hidden = !estado.analisando;
  $('progresso').hidden = !estado.analisando;
}

api.aoProgresso(({ etapa, atual, total }) => {
  const barra = $('barra');
  if (total > 0) {
    barra.classList.remove('indeterminado');
    barra.style.width = `${Math.round((atual / total) * 100)}%`;
    $('progressoTexto').textContent = `${etapa}… ${atual.toLocaleString('pt-BR')} de ${total.toLocaleString('pt-BR')}`;
  } else {
    barra.classList.add('indeterminado');
    barra.style.width = '';
    $('progressoTexto').textContent = `${etapa}… ${atual.toLocaleString('pt-BR')} encontradas`;
  }
});

// ---------- análise ----------

async function iniciarAnalise() {
  estado.analisando = true;
  estado.resultado = null;
  estado.grupoSelecionado = null;
  estado.liberado = 0;
  estado.marcados.clear();
  atualizarBarraSelecao();
  cachePrevias.clear();
  $('listaGrupos').replaceChildren();
  $('resumo').hidden = true;
  mostrarMensagem('Analisando…');
  $('progressoTexto').textContent = 'Iniciando…';
  atualizarBotoes();

  try {
    const r = await api.analisar(estado.pasta, {
      incluirSubpastas: $('chkSub').checked,
      incluirSemelhantes: $('chkSemelhantes').checked,
      limiar: Number($('limiar').value),
    });
    if (r.cancelado) {
      mostrarMensagem('Análise cancelada.');
      return;
    }
    estado.resultado = r;
    renderizarResumo();
    atualizarBarraSelecao();
    renderizarLista();
    if (r.grupos.length) selecionarGrupo(r.grupos[0]);
    else mostrarMensagem('Nenhuma imagem duplicada foi encontrada. 🎉');
  } catch (e) {
    mostrarMensagem(`Erro na análise: ${e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`);
  } finally {
    estado.analisando = false;
    atualizarBotoes();
  }
}

function mostrarMensagem(texto) {
  $('comparacao').replaceChildren(el('div', { class: 'vazio', text: texto }));
}

function plural(n, um, varios) {
  return `${n.toLocaleString('pt-BR')} ${n === 1 ? um : varios}`;
}

function totaisPorTipo(grupos, tipo) {
  const lista = tipo ? grupos.filter((g) => g.tipo === tipo) : grupos;
  return {
    arquivos: lista.reduce((s, g) => s + g.itens.length - 1, 0),
    bytes: lista.reduce((s, g) => s + g.recuperavel, 0),
  };
}

function renderizarResumo() {
  const r = estado.resultado;
  const total = totaisPorTipo(r.grupos);
  const partes = [];

  // Destaque: quanto espaço pode ser recuperado
  if (total.arquivos > 0) {
    partes.push(
      el(
        'div',
        { class: 'destaque-espaco' },
        el('div', { class: 'valor', text: formatarBytes(total.bytes) }),
        el('div', { class: 'texto' }, 'podem ser recuperados excluindo ', el('strong', { text: plural(total.arquivos, 'arquivo duplicado', 'arquivos duplicados') })),
      ),
    );
    const quebra = el('div', { class: 'quebra' });
    for (const [tipo, rotulo] of [['exata', 'Cópias exatas'], ['semelhante', 'Semelhantes']]) {
      const t = totaisPorTipo(r.grupos, tipo);
      if (!t.arquivos) continue;
      quebra.append(el('div', {}, el('span', { class: `tag ${tipo}`, text: rotulo }), ` ${plural(t.arquivos, 'arquivo', 'arquivos')} · ${formatarBytes(t.bytes)}`));
    }
    partes.push(quebra);
  } else {
    partes.push(
      el(
        'div',
        { class: 'destaque-espaco' },
        el('div', { class: 'texto', text: estado.liberado > 0 ? 'Todas as duplicadas foram resolvidas.' : 'Nenhuma imagem duplicada encontrada.' }),
      ),
    );
  }

  if (estado.liberado > 0) {
    partes.push(el('div', { class: 'liberado' }, '✓ ', el('strong', { text: formatarBytes(estado.liberado) }), ' já enviados para a Lixeira'));
  }

  const segundos = (r.duracaoMs / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
  const estatisticas = el(
    'div',
    { class: 'estatisticas' },
    el('span', { text: `${plural(r.totalArquivos, 'imagem analisada', 'imagens analisadas')} em ${segundos} s` }),
    r.grupos.length ? el('span', { text: plural(r.grupos.length, 'grupo de duplicadas', 'grupos de duplicadas') }) : null,
  );
  if (r.erros.length) {
    const lista = el('ul', {}, ...r.erros.map((e) => el('li', {}, el('code', { text: e.caminho }), ` — ${e.erro}`)));
    estatisticas.append(el('details', { class: 'erros' }, el('summary', { text: `${plural(r.erros.length, 'arquivo não pôde ser lido', 'arquivos não puderam ser lidos')}` }), lista));
  }
  partes.push(estatisticas);

  $('resumo').replaceChildren(...partes);
  $('resumo').hidden = false;
}

// ---------- lista de grupos ----------

function marcadosNoGrupo(g) {
  return g.itens.filter((it) => estado.marcados.has(it.caminho)).length;
}

function criarItemGrupo(g) {
  const miniaturas = el('div', { class: 'miniaturas' });
  for (const it of g.itens.slice(0, 3)) {
    const img = el('img', { alt: '', 'data-caminho': it.caminho });
    miniaturas.append(img);
    observador.observe(img);
  }
  const n = marcadosNoGrupo(g);
  return el(
    'button',
    { class: `grupo${g === estado.grupoSelecionado ? ' ativo' : ''}`, onclick: () => selecionarGrupo(g) },
    miniaturas,
    el(
      'div',
      { class: 'grupo-info' },
      el('div', {}, el('strong', { text: `${g.itens.length} imagens` }), ' ', etiquetaTipo(g)),
      el('span', { class: 'detalhe', text: `${formatarBytes(g.recuperavel)} recuperáveis` }),
      el('span', { class: 'detalhe nome', text: g.itens[0].nome, title: g.itens[0].caminho }),
      n ? el('span', { class: 'marcadas', text: `${n} marcada${n > 1 ? 's' : ''} para excluir` }) : null,
    ),
  );
}

function atualizarItemGrupo(g) {
  const novo = criarItemGrupo(g);
  g.elemento.replaceWith(novo);
  g.elemento = novo;
}

function etiquetaTipo(g) {
  return el('span', { class: `tag ${g.tipo}`, text: g.tipo === 'exata' ? 'Cópia exata' : 'Semelhante' });
}

function renderizarLista() {
  const lista = $('listaGrupos');
  lista.replaceChildren();
  for (const g of estado.resultado.grupos) {
    g.elemento = criarItemGrupo(g);
    lista.append(g.elemento);
  }
}

function selecionarGrupo(g) {
  if (estado.grupoSelecionado?.elemento) estado.grupoSelecionado.elemento.classList.remove('ativo');
  estado.grupoSelecionado = g;
  g.elemento.classList.add('ativo');
  g.elemento.scrollIntoView({ block: 'nearest' });
  renderizarComparacao(g);
}

// ---------- comparação ----------

function renderizarComparacao(g) {
  const cabecalho = el(
    'div',
    { class: 'comp-cabecalho' },
    el(
      'div',
      { class: 'comp-titulo' },
      el('h2', {}, `Grupo com ${g.itens.length} imagens `, etiquetaTipo(g)),
      el('div', { class: 'comp-acoes' },
        el('button', { text: 'Marcar todas exceto a sugerida', onclick: () => marcarGrupo(g) }),
        el('button', { class: 'link', text: 'Desmarcar grupo', onclick: () => desmarcarGrupo(g) }),
      ),
    ),
    el('p', {
      text:
        g.tipo === 'exata'
          ? 'Os arquivos têm exatamente o mesmo conteúdo. Mantenha um e exclua os outros.'
          : 'As imagens parecem iguais, mas podem diferir em resolução, qualidade ou formato. Confira antes de excluir.',
    }),
  );
  const grade = el('div', { class: 'grade' });
  for (const it of g.itens) grade.append(criarCartao(g, it));
  $('comparacao').replaceChildren(cabecalho, grade);
  $('comparacao').scrollTop = 0;
}

function linha(rotulo, valor, destaque) {
  return [el('dt', { text: rotulo }), el('dd', { text: valor, title: valor, class: destaque ? 'destaque' : null })];
}

function criarCartao(g, it) {
  const img = el('img', { alt: it.nome, title: 'Clique para ampliar', onclick: () => ampliar(it) });
  const moldura = el('div', { class: 'moldura' }, el('span', { class: 'carregando', text: 'Carregando…' }));
  previa(it.caminho, 1000).then((url) => {
    if (url) {
      img.src = url;
      moldura.replaceChildren(img);
    } else {
      moldura.replaceChildren(el('div', { class: 'sem-previa', text: 'Pré-visualização indisponível para este formato' }));
    }
  });

  const maiorPixels = Math.max(...g.itens.map((o) => (o.largura || 0) * (o.altura || 0)));
  const pixels = (it.largura || 0) * (it.altura || 0);
  const resolucao = it.largura ? `${it.largura} × ${it.altura}` : '—';
  const unicoMaior = pixels === maiorPixels && g.itens.some((o) => (o.largura || 0) * (o.altura || 0) < maiorPixels);

  const info = el(
    'dl',
    { class: 'info' },
    ...linha('Resolução', resolucao, unicoMaior),
    ...linha('Tamanho', formatarBytes(it.tamanho)),
    ...linha('Formato', (it.formato || it.extensao).toUpperCase()),
    ...linha('Modificado', formatarData(it.modificadoEm)),
    ...linha('Pasta', it.pasta),
  );

  const marcado = estado.marcados.has(it.caminho);
  const caixa = el('input', { type: 'checkbox', checked: marcado });
  caixa.addEventListener('change', () => alternarMarcacao(g, it, caixa));
  const seletor = el('label', { class: 'seletor', title: 'Marque para excluir junto com outras imagens' }, caixa, ' Marcar para excluir');

  const outros = g.itens.filter((o) => o !== it);
  const acoes = el(
    'div',
    { class: 'acoes' },
    el('button', { class: 'perigo', text: 'Excluir', onclick: () => excluir([it]) }),
    el('button', {
      text: outros.length === 1 ? 'Manter esta, excluir a outra' : `Manter esta, excluir as outras ${outros.length}`,
      onclick: () => excluir(outros),
    }),
    el('button', { class: 'link', text: 'Abrir pasta', onclick: () => api.mostrarNaPasta(it.caminho) }),
  );

  return el(
    'div',
    { class: `cartao${it.sugerido ? ' sugerido' : ''}${marcado ? ' marcado' : ''}` },
    moldura,
    seletor,
    el('div', { class: 'nome', title: it.caminho, text: it.nome }),
    it.sugerido ? el('span', { class: 'badge', text: '✓ Sugerido manter' }) : null,
    info,
    acoes,
  );
}

async function ampliar(it) {
  $('zoomImg').src = (await previa(it.caminho, 1000)) || '';
  $('zoom').hidden = false;
  const grande = await previa(it.caminho, 3000);
  if (grande && !$('zoom').hidden) $('zoomImg').src = grande;
}

$('zoom').addEventListener('click', () => ($('zoom').hidden = true));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('zoom').hidden = true;
});

// ---------- seleção múltipla ----------

function alternarMarcacao(g, it, caixa) {
  if (caixa.checked) {
    if (marcadosNoGrupo(g) >= g.itens.length - 1) {
      caixa.checked = false;
      avisar('Mantenha pelo menos uma imagem de cada grupo sem marcar.');
      return;
    }
    estado.marcados.add(it.caminho);
  } else {
    estado.marcados.delete(it.caminho);
  }
  caixa.closest('.cartao').classList.toggle('marcado', caixa.checked);
  atualizarItemGrupo(g);
  atualizarBarraSelecao();
}

function marcarGrupo(g) {
  for (const it of g.itens) {
    if (it.sugerido) estado.marcados.delete(it.caminho);
    else estado.marcados.add(it.caminho);
  }
  posAlterarMarcacao(g);
}

function desmarcarGrupo(g) {
  for (const it of g.itens) estado.marcados.delete(it.caminho);
  posAlterarMarcacao(g);
}

function posAlterarMarcacao(g) {
  atualizarItemGrupo(g);
  if (g === estado.grupoSelecionado) {
    const rolagem = $('comparacao').scrollTop;
    renderizarComparacao(g);
    $('comparacao').scrollTop = rolagem;
  }
  atualizarBarraSelecao();
}

function marcarCopiasExatas() {
  const grupos = estado.resultado.grupos.filter((g) => g.tipo === 'exata');
  for (const g of grupos) {
    for (const it of g.itens) {
      if (it.sugerido) estado.marcados.delete(it.caminho);
      else estado.marcados.add(it.caminho);
    }
    atualizarItemGrupo(g);
  }
  if (estado.grupoSelecionado) posAlterarMarcacao(estado.grupoSelecionado);
  else atualizarBarraSelecao();
}

function limparSelecao() {
  const afetados = estado.resultado ? estado.resultado.grupos.filter((g) => marcadosNoGrupo(g)) : [];
  estado.marcados.clear();
  for (const g of afetados) atualizarItemGrupo(g);
  if (estado.grupoSelecionado) posAlterarMarcacao(estado.grupoSelecionado);
  else atualizarBarraSelecao();
}

function itensMarcados() {
  if (!estado.resultado) return [];
  return estado.resultado.grupos.flatMap((g) => g.itens.filter((it) => estado.marcados.has(it.caminho)));
}

function atualizarBarraSelecao() {
  const barra = $('barraSelecao');
  const temExatas = !!estado.resultado?.grupos.some((g) => g.tipo === 'exata');
  barra.hidden = !estado.resultado || !estado.resultado.grupos.length;
  const itens = itensMarcados();
  const bytes = itens.reduce((s, it) => s + it.tamanho, 0);
  $('selecaoTexto').textContent = itens.length
    ? `${itens.length} imagem(ns) marcada(s) · ${formatarBytes(bytes)}`
    : 'Nenhuma imagem marcada';
  $('btnExcluirMarcadas').disabled = !itens.length || estado.excluindo;
  $('btnManterRecomendadas').disabled = estado.excluindo;
  $('btnExcluirMarcadas').textContent = itens.length ? `Excluir ${itens.length} marcada(s)` : 'Excluir marcadas';
  $('btnLimparSelecao').disabled = !itens.length;
  $('btnMarcarExatas').hidden = !temExatas;
}

let temporizadorAviso = null;
function avisar(texto, duracaoMs = 3500) {
  const aviso = $('aviso');
  aviso.textContent = texto;
  aviso.hidden = false;
  clearTimeout(temporizadorAviso);
  temporizadorAviso = setTimeout(() => (aviso.hidden = true), duracaoMs);
}

$('btnExcluirMarcadas').addEventListener('click', () => excluir(itensMarcados()));
$('btnManterRecomendadas').addEventListener('click', manterRecomendadas);

function manterRecomendadas() {
  const grupos = estado.resultado?.grupos || [];
  const itens = grupos.flatMap((g) => g.itens.filter((it) => !it.sugerido));
  if (!itens.length) return;
  const bytes = itens.reduce((s, it) => s + it.tamanho, 0);
  const semelhantes = grupos.filter((g) => g.tipo === 'semelhante').length;

  let detalhe = `${plural(grupos.length, 'grupo', 'grupos')} · ${formatarBytes(bytes)} serão liberados.`;
  if (semelhantes) {
    detalhe +=
      `\n\nAtenção: ${plural(semelhantes, 'grupo tem', 'grupos têm')} imagens apenas semelhantes ` +
      `(não idênticas). Se tiver dúvida, confira ${semelhantes === 1 ? 'esse grupo' : 'esses grupos'} antes.`;
  }
  excluir(itens, {
    titulo: 'Manter as recomendadas',
    mensagem: `Deseja manter somente as imagens recomendadas e excluir ${
      itens.length === 1 ? 'a duplicada' : `as ${itens.length.toLocaleString('pt-BR')} duplicadas`
    }?`,
    detalhe,
  });
}

api.aoExcluir(({ atual, total }) => {
  if (total > 1) avisar(`Movendo para a Lixeira… ${atual.toLocaleString('pt-BR')} de ${total.toLocaleString('pt-BR')}`, 60000);
});
$('btnLimparSelecao').addEventListener('click', limparSelecao);
$('btnMarcarExatas').addEventListener('click', marcarCopiasExatas);

// ---------- exclusão ----------

async function excluir(itens, opcoes) {
  if (!itens.length || estado.excluindo) return;
  estado.excluindo = true;
  atualizarBarraSelecao();
  let r;
  try {
    r = await api.excluir(itens.map((i) => i.caminho), opcoes);
  } finally {
    estado.excluindo = false;
    $('aviso').hidden = true;
    atualizarBarraSelecao();
  }
  if (!r || r.cancelado || !r.excluidos.length) return;

  const removidos = new Set(r.excluidos);
  const grupos = estado.resultado.grupos;
  const atual = estado.grupoSelecionado;
  let posAtual = grupos.indexOf(atual);

  for (const g of [...grupos]) {
    if (!g.itens.some((it) => removidos.has(it.caminho))) continue;
    for (const it of g.itens) {
      if (!removidos.has(it.caminho)) continue;
      estado.liberado += it.tamanho;
      estado.marcados.delete(it.caminho);
    }
    g.itens = g.itens.filter((it) => !removidos.has(it.caminho));
    g.itens.forEach((it, k) => (it.sugerido = k === 0));
    g.recuperavel = g.itens.slice(1).reduce((s, it) => s + it.tamanho, 0);

    if (g.itens.length < 2) {
      // Grupo resolvido: a imagem que sobrou deixa de ser duplicada.
      for (const it of g.itens) estado.marcados.delete(it.caminho);
      const pos = grupos.indexOf(g);
      if (pos < posAtual) posAtual--;
      grupos.splice(pos, 1);
      g.elemento.remove();
    } else {
      atualizarItemGrupo(g);
    }
  }

  if (grupos.includes(atual)) {
    selecionarGrupo(atual);
  } else {
    estado.grupoSelecionado = null;
    const proximo = grupos[posAtual] || grupos[posAtual - 1] || grupos[0];
    if (proximo) selecionarGrupo(proximo);
    else mostrarMensagem('Todos os grupos foram resolvidos. 🎉');
  }
  renderizarResumo();
  atualizarBarraSelecao();
}
