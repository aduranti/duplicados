# Imagens Duplicadas

App desktop (Windows) para encontrar fotos duplicadas numa pasta e escolher quais excluir.

- **Cópias exatas:** arquivos byte a byte idênticos (SHA-256, com pré-filtro por tamanho e pelos primeiros 64 KB).
- **Semelhantes:** a mesma imagem redimensionada, recomprimida ou em outro formato (dHash de 64 bits; a "Tolerância" é a distância de Hamming máxima, de 1 a 7).
- A exclusão sempre move para a **Lixeira do Windows**, com confirmação.
- Em cada grupo, sugere manter a imagem de maior resolução, depois o maior arquivo e depois o mais antigo.

## Uso

```bash
npm install
npm start        # abre o app
npm run testar   # testa o núcleo da análise com imagens geradas
npm run dist     # gera o instalador e a versão portátil em dist/
```

## Instalador

`npm run dist` gera em `dist/`:

- `Imagens-Duplicadas-Setup-<versão>.exe`: instalador, com escolha da pasta e atalhos na Área de Trabalho e no Menu Iniciar
- `Imagens-Duplicadas-Portatil-<versão>.exe`: roda sem instalar

Os executáveis não são assinados. Na primeira execução o Windows SmartScreen exibe um aviso; clique em **Mais informações → Executar assim mesmo**. O ícone fica em `build/icon.svg` (fonte) e `build/icon.png`.

## Estrutura

- `src/scanner.js`: núcleo da análise, sem dependência do Electron
- `src/main.js`: processo principal (diálogos, prévias com sharp, Lixeira)
- `src/preload.js`: ponte segura entre o processo principal e a tela
- `src/renderer/`: interface (HTML, CSS e JS puros)

## Limitações conhecidas

- **HEIC (iPhone):** o sharp padrão não decodifica HEIC. Cópias exatas em HEIC são detectadas, mas não há prévia nem detecção de semelhantes; esses arquivos aparecem em "não puderam ser lidos".
- Pastas do OneDrive com "arquivos sob demanda" são baixadas ao serem lidas.
- Imagens recortadas ou editadas (filtros) geralmente não são consideradas semelhantes.
