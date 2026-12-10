'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const sharp = require('sharp');
const { analisar } = require('./scanner');
const { planejar, executar } = require('./organizador');

let janela = null;
let sinalAtual = null;
// Organizar: o plano fica só aqui; a tela recebe o resumo e pede para executar o plano atual.
let planoAtual = null;
let sinalOrganizar = null;
const caminhosOrganizar = new Set(); // pasta de destino e relatórios que a tela pode abrir
// Só arquivos vindos da última análise podem ser exibidos ou excluídos.
const caminhosAnalisados = new Set();

function criarJanela() {
  janela = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 650,
    title: 'Organizador de Fotos',
    backgroundColor: '#f4f5f7',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  janela.removeMenu();
  janela.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  janela.on('closed', () => {
    if (sinalAtual) sinalAtual.cancelado = true;
    if (sinalOrganizar) sinalOrganizar.cancelado = true;
    janela = null;
  });
}

app.whenReady().then(criarJanela);
app.on('window-all-closed', () => app.quit());

function formatarBytes(b) {
  const unidades = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = b;
  let i = 0;
  while (v >= 1024 && i < unidades.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toLocaleString('pt-BR', { maximumFractionDigits: i && v < 10 ? 1 : 0 })} ${unidades[i]}`;
}

function enviadorDeProgresso(canal) {
  let ultimaEtapa = null;
  let ultimoEnvio = 0;
  return (p) => {
    const agora = Date.now();
    if (p.etapa === ultimaEtapa && agora - ultimoEnvio < 80 && p.atual !== p.total) return;
    ultimaEtapa = p.etapa;
    ultimoEnvio = agora;
    if (janela) janela.webContents.send(canal, p);
  };
}

ipcMain.handle('escolher-pasta', async (_e, titulo) => {
  const r = await dialog.showOpenDialog(janela, {
    title: typeof titulo === 'string' ? titulo.slice(0, 120) : 'Escolha a pasta com as fotos',
    properties: ['openDirectory'],
  });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('analisar', async (_e, pasta, opcoes) => {
  if (sinalAtual) throw new Error('Já existe uma análise em andamento.');
  sinalAtual = { cancelado: false };
  let ultimaEtapa = null;
  let ultimoEnvio = 0;
  const aoProgresso = (p) => {
    const agora = Date.now();
    if (p.etapa === ultimaEtapa && agora - ultimoEnvio < 80 && p.atual !== p.total) return;
    ultimaEtapa = p.etapa;
    ultimoEnvio = agora;
    if (janela) janela.webContents.send('progresso', p);
  };
  try {
    const resultado = await analisar(pasta, opcoes, aoProgresso, sinalAtual);
    caminhosAnalisados.clear();
    for (const g of resultado.grupos) for (const it of g.itens) caminhosAnalisados.add(it.caminho);
    return resultado;
  } catch (e) {
    if (e.name === 'Cancelado') return { cancelado: true };
    throw e;
  } finally {
    sinalAtual = null;
  }
});

ipcMain.handle('cancelar', () => {
  if (sinalAtual) sinalAtual.cancelado = true;
});

ipcMain.handle('previa', async (_e, caminho, tamanho) => {
  if (!caminhosAnalisados.has(caminho)) return null;
  const lado = Math.max(64, Math.min(4096, Number(tamanho) || 400));
  try {
    const buf = await sharp(caminho, { failOn: 'none' })
      .rotate()
      .resize(lado, lado, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 85 })
      .toBuffer();
    return `data:image/jpeg;base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
});

ipcMain.handle('mostrar-na-pasta', (_e, caminho) => {
  if (caminhosAnalisados.has(caminho) || caminhosOrganizar.has(caminho)) shell.showItemInFolder(caminho);
});

ipcMain.handle('abrir-caminho', (_e, caminho) => {
  if (caminhosOrganizar.has(caminho)) return shell.openPath(caminho);
});

// ---------- Organizar ----------

ipcMain.handle('org-planejar', async (_e, origem, destino, opcoes) => {
  if (sinalOrganizar) throw new Error('Já existe uma organização em andamento.');
  sinalOrganizar = { cancelado: false };
  planoAtual = null;
  try {
    planoAtual = await planejar(origem, destino, opcoes, enviadorDeProgresso('org-progresso'), sinalOrganizar);
    return planoAtual.resumo;
  } catch (e) {
    if (e.name === 'Cancelado') return { cancelado: true };
    throw e;
  } finally {
    sinalOrganizar = null;
  }
});

ipcMain.handle('org-executar', async () => {
  if (sinalOrganizar) throw new Error('Já existe uma organização em andamento.');
  if (!planoAtual) throw new Error('Analise as pastas antes de organizar.');
  const { resumo } = planoAtual;
  const mover = resumo.modo === 'mover';
  const qtd = resumo.totais.arquivos.toLocaleString('pt-BR');
  const { response } = await dialog.showMessageBox(janela, {
    type: mover ? 'warning' : 'question',
    title: 'Organizar fotos',
    message: `${mover ? 'Mover' : 'Copiar'} ${qtd} arquivo(s) (${formatarBytes(resumo.totais.bytes)}) para a pasta de destino, organizados por ano e mês?`,
    detail:
      `Destino: ${resumo.destino}\n\n` +
      (mover
        ? 'Os arquivos sairão da pasta de origem.'
        : 'Os arquivos originais não serão alterados.') +
      '\nUm relatório (CSV) com a origem e o destino de cada arquivo será salvo na pasta de destino.',
    buttons: [mover ? 'Mover' : 'Copiar', 'Cancelar'],
    defaultId: mover ? 1 : 0,
    cancelId: 1,
    noLink: true,
  });
  if (response !== 0) return { cancelado: true, naoIniciado: true };

  sinalOrganizar = { cancelado: false };
  let ultimoEnvio = 0;
  const aoProgresso = (p) => {
    const agora = Date.now();
    if (agora - ultimoEnvio < 80 && p.atual !== p.total) return;
    ultimoEnvio = agora;
    if (janela) janela.webContents.send('org-execucao', p);
  };
  try {
    const resultado = await executar(planoAtual, aoProgresso, sinalOrganizar);
    caminhosOrganizar.add(resultado.destino);
    caminhosOrganizar.add(resultado.relatorio);
    return resultado;
  } finally {
    planoAtual = null; // o disco mudou: um novo plano é obrigatório
    sinalOrganizar = null;
  }
});

ipcMain.handle('org-cancelar', () => {
  if (sinalOrganizar) sinalOrganizar.cancelado = true;
});

ipcMain.handle('excluir', async (_e, caminhos, opcoes = {}) => {
  const validos = (Array.isArray(caminhos) ? caminhos : []).filter((c) => caminhosAnalisados.has(c));
  if (!validos.length) return { cancelado: true };

  const nomes = validos.map((c) => path.basename(c));
  let lista = '';
  if (typeof opcoes.detalhe === 'string') {
    lista = `${opcoes.detalhe.slice(0, 2000)}\n\n`;
  } else if (validos.length > 1) {
    lista = nomes.slice(0, 10).join('\n');
    if (validos.length > 10) lista += `\n… e mais ${validos.length - 10}`;
    lista += '\n\n';
  }
  const { response } = await dialog.showMessageBox(janela, {
    type: 'warning',
    title: typeof opcoes.titulo === 'string' ? opcoes.titulo.slice(0, 100) : 'Excluir imagens',
    message:
      typeof opcoes.mensagem === 'string'
        ? opcoes.mensagem.slice(0, 300)
        : validos.length === 1
          ? `Excluir "${nomes[0]}"?`
          : `Excluir ${validos.length} imagens?`,
    detail: `${lista}Os arquivos serão movidos para a Lixeira do Windows e poderão ser restaurados.`,
    buttons: ['Mover para a Lixeira', 'Cancelar'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (response !== 0) return { cancelado: true };

  const excluidos = [];
  const falhas = [];
  let ultimoEnvio = 0;
  for (const [k, c] of validos.entries()) {
    const agora = Date.now();
    if (janela && (k === 0 || agora - ultimoEnvio > 100)) {
      ultimoEnvio = agora;
      janela.webContents.send('exclusao', { atual: k + 1, total: validos.length });
    }
    try {
      await shell.trashItem(c);
      excluidos.push(c);
      caminhosAnalisados.delete(c);
    } catch (e) {
      falhas.push({ caminho: c, erro: e.message });
    }
  }
  if (falhas.length) {
    dialog.showMessageBox(janela, {
      type: 'error',
      title: 'Erro ao excluir',
      message: `Não foi possível excluir ${falhas.length} arquivo(s).`,
      detail: falhas.map((f) => `${f.caminho}\n  ${f.erro}`).join('\n'),
    });
  }
  return { excluidos, falhas };
});
