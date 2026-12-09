'use strict';

/**
 * Organiza fotos e vídeos em pastas Destino\AAAA\MM - Mês.
 *
 * planejar(): só lê. Descobre a data de cada arquivo, define o destino, resolve conflitos
 *             e calcula o espaço necessário.
 * executar(): copia ou move conforme o plano e grava um relatório CSV no destino.
 *
 * Data usada, em ordem de preferência:
 *  1. EXIF "data em que a foto foi tirada" (DateTimeOriginal / DateTimeDigitized)
 *  2. Data no nome do arquivo (IMG_20230514_..., IMG-20230514-WA0001, Screenshot_2023-05-14...)
 *  3. EXIF "DateTime" (pode ser a data de edição)
 *  4. Data de modificação do arquivo (opcional)
 *  Sem nenhuma: pasta "Sem data".
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const sharp = require('sharp');
const exifReader = require('exif-reader');
const {
  EXTENSOES_IMAGEM,
  EXTENSOES_VIDEO,
  verificarCancelamento,
  emParalelo,
  chaveCaminho,
  estaDentro,
  listarArquivos,
} = require('./arquivos');
const { hashCompleto } = require('./scanner');

const MESES = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
];
const PASTA_SEM_DATA = 'Sem data';
const ANO_MINIMO = 1990;
const MARGEM_MINIMA = 200 * 1024 * 1024; // folga mínima de espaço: 200 MB
const MARGEM_PERCENTUAL = 0.05;
const LIMITE_LISTAS = 300; // itens de cada lista enviados para a tela
const REGEX_DATA_NOME = /(?<!\d)((?:19|20)\d{2})[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])(?!\d)/;

const FONTES = { exif: 'EXIF da foto', nome: 'Nome do arquivo', modificacao: 'Data de modificação', semData: 'Sem data' };
const MOTIVOS = {
  jaOrganizado: 'Já está na pasta certa',
  jaExisteNoDestino: 'Já existe um arquivo idêntico no destino',
  duplicadoNaOrigem: 'Cópia idêntica de outro arquivo da origem',
};

function nomePastaMes(mes) {
  return `${String(mes).padStart(2, '0')} - ${MESES[mes - 1]}`;
}

function dataValida(ano, mes) {
  return ano >= ANO_MINIMO && ano <= new Date().getFullYear() + 1 && mes >= 1 && mes <= 12;
}

function dataDoNome(nome) {
  const m = REGEX_DATA_NOME.exec(nome);
  if (!m) return null;
  const ano = Number(m[1]);
  const mes = Number(m[2]);
  return dataValida(ano, mes) ? { ano, mes } : null;
}

function dataDeObjeto(d) {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return null;
  // O EXIF não tem fuso: o leitor devolve a hora "da câmera" como UTC.
  const ano = d.getUTCFullYear();
  const mes = d.getUTCMonth() + 1;
  return dataValida(ano, mes) ? { ano, mes } : null;
}

async function datasDoExif(caminho) {
  try {
    const m = await sharp(caminho, { failOn: 'none' }).metadata();
    if (!m.exif) return {};
    const e = exifReader(m.exif);
    return {
      original: dataDeObjeto(e.Photo?.DateTimeOriginal) || dataDeObjeto(e.Photo?.DateTimeDigitized),
      alteracao: dataDeObjeto(e.Image?.DateTime),
    };
  } catch {
    return {};
  }
}

async function descobrirData(caminho, tipo, mtimeMs, usarModificacao) {
  const exif = tipo === 'foto' ? await datasDoExif(caminho) : {};
  if (exif.original) return { ...exif.original, fonte: 'exif' };
  const doNome = dataDoNome(path.basename(caminho));
  if (doNome) return { ...doNome, fonte: 'nome' };
  if (exif.alteracao) return { ...exif.alteracao, fonte: 'exif' };
  if (usarModificacao) {
    const d = new Date(mtimeMs);
    const ano = d.getFullYear();
    const mes = d.getMonth() + 1;
    if (dataValida(ano, mes)) return { ano, mes, fonte: 'modificacao' };
  }
  return { ano: null, mes: null, fonte: 'semData' };
}

async function existe(caminho) {
  try {
    await fsp.access(caminho);
    return true;
  } catch {
    return false;
  }
}

function nomeAlternativo(caminho, n) {
  const { dir, name, ext } = path.parse(caminho);
  return path.join(dir, `${name} (${n})${ext}`);
}

/** Lança erro com mensagem amigável se as pastas não puderem ser usadas. */
async function validarPastas(origem, destino) {
  if (!origem || !destino) throw new Error('Escolha a pasta de origem e a pasta de destino.');
  if (chaveCaminho(origem) === chaveCaminho(destino)) {
    throw new Error('A pasta de destino deve ser diferente da pasta de origem.');
  }
  if (estaDentro(destino, origem)) {
    throw new Error('A pasta de destino não pode ficar dentro da pasta de origem.');
  }
  for (const [rotulo, p] of [['origem', origem], ['destino', destino]]) {
    let st;
    try {
      st = await fsp.stat(p);
    } catch {
      throw new Error(`A pasta de ${rotulo} não foi encontrada: ${p}`);
    }
    if (!st.isDirectory()) throw new Error(`O caminho de ${rotulo} não é uma pasta: ${p}`);
  }
}

function mesmoDisco(a, b) {
  return path.parse(path.resolve(a)).root.toLowerCase() === path.parse(path.resolve(b)).root.toLowerCase();
}

async function espacoDisponivel(pasta) {
  const st = await fsp.statfs(pasta);
  return Number(st.bavail) * Number(st.bsize);
}

/**
 * @param {{modo?: 'copiar'|'mover', incluirSubpastas?: boolean, incluirVideos?: boolean, usarModificacao?: boolean}} opcoes
 * @returns {Promise<{resumo: object, itens: object[], modo: string, origem: string, destino: string, mesmoDisco: boolean}>}
 */
async function planejar(origem, destino, opcoes = {}, aoProgresso = () => {}, sinal = { cancelado: false }) {
  const modo = opcoes.modo === 'mover' ? 'mover' : 'copiar';
  const incluirSubpastas = opcoes.incluirSubpastas !== false;
  const incluirVideos = opcoes.incluirVideos !== false;
  const usarModificacao = opcoes.usarModificacao !== false;
  origem = path.resolve(origem);
  destino = path.resolve(destino);
  await validarPastas(origem, destino);

  const inicio = Date.now();
  const erros = [];
  const progresso = (etapa, atual, total) => aoProgresso({ etapa, atual, total });
  const extensoes = new Set([...EXTENSOES_IMAGEM, ...(incluirVideos ? EXTENSOES_VIDEO : [])]);

  // 1. Arquivos da origem
  const caminhos = await listarArquivos(origem, { extensoes, incluirSubpastas }, sinal, erros, (n) =>
    progresso('Procurando fotos e vídeos', n, 0),
  );

  // 2. Tamanho e data de cada arquivo
  const lidos = new Array(caminhos.length);
  let feitos = 0;
  await emParalelo(caminhos, 8, async (caminho, i) => {
    try {
      const st = await fsp.stat(caminho);
      const tipo = EXTENSOES_VIDEO.has(path.extname(caminho).toLowerCase()) ? 'video' : 'foto';
      const data = await descobrirData(caminho, tipo, st.mtimeMs, usarModificacao);
      lidos[i] = { origem: caminho, nome: path.basename(caminho), tipo, tamanho: st.size, mtimeMs: st.mtimeMs, ...data };
    } catch (e) {
      erros.push({ caminho, erro: e.message });
    }
    progresso('Lendo as datas', ++feitos, caminhos.length);
  }, sinal);
  const itens = lidos.filter(Boolean);

  // 3. Destino de cada arquivo e conflitos de nome
  const hashes = new Map();
  const hashDe = async (c) => {
    if (!hashes.has(c)) hashes.set(c, await hashCompleto(c));
    return hashes.get(c);
  };
  const mesmoConteudo = async (a, tamanhoA, b, tamanhoB) =>
    tamanhoA === tamanhoB && (await hashDe(a)) === (await hashDe(b));

  const reservados = new Map(); // chave do caminho de destino -> item
  feitos = 0;
  for (const it of itens) {
    verificarCancelamento(sinal);
    progresso('Montando o plano', ++feitos, itens.length);
    const pasta = it.ano ? path.join(destino, String(it.ano), nomePastaMes(it.mes)) : path.join(destino, PASTA_SEM_DATA);
    const ideal = path.join(pasta, it.nome);
    it.acao = modo;

    if (chaveCaminho(ideal) === chaveCaminho(it.origem)) {
      it.acao = 'pular';
      it.motivo = 'jaOrganizado';
      it.destino = ideal;
      continue;
    }

    try {
      for (let n = 0; ; n++) {
        const candidato = n === 0 ? ideal : nomeAlternativo(ideal, n);
        const chave = chaveCaminho(candidato);
        const outro = reservados.get(chave);
        if (outro) {
          if (await mesmoConteudo(it.origem, it.tamanho, outro.origem, outro.tamanho)) {
            it.acao = 'pular';
            it.motivo = 'duplicadoNaOrigem';
            it.destino = candidato;
            it.igualA = outro.origem;
            break;
          }
          continue;
        }
        let stDestino = null;
        try {
          stDestino = await fsp.stat(candidato);
        } catch {
          // não existe: livre
        }
        if (stDestino) {
          if (await mesmoConteudo(it.origem, it.tamanho, candidato, stDestino.size)) {
            it.acao = 'pular';
            it.motivo = 'jaExisteNoDestino';
            it.destino = candidato;
            break;
          }
          continue;
        }
        reservados.set(chave, it);
        it.destino = candidato;
        it.renomeado = n > 0;
        break;
      }
    } catch (e) {
      it.acao = 'pular';
      it.motivo = 'erro';
      erros.push({ caminho: it.origem, erro: e.message });
    }
  }

  // 4. Espaço em disco
  const aTransferir = itens.filter((it) => it.acao !== 'pular');
  const bytesTotal = aTransferir.reduce((s, it) => s + it.tamanho, 0);
  const discoUnico = mesmoDisco(origem, destino);
  const necessario = modo === 'mover' && discoUnico ? 0 : bytesTotal;
  const margem = necessario ? Math.max(MARGEM_MINIMA, Math.round(necessario * MARGEM_PERCENTUAL)) : 0;
  let disponivel = null;
  try {
    disponivel = await espacoDisponivel(destino);
  } catch (e) {
    erros.push({ caminho: destino, erro: `Não foi possível verificar o espaço livre: ${e.message}` });
  }

  // 5. Resumo para a tela
  const anos = new Map();
  const semData = { arquivos: 0, bytes: 0 };
  const fontes = { exif: 0, nome: 0, modificacao: 0, semData: 0 };
  for (const it of aTransferir) {
    fontes[it.fonte]++;
    if (!it.ano) {
      semData.arquivos++;
      semData.bytes += it.tamanho;
      continue;
    }
    let a = anos.get(it.ano);
    if (!a) anos.set(it.ano, (a = { ano: it.ano, arquivos: 0, bytes: 0, meses: new Map() }));
    a.arquivos++;
    a.bytes += it.tamanho;
    let m = a.meses.get(it.mes);
    if (!m) a.meses.set(it.mes, (m = { mes: it.mes, rotulo: nomePastaMes(it.mes), arquivos: 0, bytes: 0 }));
    m.arquivos++;
    m.bytes += it.tamanho;
  }
  const arvore = [...anos.values()]
    .sort((x, y) => x.ano - y.ano)
    .map((a) => ({ ...a, meses: [...a.meses.values()].sort((x, y) => x.mes - y.mes) }));

  const lista = (filtro, mapa) => {
    const todos = itens.filter(filtro);
    return { total: todos.length, itens: todos.slice(0, LIMITE_LISTAS).map(mapa) };
  };
  const par = (it) => ({ origem: it.origem, destino: it.destino });

  const resumo = {
    modo,
    origem,
    destino,
    totais: {
      arquivos: aTransferir.length,
      bytes: bytesTotal,
      fotos: aTransferir.filter((it) => it.tipo === 'foto').length,
      videos: aTransferir.filter((it) => it.tipo === 'video').length,
      encontrados: itens.length,
    },
    espaco: {
      mesmoDisco: discoUnico,
      necessario,
      margem,
      disponivel,
      suficiente: disponivel === null ? null : disponivel >= necessario + margem,
    },
    fontes,
    arvore,
    semData,
    renomeados: lista((it) => it.renomeado, par),
    ignorados: Object.fromEntries(
      Object.keys(MOTIVOS).map((motivo) => [motivo, lista((it) => it.motivo === motivo, par)]),
    ),
    erros,
    duracaoMs: Date.now() - inicio,
  };

  return { resumo, itens, modo, origem, destino, mesmoDisco: discoUnico };
}

function campoCsv(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function carimbo(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

async function transferir(it, modo, discoUnico) {
  let alvo = it.destino;
  for (let n = 1; await existe(alvo); n++) alvo = nomeAlternativo(it.destino, n);
  await fsp.mkdir(path.dirname(alvo), { recursive: true });

  if (modo === 'mover' && discoUnico) {
    try {
      await fsp.rename(it.origem, alvo);
      return alvo;
    } catch (e) {
      if (e.code !== 'EXDEV') throw e; // outro volume montado na mesma letra: copia
    }
  }

  for (let n = 1; ; n++) {
    try {
      await fsp.copyFile(it.origem, alvo, fs.constants.COPYFILE_EXCL);
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      alvo = nomeAlternativo(it.destino, n);
    }
  }
  try {
    const st = await fsp.stat(alvo);
    if (st.size !== it.tamanho) throw new Error('Cópia incompleta: tamanho diferente do original');
    await fsp.utimes(alvo, new Date(), new Date(it.mtimeMs)); // mantém a data de modificação original
  } catch (e) {
    await fsp.rm(alvo, { force: true });
    throw e;
  }
  if (modo === 'mover') await fsp.unlink(it.origem);
  return alvo;
}

/**
 * Executa um plano de planejar(). Grava o relatório CSV no destino conforme avança,
 * então um cancelamento deixa registrado tudo o que já foi feito.
 */
async function executar(plano, aoProgresso = () => {}, sinal = { cancelado: false }) {
  const { modo, destino, itens, mesmoDisco: discoUnico } = plano;
  const tarefas = itens.filter((it) => it.acao !== 'pular');
  const bytesTotal = tarefas.reduce((s, it) => s + it.tamanho, 0);
  const relatorio = path.join(destino, `organizacao-${carimbo()}.csv`);

  const log = fs.createWriteStream(relatorio, { flags: 'wx', encoding: 'utf8' });
  const escrever = (...campos) => log.write(`${campos.map(campoCsv).join(';')}\r\n`);
  const dataTexto = (it) => (it.ano ? `${String(it.mes).padStart(2, '0')}/${it.ano}` : '');
  log.write('﻿'); // BOM para o Excel reconhecer os acentos
  escrever('Resultado', 'Origem', 'Destino', 'Mês/Ano', 'Fonte da data', 'Tamanho (bytes)');
  for (const it of itens) {
    if (it.acao === 'pular' && it.motivo !== 'erro') {
      escrever(`Ignorado: ${MOTIVOS[it.motivo]}`, it.origem, it.destino, dataTexto(it), FONTES[it.fonte], it.tamanho);
    }
  }

  const rotuloAcao = modo === 'mover' ? 'Movido' : 'Copiado';
  const falhas = [];
  let concluidos = 0;
  let processados = 0;
  let bytes = 0;
  let cancelado = false;
  try {
    for (const it of tarefas) {
      if (sinal.cancelado) {
        cancelado = true;
        break;
      }
      aoProgresso({ atual: processados + 1, total: tarefas.length, bytes, bytesTotal, nome: it.nome });
      try {
        const final = await transferir(it, modo, discoUnico);
        escrever(final === it.destino ? rotuloAcao : `${rotuloAcao} (renomeado)`, it.origem, final, dataTexto(it), FONTES[it.fonte], it.tamanho);
        concluidos++;
      } catch (e) {
        falhas.push({ caminho: it.origem, erro: e.message });
        escrever(`Falha: ${e.message}`, it.origem, it.destino, dataTexto(it), FONTES[it.fonte], it.tamanho);
      }
      processados++;
      bytes += it.tamanho;
    }
    aoProgresso({ atual: processados, total: tarefas.length, bytes, bytesTotal, nome: '' });
  } finally {
    await new Promise((resolve) => log.end(resolve));
  }

  return {
    modo,
    destino,
    relatorio,
    concluidos,
    falhas,
    ignorados: itens.length - tarefas.length,
    naoProcessados: tarefas.length - processados,
    cancelado,
  };
}

module.exports = { planejar, executar, validarPastas, dataDoNome, nomePastaMes, FONTES, MOTIVOS };
