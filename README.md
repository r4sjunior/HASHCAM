# ASCII SPLIT

Câmera, foto ou vídeo viram arte ASCII em tempo real. Cada caractere é escolhido pela **forma**
(cada célula é lida em 3x2 sub-blocos e casada com o glifo mais parecido entre 117.649 formas
possíveis), não só pelo brilho. Em volta da arte, a tela mostra o processo:

- **MOTION // TRACK**: o vídeo com alvos de movimento e o hash sha1 de cada posição de pixel
- **MOSAIC // FX**: o quadro cortado em 12 caixas, cada uma com um efeito (térmico, dither, glitch...), girando a cada 4 s
- **asciiFrame()**: o próprio código que gera cada quadro, com o tempo de cada etapa, e o texto ASCII cru saindo no stdout
- no topo, o hash sha1 do quadro sendo "codificado" caractere por caractere

Ao abrir, tudo passa por um boot: detecção da fonte, BIOS nos painéis e a imagem reconstruída
caractere por caractere. A intensidade começa em 18% e sobe até 100% em 30 s.

O projeto tem duas versões:

| | pasta | roda em |
|---|---|---|
| **Web** (celular e computador) | raiz (`index.html`, `js/`, `css/`) | navegador: câmera frontal/traseira, foto ou vídeo |
| **Python** (computador) | `python/` | janela OpenCV; exporta vídeo 60 fps |

## Versão web (celular)

Abra o endereço publicado no navegador do celular, toque em **CÂMERA FRONTAL**, **CÂMERA TRASEIRA**
ou **IMAGEM OU VÍDEO** e libere a câmera.

- Em pé, a tela é 9:16 (720x1280); deitado, vira 16:9 (1280x720) com os painéis lado a lado.
- **● REC** grava 1 minuto em MP4 (H.264, 30 fps) do jeito que aparece na tela. Por padrão o primeiro
  minuto é gravado sozinho desde o boot (dá para desligar na tela inicial). No fim aparece
  **SALVAR / COMPARTILHAR**, que abre o menu de compartilhar do celular (Instagram, galeria, etc.).
- **FOTO** salva um print da tela em PNG.
- **CAM** troca entre câmera frontal e traseira; **ARQ** abre uma imagem ou vídeo do aparelho.
- **COR** alterna os modos `cor`, `matrix`, `papel` e `ambar`; **A− / A+** mudam o tamanho dos
  caracteres (abrir os dedos sobre a arte também aumenta o detalhe).
- **INV** inverte, **FUNDO** pinta o fundo das células, **BORDA** realça bordas, **GLOW** liga o
  brilho de fósforo, **BOOT** reinicia a abertura, **TELA** entra em tela cheia.
- Pode ser instalado como app: menu do navegador → "Adicionar à tela inicial". Depois da primeira
  visita abre mesmo sem internet.

No computador as teclas da versão Python também funcionam: espaço, `+`/`-`, `c`, `i`, `b`, `e`,
`g`, `r`, `v` (gravar), `s` (print), `f` (tela cheia).

> A câmera só funciona em endereço `https://` (ou `localhost`). Abrir o `index.html` direto do
> arquivo não libera a câmera.

### Publicar no GitHub Pages

1. Crie um repositório no GitHub e envie esta pasta (veja abaixo).
2. No repositório: **Settings → Pages → Build and deployment → Source: Deploy from a branch**,
   branch `main`, pasta `/ (root)` → **Save**.
3. Em um ou dois minutos o app fica em `https://<seu-usuario>.github.io/<nome-do-repo>/`.

Ao mudar arquivos depois, suba a versão em `sw.js` (`ascii-split-v1` → `v2`) para os celulares
que instalaram o app baixarem a atualização.

### Publicar na Vercel

Importe o repositório na Vercel com **Framework Preset: Other** e sem comando de build. O
`vercel.json` e o `.vercelignore` já cuidam disso: a pasta `python/` fica de fora, senão a Vercel
tenta montar um servidor Python e falha com "Nenhum ponto de entrada Python encontrado".

### Testar no computador

```bash
python -m http.server 8000
```

e abra `http://localhost:8000`.

## Versão Python (computador)

```bash
cd python
pip install -r requirements.txt
python ascii_split.py              # escolhe arquivo; cancelar = webcam
python ascii_split.py 0            # webcam
python ascii_split.py foto.jpg
python ascii_split.py video.mp4 --out saida.mp4   # renderiza 1 min sem janela, 60 fps reais
```

Grava automaticamente o primeiro minuto em 9:16 (1080x1920, 60 fps) em `python/gravacoes/`
(precisa do `ffmpeg` no PATH; sem ele salva `.avi`). Use `--nao-gravar` para desligar.
`python ascii_split.py --help` mostra todas as opções.

## Estrutura

```
index.html              app web
css/style.css           layout da tela e dos controles
js/engine.js            motor: glifos, tabela de formas, asciiFrame(), movimento, mosaico
js/app.js               app: câmera/arquivo, layout, boot, painéis, gravação, controles
sw.js                   cache para funcionar offline
manifest.webmanifest    instalação como app
icons/                  ícones do app
vendor/mp4-muxer.min.js gravação MP4 (biblioteca mp4-muxer, licença MIT)
python/                 versão original em Python (OpenCV)
```
