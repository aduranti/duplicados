'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const sharp = require('sharp');
const { analisar } = require('./scanner');

let janela = null;
let sinalAtual = null;
// Só arquivos vindos da última análise podem ser exibidos ou excluídos.
const caminhosAnalisados = new Set();

function criarJanela() {
  janela = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 650,
    title: 'Imagens Duplicadas',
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
    janela = null;
  });
}

app.whenReady().then(criarJanela);
app.on('window-all-closed', () => app.quit());

ipcMain.handle('escolher-pasta', async () => {
  const r = await dialog.showOpenDialog(janela, {
    title: 'Escolha a pasta com as fotos',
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
  if (caminhosAnalisados.has(caminho)) shell.showItemInFolder(caminho);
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
