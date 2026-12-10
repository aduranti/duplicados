# Organizador de Fotos

App desktop (Windows) com duas funções:

1. **Duplicadas:** encontra fotos duplicadas numa pasta e deixa escolher quais excluir.
2. **Organizar por data:** copia ou move fotos e vídeos para pastas `Ano\MM - Mês`.

## Duplicadas

- **Cópias exatas:** arquivos byte a byte idênticos (SHA-256, com pré-filtro por tamanho e pelos primeiros 64 KB).
- **Semelhantes:** a mesma imagem redimensionada, recomprimida ou em outro formato (dHash de 64 bits; a "Tolerância" é a distância de Hamming máxima, de 1 a 7).
- **Cores:** a mesma arte em cores diferentes (ex.: logo preto e logo colorido) não é agrupada. Além do dHash, o app compara uma assinatura de cor 8x8 (diferença máxima de 36 por canal).
- Em cada grupo, sugere manter a imagem de maior resolução, depois o maior arquivo e depois o mais antigo.
- Ao terminar a análise, o resumo mostra quantos arquivos duplicados existem e quantos MB podem ser recuperados.
- **Exclusão:**
  - Clique num grupo para ver as imagens lado a lado.
  - Marque várias imagens com a caixa **Marcar para excluir** e use **Excluir marcadas**. O app não deixa marcar todas as imagens de um grupo.
  - **Marcar todas as cópias exatas** marca as cópias, mantendo a sugerida de cada grupo.
  - **Manter as recomendadas** exclui tudo que não é recomendado em todos os grupos, depois de uma confirmação. Ela avisa quando há grupos de semelhantes para conferir.
  - A exclusão sempre move para a **Lixeira do Windows**, com confirmação.
- Arquivos vazios (0 bytes) ou corrompidos aparecem em "não puderam ser lidos".

## Organizar por data

- Destino em pastas `2023\05 - Maio` e `Sem data`.
- **Data usada**, nesta ordem: EXIF da foto (data em que foi tirada) → data no nome do arquivo (`IMG_20230514_…`, `IMG-20230514-WA0001`, `Screenshot_2023-05-14…`) → EXIF de alteração → data de modificação (opcional). A data de criação do Windows não é usada, porque muda a cada cópia.
- **Copiar** (padrão) ou **Mover**. Mover no mesmo disco não precisa de espaço extra; nos outros casos o app compara o tamanho total + folga (5%, mínimo de 200 MB) com o espaço livre do destino e bloqueia se faltar.
- O destino não pode ser a própria origem nem ficar dentro dela.
- Primeiro é feita uma **análise sem alterar nada**: totais, espaço, de onde vieram as datas, árvore de pastas e conflitos.
- Inclui vídeos (`.mp4 .mov .m4v .3gp .avi .mkv .wmv .mts`); a opção pode ser desligada.
- **Conflitos:** arquivo idêntico já presente no destino é ignorado; cópia idêntica dentro da própria origem é ignorada; mesmo nome com conteúdo diferente é renomeado (`foto (1).jpg`).
- As cópias mantêm a data de modificação original. Ao mover para outro disco, o original só é apagado depois que a cópia é conferida.
- Um relatório `organizacao-AAAA-MM-DD_hh-mm-ss.csv` (origem → destino de cada arquivo) é gravado no destino durante a execução. Se a operação for cancelada, o que já foi feito fica registrado.

## Uso

```bash
npm install
npm start        # abre o app
npm run testar   # testa Duplicadas e Organizar com arquivos gerados
npm run dist     # gera o instalador e a versão portátil em dist/
```

## Instalador

`npm run dist` gera em `dist/`:

- `Organizador-de-Fotos-Setup-<versão>.exe`: instalador, com escolha da pasta e atalhos na Área de Trabalho e no Menu Iniciar
- `Organizador-de-Fotos-Portatil-<versão>.exe`: roda sem instalar

Os executáveis não são assinados. Na primeira execução o Windows SmartScreen exibe um aviso; clique em **Mais informações → Executar assim mesmo**. O ícone fica em `build/icon.svg` (fonte) e `build/icon.png`.

## Estrutura

- `src/arquivos.js`: utilitários comuns (listar arquivos, paralelismo, cancelamento)
- `src/scanner.js`: núcleo da análise de duplicadas, sem dependência do Electron
- `src/organizador.js`: plano e execução da organização por data
- `src/main.js`: processo principal (diálogos, prévias com sharp, Lixeira)
- `src/preload.js`: ponte segura entre o processo principal e a tela
- `src/renderer/`: interface em HTML, CSS e JS puros (`app.js` = Duplicadas, `organizar.js` = Organizar)

## Limitações conhecidas

- **HEIC (iPhone):** o sharp padrão não decodifica HEIC. Cópias exatas em HEIC são detectadas, mas não há prévia nem detecção de semelhantes; esses arquivos aparecem em "não puderam ser lidos".
- Pastas do OneDrive com "arquivos sob demanda" são baixadas ao serem lidas.
- Imagens recortadas ou editadas (filtros) geralmente não são consideradas semelhantes.
- **Vídeos no Organizar:** a data vem do nome do arquivo ou da data de modificação. A data gravada dentro do vídeo não é lida.
- **Mover:** as pastas que ficam vazias na origem não são apagadas.

## Versões

- **0.2.0** (2026-12-09)
  - Nova aba **Organizar por data**.
  - App renomeado de "Imagens Duplicadas" para **Organizador de Fotos**. O `appId` foi mantido, então o novo instalador deve atualizar a versão antiga.
  - Botão **Manter as recomendadas**.
  - Resumo do espaço recuperável.
- **0.1.0**
  - Análise de duplicadas exatas e semelhantes.
  - Checagem de cor.
  - Seleção múltipla.
  - Exclusão para a Lixeira.
  - Instalador e versão portátil.
