'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  escolherPasta: (titulo) => ipcRenderer.invoke('escolher-pasta', titulo),
  analisar: (pasta, opcoes) => ipcRenderer.invoke('analisar', pasta, opcoes),
  cancelar: () => ipcRenderer.invoke('cancelar'),
  previa: (caminho, tamanho) => ipcRenderer.invoke('previa', caminho, tamanho),
  excluir: (caminhos, opcoes) => ipcRenderer.invoke('excluir', caminhos, opcoes),
  mostrarNaPasta: (caminho) => ipcRenderer.invoke('mostrar-na-pasta', caminho),
  aoExcluir: (cb) => {
    const ouvinte = (_e, dados) => cb(dados);
    ipcRenderer.on('exclusao', ouvinte);
    return () => ipcRenderer.removeListener('exclusao', ouvinte);
  },
  abrirCaminho: (caminho) => ipcRenderer.invoke('abrir-caminho', caminho),
  organizar: {
    planejar: (origem, destino, opcoes) => ipcRenderer.invoke('org-planejar', origem, destino, opcoes),
    executar: () => ipcRenderer.invoke('org-executar'),
    cancelar: () => ipcRenderer.invoke('org-cancelar'),
    aoProgresso: (cb) => {
      const ouvinte = (_e, dados) => cb(dados);
      ipcRenderer.on('org-progresso', ouvinte);
      return () => ipcRenderer.removeListener('org-progresso', ouvinte);
    },
    aoExecutar: (cb) => {
      const ouvinte = (_e, dados) => cb(dados);
      ipcRenderer.on('org-execucao', ouvinte);
      return () => ipcRenderer.removeListener('org-execucao', ouvinte);
    },
  },
  aoProgresso: (cb) => {
    const ouvinte = (_e, dados) => cb(dados);
    ipcRenderer.on('progresso', ouvinte);
    return () => ipcRenderer.removeListener('progresso', ouvinte);
  },
});
