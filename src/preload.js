'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  escolherPasta: () => ipcRenderer.invoke('escolher-pasta'),
  analisar: (pasta, opcoes) => ipcRenderer.invoke('analisar', pasta, opcoes),
  cancelar: () => ipcRenderer.invoke('cancelar'),
  previa: (caminho, tamanho) => ipcRenderer.invoke('previa', caminho, tamanho),
  excluir: (caminhos) => ipcRenderer.invoke('excluir', caminhos),
  mostrarNaPasta: (caminho) => ipcRenderer.invoke('mostrar-na-pasta', caminho),
  aoProgresso: (cb) => {
    const ouvinte = (_e, dados) => cb(dados);
    ipcRenderer.on('progresso', ouvinte);
    return () => ipcRenderer.removeListener('progresso', ouvinte);
  },
});
