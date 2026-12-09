'use strict';

// Gera imagens de teste numa pasta temporária e verifica o resultado da análise.
// Uso: npm run testar

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const assert = require('assert');
const sharp = require('sharp');
const { analisar } = require('../src/scanner');

async function padraoAleatorio(largura, altura) {
  const pequeno = crypto.randomBytes(8 * 6 * 3);
  return sharp(pequeno, { raw: { width: 8, height: 6, channels: 3 } }).resize(largura, altura, { kernel: 'cubic' });
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duplicados-teste-'));
  const sub = path.join(dir, 'sub');
  fs.mkdirSync(sub);
  try {
    await (await padraoAleatorio(800, 600)).png().toFile(path.join(dir, 'a.png'));
    fs.copyFileSync(path.join(dir, 'a.png'), path.join(dir, 'a - Copia.png'));
    fs.copyFileSync(path.join(dir, 'a.png'), path.join(sub, 'a (2).png'));
    await sharp(path.join(dir, 'a.png')).resize(300).jpeg({ quality: 60 }).toFile(path.join(sub, 'a-whatsapp.jpg'));
    await (await padraoAleatorio(800, 600)).png().toFile(path.join(dir, 'b.png'));
    await (await padraoAleatorio(640, 480)).jpeg().toFile(path.join(dir, 'c.jpg'));
    // Mesmo logotipo em preto e em cores: formato idêntico, cores diferentes -> NÃO são duplicatas
    const logo = (cor1, cor2) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="800">
      <rect width="900" height="800" fill="#fff"/>
      <circle cx="350" cy="250" r="150" fill="none" stroke="${cor1}" stroke-width="30"/>
      <circle cx="550" cy="250" r="150" fill="none" stroke="${cor2}" stroke-width="30"/>
      <rect x="120" y="500" width="660" height="70" fill="${cor1}"/>
      <rect x="180" y="620" width="540" height="70" fill="${cor1}"/></svg>`);
    await sharp(logo('#000', '#000')).png().toFile(path.join(dir, 'logo-preto.png'));
    await sharp(logo('#2a9fd6', '#c8a04a')).png().toFile(path.join(sub, 'logo-colorido.png'));
    fs.writeFileSync(path.join(dir, 'corrompido.jpg'), 'isto não é uma imagem');
    fs.writeFileSync(path.join(dir, 'vazio.jpg'), '');
    fs.writeFileSync(path.join(dir, 'leia-me.txt'), 'ignorar');

    // Com semelhantes: um único grupo com as 4 versões de "a"
    const r1 = await analisar(dir, { incluirSemelhantes: true, limiar: 5 });
    assert.strictEqual(r1.totalArquivos, 9, 'deve listar só as imagens não vazias');
    assert.strictEqual(r1.grupos.length, 1, 'deve haver um grupo (logos de cores diferentes não se agrupam)');
    assert.ok(r1.erros.some((e) => e.caminho.endsWith('vazio.jpg') && /vazio/.test(e.erro)), 'avisa arquivo vazio');
    const g = r1.grupos[0];
    assert.strictEqual(g.tipo, 'semelhante');
    assert.deepStrictEqual(g.itens.map((i) => i.nome).sort(), ['a (2).png', 'a - Copia.png', 'a-whatsapp.jpg', 'a.png']);
    assert.ok(g.itens[0].sugerido && g.itens[0].largura === 800, 'sugere manter a de maior resolução');
    assert.strictEqual(g.itens.at(-1).nome, 'a-whatsapp.jpg');
    assert.ok(r1.erros.some((e) => e.caminho.endsWith('corrompido.jpg')), 'registra o arquivo corrompido');

    // Só cópias exatas: grupo com as 3 cópias idênticas
    const r2 = await analisar(dir, { incluirSemelhantes: false });
    assert.strictEqual(r2.grupos.length, 1);
    assert.strictEqual(r2.grupos[0].tipo, 'exata');
    assert.strictEqual(r2.grupos[0].itens.length, 3);
    assert.strictEqual(r2.grupos[0].recuperavel, 2 * fs.statSync(path.join(dir, 'a.png')).size);

    // Sem subpastas
    const r3 = await analisar(dir, { incluirSubpastas: false, incluirSemelhantes: false });
    assert.strictEqual(r3.grupos[0].itens.length, 2);

    // Cancelamento
    const sinal = { cancelado: true };
    await assert.rejects(analisar(dir, {}, () => {}, sinal), { name: 'Cancelado' });

    console.log('OK: todos os testes passaram.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
