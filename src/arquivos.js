'use strict';

// Utilitários compartilhados pelas funções do app (Duplicadas e Organizar).

const fsp = require('fs').promises;
const path = require('path');

const EXTENSOES_IMAGEM = new Set([
  '.jpg', '.jpeg', '.jfif', '.png', '.webp', '.gif', '.bmp',
  '.tif', '.tiff', '.heic', '.heif', '.avif',
]);
const EXTENSOES_VIDEO = new Set(['.mp4', '.mov', '.m4v', '.3gp', '.avi', '.mkv', '.wmv', '.mts']);
const PASTAS_IGNORADAS = new Set(['$recycle.bin', 'system volume information', 'node_modules', '.git']);

class Cancelado extends Error {
  constructor() {
    super('Operação cancelada');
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

/** Caminho normalizado para comparação no Windows (sem diferença de maiúsculas, sem barra final). */
function chaveCaminho(p) {
  return path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
}

/** true se `filho` é igual a `pai` ou está dentro dele. */
function estaDentro(filho, pai) {
  const f = chaveCaminho(filho);
  const p = chaveCaminho(pai);
  return f === p || f.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
}

/**
 * Lista arquivos com as extensões pedidas.
 * @param {{extensoes: Set<string>, incluirSubpastas?: boolean, ignorar?: string[]}} opcoes
 */
async function listarArquivos(raiz, opcoes, sinal, erros, aoAvancar = () => {}) {
  const { extensoes, incluirSubpastas = true, ignorar = [] } = opcoes;
  const ignoradas = new Set(ignorar.map(chaveCaminho));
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
        if (!incluirSubpastas || PASTAS_IGNORADAS.has(ent.name.toLowerCase())) continue;
        if (ignoradas.has(chaveCaminho(caminho))) continue;
        pilha.push(caminho);
      } else if (ent.isFile() && extensoes.has(path.extname(ent.name).toLowerCase())) {
        encontrados.push(caminho);
      }
    }
    aoAvancar(encontrados.length);
  }
  return encontrados.sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

module.exports = {
  EXTENSOES_IMAGEM,
  EXTENSOES_VIDEO,
  Cancelado,
  verificarCancelamento,
  emParalelo,
  chaveCaminho,
  estaDentro,
  listarArquivos,
};
