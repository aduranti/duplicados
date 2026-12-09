'use strict';

/**
 * Núcleo da análise de duplicatas. Não depende do Electron (pode ser testado com Node puro).
 *
 * Etapas:
 *  1. Lista as imagens da pasta (e subpastas).
 *  2. Lê tamanho/data de cada arquivo e ignora hardlinks repetidos.
 *  3. Cópias exatas: agrupa por tamanho -> hash dos primeiros 64 KB -> hash completo (SHA-256).
 *  4. Semelhantes: dHash de 64 bits (imagem reduzida a 9x8 em cinza) e distância de Hamming.
 *  5. Lê resolução das imagens agrupadas e sugere qual manter em cada grupo.
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const sharp = require('sharp');

sharp.cache(false);

const EXTENSOES = new Set([
  '.jpg', '.jpeg', '.jfif', '.png', '.webp', '.gif', '.bmp',
  '.tif', '.tiff', '.heic', '.heif', '.avif',
]);
const PASTAS_IGNORADAS = new Set(['$recycle.bin', 'system volume information', 'node_modules', '.git']);
const BYTES_HASH_PARCIAL = 64 * 1024;
const CONCORRENCIA = Math.max(2, Math.min(8, os.cpus().length));
// Com 8 faixas de 8 bits, duas hashes a distância <= 7 compartilham ao menos uma faixa inteira.
const LIMIAR_MAXIMO = 7;
// dHash ignora cor (logo preto x colorido dá o mesmo hash). Por isso também se compara uma
// miniatura colorida 8x8: a maior diferença de canal entre regiões. Mesma imagem
// redimensionada/recomprimida fica até ~25; mesma arte em outras cores passa de 50.
const LIMITE_DIFERENCA_COR = 36;

class Cancelado extends Error {
  constructor() {
    super('Análise cancelada');
    this.name = 'Cancelado';
  }
}

function verificarCancelamento(sinal) {
  if (sinal && sinal.cancelado) throw new Cancelado();
}

async function emParalelo(itens, limite, fn, sinal) {
  let proximo = 0;
  const trabalhadores = Array.from({ length: Math.min(limite, itens.length) }, async () => {
    while (proximo < itens.length) {
      verificarCancelamento(sinal);
      const i = proximo++;
      await fn(itens[i], i);
    }
  });
  await Promise.all(trabalhadores);
}

class UniaoBusca {
  constructor(n) {
    this.pai = Int32Array.from({ length: n }, (_, i) => i);
  }
  raiz(i) {
    while (this.pai[i] !== i) {
      this.pai[i] = this.pai[this.pai[i]];
      i = this.pai[i];
    }
    return i;
  }
  unir(a, b) {
    const ra = this.raiz(a);
    const rb = this.raiz(b);
    if (ra !== rb) this.pai[rb] = ra;
  }
}

function agrupar(indices, chave) {
  const mapa = new Map();
  for (const i of indices) {
    const k = chave(i);
    if (k === undefined) continue;
    let lista = mapa.get(k);
    if (!lista) mapa.set(k, (lista = []));
    lista.push(i);
  }
  return [...mapa.values()].filter((l) => l.length > 1);
}

async function listarImagens(raiz, incluirSubpastas, sinal, erros, aoAvancar) {
  const encontrados = [];
  const pilha = [raiz];
  while (pilha.length) {
    verificarCancelamento(sinal);
    const pasta = pilha.pop();
    let entradas;
    try {
      entradas = await fsp.readdir(pasta, { withFileTypes: true });
    } catch (e) {
      erros.push({ caminho: pasta, erro: e.message });
      continue;
    }
    for (const ent of entradas) {
      const caminho = path.join(pasta, ent.name);
      if (ent.isDirectory()) {
        if (incluirSubpastas && !PASTAS_IGNORADAS.has(ent.name.toLowerCase())) pilha.push(caminho);
      } else if (ent.isFile() && EXTENSOES.has(path.extname(ent.name).toLowerCase())) {
        encontrados.push(caminho);
      }
    }
    aoAvancar(encontrados.length);
  }
  return encontrados.sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

async function hashParcial(caminho) {
  const arq = await fsp.open(caminho, 'r');
  try {
    const buf = Buffer.alloc(BYTES_HASH_PARCIAL);
    const { bytesRead } = await arq.read(buf, 0, BYTES_HASH_PARCIAL, 0);
    return crypto.createHash('sha256').update(buf.subarray(0, bytesRead)).digest('hex');
  } finally {
    await arq.close();
  }
}

function hashCompleto(caminho) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(caminho)
      .on('error', reject)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('hex')));
  });
}

async function lerMetadados(caminho) {
  const m = await sharp(caminho, { failOn: 'none' }).metadata();
  const girada = m.orientation >= 5; // orientações 5–8 trocam largura e altura
  return {
    largura: girada ? m.height : m.width,
    altura: girada ? m.width : m.height,
    formato: m.format,
  };
}

/**
 * Assinatura visual: dHash de 64 bits ([alto, baixo] em inteiros de 32 bits) e
 * miniatura RGB 8x8 (192 bytes) para conferir a cor.
 */
async function calcularAssinatura(caminho) {
  const base = await sharp(caminho, { failOn: 'none' })
    .rotate() // aplica a orientação EXIF
    .flatten({ background: '#ffffff' })
    .removeAlpha()
    .resize(32, 32, { fit: 'fill' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const bruto = { raw: { width: 32, height: 32, channels: base.info.channels } };

  const cinza = await sharp(base.data, bruto).greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  const c = cinza.info.channels;
  let alto = 0;
  let baixo = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const bit = cinza.data[(y * 9 + x) * c] < cinza.data[(y * 9 + x + 1) * c] ? 1 : 0;
      if (y < 4) alto = ((alto << 1) | bit) >>> 0;
      else baixo = ((baixo << 1) | bit) >>> 0;
    }
  }

  const cor = await sharp(base.data, bruto).resize(8, 8, { fit: 'fill' }).raw().toBuffer();
  return { dhash: [alto, baixo], cor };
}

/** Maior diferença (0–255) entre as regiões correspondentes das miniaturas coloridas. */
function diferencaCor(a, b) {
  let max = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > max) max = d;
  }
  return max;
}

function contarBits(n) {
  n -= (n >>> 1) & 0x55555555;
  n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
  return Math.imul((n + (n >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

function distancia(a, b) {
  return contarBits((a[0] ^ b[0]) >>> 0) + contarBits((a[1] ^ b[1]) >>> 0);
}

/** Ordem de preferência para manter: maior resolução, maior arquivo, mais antigo, caminho mais curto. */
function compararPreferencia(a, b) {
  const pa = (a.largura || 0) * (a.altura || 0);
  const pb = (b.largura || 0) * (b.altura || 0);
  return (
    pb - pa ||
    b.tamanho - a.tamanho ||
    a.modificadoEm - b.modificadoEm ||
    a.caminho.length - b.caminho.length ||
    a.caminho.localeCompare(b.caminho, 'pt-BR')
  );
}

/**
 * @param {string} raiz pasta a analisar
 * @param {{incluirSubpastas?: boolean, incluirSemelhantes?: boolean, limiar?: number}} opcoes
 * @param {(p: {etapa: string, atual: number, total: number}) => void} aoProgresso
 * @param {{cancelado: boolean}} sinal mude `cancelado` para true para interromper
 */
async function analisar(raiz, opcoes = {}, aoProgresso = () => {}, sinal = { cancelado: false }) {
  const incluirSubpastas = opcoes.incluirSubpastas !== false;
  const incluirSemelhantes = opcoes.incluirSemelhantes !== false;
  const limiar = Math.max(0, Math.min(LIMIAR_MAXIMO, Number(opcoes.limiar ?? 5)));
  const inicio = Date.now();
  const erros = [];
  const progresso = (etapa, atual, total) => aoProgresso({ etapa, atual, total });

  // 1. Listagem
  const caminhos = await listarImagens(raiz, incluirSubpastas, sinal, erros, (n) =>
    progresso('Procurando imagens', n, 0),
  );

  // 2. Informações dos arquivos
  const stats = new Array(caminhos.length);
  let feitos = 0;
  await emParalelo(caminhos, 32, async (c, i) => {
    try {
      stats[i] = await fsp.stat(c, { bigint: true });
    } catch (e) {
      erros.push({ caminho: c, erro: e.message });
    }
    progresso('Lendo informações dos arquivos', ++feitos, caminhos.length);
  }, sinal);

  const arquivos = [];
  const vistos = new Set();
  caminhos.forEach((caminho, i) => {
    const s = stats[i];
    if (!s) return;
    const chave = `${s.dev}:${s.ino}`;
    if (s.ino !== 0n && vistos.has(chave)) return; // hardlink para o mesmo arquivo
    vistos.add(chave);
    if (s.size === 0n) {
      erros.push({ caminho, erro: 'Arquivo vazio (0 bytes)' });
      return;
    }
    arquivos.push({ caminho, tamanho: Number(s.size), modificadoEm: Number(s.mtimeMs) });
  });

  const uf = new UniaoBusca(arquivos.length);
  const todos = arquivos.map((_, i) => i);

  // 3. Cópias exatas
  const mesmoTamanho = agrupar(todos, (i) => (arquivos[i].tamanho > 0 ? arquivos[i].tamanho : undefined)).flat();
  const parciais = new Map();
  feitos = 0;
  await emParalelo(mesmoTamanho, CONCORRENCIA, async (i) => {
    try {
      parciais.set(i, await hashParcial(arquivos[i].caminho));
    } catch (e) {
      erros.push({ caminho: arquivos[i].caminho, erro: e.message });
    }
    progresso('Comparando conteúdo dos arquivos', ++feitos, mesmoTamanho.length);
  }, sinal);

  const candidatos = agrupar(mesmoTamanho, (i) =>
    parciais.has(i) ? `${arquivos[i].tamanho}|${parciais.get(i)}` : undefined,
  ).flat();
  feitos = 0;
  await emParalelo(candidatos, CONCORRENCIA, async (i) => {
    const a = arquivos[i];
    try {
      a.hash = a.tamanho <= BYTES_HASH_PARCIAL ? parciais.get(i) : await hashCompleto(a.caminho);
    } catch (e) {
      erros.push({ caminho: a.caminho, erro: e.message });
    }
    progresso('Confirmando cópias exatas', ++feitos, candidatos.length);
  }, sinal);

  for (const grupo of agrupar(candidatos, (i) => arquivos[i].hash)) {
    for (const i of grupo) uf.unir(grupo[0], i);
    for (const i of grupo) arquivos[i].copiaExata = true;
  }

  // 4. Semelhantes (um representante por conjunto de cópias exatas)
  if (incluirSemelhantes) {
    const representantes = [];
    const hashesVistas = new Set();
    for (const i of todos) {
      const h = arquivos[i].hash;
      if (h && arquivos[i].copiaExata) {
        if (hashesVistas.has(h)) continue;
        hashesVistas.add(h);
      }
      representantes.push(i);
    }

    const assinaturas = new Map();
    feitos = 0;
    await emParalelo(representantes, CONCORRENCIA, async (i) => {
      try {
        assinaturas.set(i, await calcularAssinatura(arquivos[i].caminho));
      } catch (e) {
        erros.push({ caminho: arquivos[i].caminho, erro: `Não foi possível ler a imagem: ${e.message}` });
      }
      progresso('Analisando o conteúdo visual', ++feitos, representantes.length);
    }, sinal);

    // Baldes por faixa de 8 bits: só compara imagens que coincidem em alguma faixa.
    const baldes = new Map();
    for (const [i, { dhash: [alto, baixo] }] of assinaturas) {
      for (let f = 0; f < 8; f++) {
        const palavra = f < 4 ? alto : baixo;
        const byte = (palavra >>> (24 - 8 * (f % 4))) & 0xff;
        const chave = f * 256 + byte;
        let lista = baldes.get(chave);
        if (!lista) baldes.set(chave, (lista = []));
        lista.push(i);
      }
    }
    let baldeAtual = 0;
    for (const lista of baldes.values()) {
      verificarCancelamento(sinal);
      progresso('Agrupando imagens semelhantes', ++baldeAtual, baldes.size);
      for (let a = 0; a < lista.length; a++) {
        const sa = assinaturas.get(lista[a]);
        for (let b = a + 1; b < lista.length; b++) {
          if (uf.raiz(lista[a]) === uf.raiz(lista[b])) continue;
          const sb = assinaturas.get(lista[b]);
          if (distancia(sa.dhash, sb.dhash) <= limiar && diferencaCor(sa.cor, sb.cor) <= LIMITE_DIFERENCA_COR) {
            uf.unir(lista[a], lista[b]);
          }
        }
      }
    }
  }

  // 5. Montagem dos grupos
  const porRaiz = new Map();
  for (const i of todos) {
    const r = uf.raiz(i);
    let lista = porRaiz.get(r);
    if (!lista) porRaiz.set(r, (lista = []));
    lista.push(i);
  }
  const indicesGrupos = [...porRaiz.values()].filter((l) => l.length > 1);
  const emGrupos = indicesGrupos.flat();

  feitos = 0;
  await emParalelo(emGrupos, CONCORRENCIA, async (i) => {
    const a = arquivos[i];
    try {
      Object.assign(a, await lerMetadados(a.caminho));
    } catch {
      a.largura = a.altura = null;
    }
    progresso('Preparando resultado', ++feitos, emGrupos.length);
  }, sinal);

  const grupos = indicesGrupos.map((indices, n) => {
    const itens = indices
      .map((i) => {
        const a = arquivos[i];
        return {
          caminho: a.caminho,
          nome: path.basename(a.caminho),
          pasta: path.dirname(a.caminho),
          extensao: path.extname(a.caminho).slice(1).toLowerCase(),
          tamanho: a.tamanho,
          modificadoEm: a.modificadoEm,
          largura: a.largura ?? null,
          altura: a.altura ?? null,
          formato: a.formato ?? null,
          hash: a.hash ?? null,
        };
      })
      .sort(compararPreferencia);
    itens.forEach((it, k) => (it.sugerido = k === 0));
    const tipo = itens.every((it) => it.hash && it.hash === itens[0].hash) ? 'exata' : 'semelhante';
    const recuperavel = itens.slice(1).reduce((s, it) => s + it.tamanho, 0);
    return { id: n + 1, tipo, itens, recuperavel };
  });
  grupos.sort((a, b) => b.recuperavel - a.recuperavel);

  return {
    raiz,
    grupos,
    erros,
    totalArquivos: arquivos.length,
    duracaoMs: Date.now() - inicio,
  };
}

module.exports = { analisar, compararPreferencia, Cancelado, EXTENSOES, LIMIAR_MAXIMO };
