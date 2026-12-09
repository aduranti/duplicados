'use strict';

// Testa o planejamento e a execução da organização por ano/mês.
// Uso: npm run testar

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const sharp = require('sharp');
const { planejar, executar, dataDoNome } = require('../src/organizador');

async function fotoComExif(arquivo, dataExif, cor = '#c33') {
  let img = sharp({ create: { width: 60, height: 40, channels: 3, background: cor } }).jpeg();
  if (dataExif) img = img.withExif({ IFD2: { DateTimeOriginal: dataExif } });
  await img.toFile(arquivo);
}

function definirModificacao(arquivo, iso) {
  const d = new Date(iso);
  fs.utimesSync(arquivo, d, d);
}

function listar(dir) {
  const out = [];
  (function ler(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const c = path.join(d, e.name);
      if (e.isDirectory()) ler(c);
      else out.push(path.relative(dir, c));
    }
  })(dir);
  return out.sort();
}

async function montarOrigem(raiz) {
  const sub = path.join(raiz, 'Celular');
  fs.mkdirSync(sub, { recursive: true });
  await fotoComExif(path.join(raiz, 'praia.jpg'), '2019:12:31 23:30:00'); // EXIF -> 2019/12
  await fotoComExif(path.join(sub, 'IMG-20230514-WA0001.jpg'), null, '#3c3'); // nome -> 2023/05
  await fotoComExif(path.join(sub, 'antiga.jpg'), null, '#33c'); // modificação -> 2021/07
  definirModificacao(path.join(sub, 'antiga.jpg'), '2021-07-10T12:00:00');
  fs.writeFileSync(path.join(sub, 'VID_20220203_101010.mp4'), Buffer.alloc(2048, 1)); // vídeo, nome -> 2022/02
  // Mesmo nome e mesma data, conteúdo diferente -> renomeia
  await fotoComExif(path.join(raiz, 'festa.jpg'), '2020:06:01 10:00:00', '#111');
  await fotoComExif(path.join(sub, 'festa.jpg'), '2020:06:01 10:00:00', '#eee');
  // Cópia idêntica dentro da origem -> ignora a segunda
  fs.copyFileSync(path.join(raiz, 'praia.jpg'), path.join(sub, 'praia.jpg'));
  fs.writeFileSync(path.join(raiz, 'notas.txt'), 'não é imagem');
}

async function main() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'organizar-teste-'));
  try {
    // Datas pelo nome
    assert.deepStrictEqual(dataDoNome('IMG_20230514_103020.jpg'), { ano: 2023, mes: 5 });
    assert.deepStrictEqual(dataDoNome('WhatsApp Image 2021-11-02 at 10.30.20.jpeg'), { ano: 2021, mes: 11 });
    assert.deepStrictEqual(dataDoNome('Screenshot_2024-01-09-08-00-00.png'), { ano: 2024, mes: 1 });
    assert.strictEqual(dataDoNome('IMG_1234.jpg'), null);
    assert.strictEqual(dataDoNome('foto_20231399.jpg'), null);

    const origem = path.join(base, 'origem');
    const destino = path.join(base, 'destino');
    fs.mkdirSync(destino, { recursive: true });
    await montarOrigem(origem);

    // Bloqueios de pasta
    await assert.rejects(planejar(origem, origem), /diferente/);
    await assert.rejects(planejar(origem, path.join(origem, 'Celular')), /dentro da pasta de origem/);

    // Já existe arquivo idêntico no destino -> ignora
    fs.mkdirSync(path.join(destino, '2023', '05 - Maio'), { recursive: true });
    fs.copyFileSync(path.join(origem, 'Celular', 'IMG-20230514-WA0001.jpg'), path.join(destino, '2023', '05 - Maio', 'IMG-20230514-WA0001.jpg'));

    // ---------- Plano (copiar) ----------
    const plano = await planejar(origem, destino, { modo: 'copiar' });
    const r = plano.resumo;
    assert.strictEqual(r.totais.encontrados, 7);
    assert.strictEqual(r.totais.arquivos, 5, 'praia, antiga, vídeo e as duas festa (sem as ignoradas)');
    assert.strictEqual(r.totais.videos, 1);
    assert.strictEqual(r.ignorados.jaExisteNoDestino.total, 1);
    assert.strictEqual(r.ignorados.duplicadoNaOrigem.total, 1);
    assert.strictEqual(r.renomeados.total, 1);
    assert.deepStrictEqual(r.fontes, { exif: 3, nome: 1, modificacao: 1, semData: 0 });
    assert.deepStrictEqual(r.arvore.map((a) => [a.ano, a.meses.map((m) => m.rotulo)]), [
      [2019, ['12 - Dezembro']],
      [2020, ['06 - Junho']],
      [2021, ['07 - Julho']],
      [2022, ['02 - Fevereiro']],
    ]);
    assert.ok(r.espaco.necessario === r.totais.bytes && r.espaco.margem > 0);
    assert.strictEqual(typeof r.espaco.suficiente, 'boolean');

    // ---------- Execução (copiar) ----------
    const res = await executar(plano);
    assert.strictEqual(res.concluidos, 5);
    assert.strictEqual(res.falhas.length, 0);
    const arquivos = listar(destino).filter((f) => !f.endsWith('.csv'));
    assert.deepStrictEqual(arquivos, [
      path.join('2019', '12 - Dezembro', 'praia.jpg'),
      path.join('2020', '06 - Junho', 'festa (1).jpg'),
      path.join('2020', '06 - Junho', 'festa.jpg'),
      path.join('2021', '07 - Julho', 'antiga.jpg'),
      path.join('2022', '02 - Fevereiro', 'VID_20220203_101010.mp4'),
      path.join('2023', '05 - Maio', 'IMG-20230514-WA0001.jpg'),
    ]);
    assert.ok(fs.existsSync(path.join(origem, 'praia.jpg')), 'copiar mantém os originais');
    const mtime = fs.statSync(path.join(destino, '2021', '07 - Julho', 'antiga.jpg')).mtime;
    assert.strictEqual(mtime.getFullYear(), 2021, 'cópia mantém a data de modificação');
    const csv = fs.readFileSync(res.relatorio, 'utf8');
    assert.ok(csv.startsWith('﻿Resultado;Origem;Destino'));
    assert.strictEqual(csv.trim().split('\r\n').length, 1 + 7, 'cabeçalho + 7 linhas');

    // Rodar de novo: tudo já existe no destino
    const plano2 = await planejar(origem, destino, { modo: 'copiar' });
    assert.strictEqual(plano2.resumo.totais.arquivos, 0);

    // ---------- Mover (mesmo disco) ----------
    const origem2 = path.join(base, 'origem2');
    const destino2 = path.join(base, 'destino2');
    fs.mkdirSync(destino2);
    await montarOrigem(origem2);
    const plano3 = await planejar(origem2, destino2, { modo: 'mover', usarModificacao: false });
    assert.strictEqual(plano3.resumo.espaco.necessario, 0, 'mover no mesmo disco não precisa de espaço');
    assert.strictEqual(plano3.resumo.semData.arquivos, 1, 'sem usar a modificação, "antiga.jpg" fica sem data');
    const res3 = await executar(plano3);
    assert.strictEqual(res3.falhas.length, 0);
    assert.ok(fs.existsSync(path.join(destino2, 'Sem data', 'antiga.jpg')));
    assert.ok(!fs.existsSync(path.join(origem2, 'festa.jpg')), 'mover retira da origem');
    const praias = [path.join(origem2, 'praia.jpg'), path.join(origem2, 'Celular', 'praia.jpg')].filter((c) => fs.existsSync(c));
    assert.strictEqual(praias.length, 1, 'uma praia.jpg é movida; a cópia idêntica ignorada continua na origem');
    assert.ok(fs.existsSync(path.join(destino2, '2019', '12 - Dezembro', 'praia.jpg')));

    // ---------- Cancelamento ----------
    const origem3 = path.join(base, 'origem3');
    const destino3 = path.join(base, 'destino3');
    fs.mkdirSync(destino3);
    await montarOrigem(origem3);
    const plano4 = await planejar(origem3, destino3);
    const sinal = { cancelado: false };
    const res4 = await executar(plano4, (p) => { if (p.atual === 3) sinal.cancelado = true; }, sinal);
    assert.ok(res4.cancelado && res4.concluidos === 3 && res4.naoProcessados === 3, 'cancela entre arquivos: 3 feitos, 3 restantes');

    console.log('OK: organizador — todos os testes passaram.');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
