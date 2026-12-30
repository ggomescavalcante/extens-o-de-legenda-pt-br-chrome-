# Legenda PT-BR — Extensão Chrome (Manifest V3)

Extensão do Google Chrome para **legendar vídeos fora do YouTube — mesmo vídeos sem legendas no site** — capturando diretamente o áudio da aba e traduzindo **sempre para Português Brasileiro (`pt-BR`)** em tempo real.

Ideal para assistir a cursos, palestras, Vimeo, plataformas de streaming e players HTML5 em geral, além de ajudar no aprendizado de idiomas com o **Modo Bilíngue** (frase original + tradução em PT-BR).

---

## 6 Idiomas Reconhecidos (com Inglês EUA por padrão)

| Idioma | Código | Badge | Padrão |
| --- | --- | --- | --- |
| 🇺🇸 **Inglês (EUA)** | `en-US` | `EN-US` | **Sim** |
| 🇪🇸 **Espanhol** | `es` | `ES` | — |
| 🇨🇳 **Chinês (Mandarim)** | `zh` | `ZH` | — |
| 🇮🇹 **Italiano** | `it` | `IT` | — |
| 🇩🇪 **Alemão** | `de` | `DE` | — |
| 🇯🇵 **Japonês** | `ja` | `JA` | — |

**Idioma de destino:** sempre **Português Brasileiro (`pt-BR`)**.

---

## Recursos Principais

- **Funciona sem legendas do site:** captura o áudio diretamente via `chrome.tabCapture` + Offscreen Document + `AudioWorklet` (downsampling contínuo para 16 kHz mono sem silenciar o áudio do vídeo para você).
- **Modo Tempo Real v1.2.0 (sem frases cortadas e sem repetições):**
  - **Legendas rolantes de 2 linhas:** a frase anterior permanece visível acima (mais suave) enquanto a nova frase é traduzida abaixo.
  - **Smart Dip Splitting & Deduplicação:** blocos de até **3,0s** com pausa de **320ms** que preferem cortar em quedas naturais de energia entre palavras (a partir de 78% do bloco), além de filtro automático contra palavras repetidas na emenda e controle de taxa HTTP 429 (cooldown de 2,5s e até **2 chamadas simultâneas**).
  - **Deepgram Nova-3 WebSocket (~300ms):** streaming contínuo de áudio em tempo real nos 6 idiomas sem cortar frases (créditos grátis em `console.deepgram.com`).
  - **Streaming SSE no Gemini** (`thinkingLevel: MINIMAL`) exibindo a tradução em PT-BR progressivamente antes do fim da frase.
  - **AudioWorklet de 50ms** com **piso de ruído adaptativo** (melhor em vídeos com música de fundo) e **Whisper local com greedy decoding** (`num_beams: 1`, `max_new_tokens: 64`).
- **Arquitetura Híbrida de IA:**
  - **Modo Local Gratuito (padrão, sem API key):** Whisper multilíngue ONNX (`onnx-community/whisper-base` ou `whisper-tiny`) rodando em Web Worker via `@huggingface/transformers` (WebGPU com fallback automático para WASM local empacotado em `dist/ort/`).
  - **Tradução em 3 níveis:** Chrome Built-in `Translator` API (on-device quando já baixada) → fallback Google Translate HTTPS → fallback MyMemory, com cache LRU.
  - **Modo Nuvem Opcional (suas chaves salvas só em `chrome.storage.local`):**
    - **Deepgram Nova-3** (WebSocket contínuo `wss://api.deepgram.com/v1/listen` + tradução PT-BR com throttle adaptativo)
    - **Groq** (`whisper-large-v3-turbo` + `llama-3.1-8b-instant`)
    - **Google Gemini** (`gemini-3.5-flash-lite` multimodal via streaming SSE em 1 chamada, com fallback automático para `gemini-helium` / `gemini-3.8-flash`)
    - **OpenAI** (`whisper-1` + `gpt-4o-mini`)
- **Overlay moderno com Shadow DOM:**
  - Funciona em páginas normais, players HTML5 e **tela cheia (inclusive iframes)**.
  - Controles no hover: alternar **Bilíngue / Só PT-BR**, **A- / A+**, arrastar verticalmente e parar.
- **Exportação para estudo:** visualize a transcrição recente no popup e baixe em **`.SRT`** ou **`.TXT`**.
- **Atalho rápido:** `Alt+L` ativa ou pausa as legendas na aba atual.
- **Legendas nativas opcionais (`<track>`):** pode ser habilitado nas Configurações para traduzir legendas HTML5 já existentes no player.

---

## Comparação dos Motores

| Motor | Custo / Chave | Privacidade | Velocidade |
| --- | --- | --- | --- |
| **Deepgram Nova-3** | Sua chave Deepgram (créditos grátis) | Enviado via WebSocket à Deepgram | **~300ms (Tempo Real contínuo)** |
| **Local (Whisper ONNX)** | Grátis, sem chave | Áudio nunca sai do navegador | Boa (muito rápida com WebGPU) |
| **Groq Cloud** | Sua chave Groq | Enviado à API Groq | Ultrarrápida |
| **Google Gemini Flash** | Sua chave Gemini | Enviado à API Google | Rápida (1 chamada STT + PT-BR) |
| **OpenAI** | Sua chave OpenAI | Enviado à API OpenAI | Rápida e muito precisa |

---

## Como Compilar e Instalar no Chrome

### 1. Instalar dependências e gerar o build

```bash
npm install
npm run check
```

O comando `npm run check` executa:
1. Verificação de tipos (`tsc --noEmit`)
2. Testes unitários (`vitest run`)
3. Geração dos ícones PNG e build Vite (`dist/`)
4. Auditoria da pasta `dist/` (`scripts/verify-dist.mjs`)

### 2. Carregar a extensão no Google Chrome

1. Abra `chrome://extensions` no Chrome.
2. Ative **Modo do desenvolvedor** (canto superior direito).
3. Clique em **Carregar sem compactação**.
4. Selecione a pasta **`dist/`** dentro deste repositório.
5. Fixe o ícone **Legenda PT-BR** na barra de ferramentas.

### 3. Como usar

1. Abra qualquer site com vídeo (ou o arquivo [`demo/test-player.html`](demo/test-player.html)).
2. Clique no ícone **Legenda PT-BR** (ou pressione `Alt+L`).
3. Escolha o idioma do vídeo (já vem em **🇺🇸 Inglês (EUA)** por padrão).
4. Clique em **Iniciar Legendas PT-BR**.
   - Na primeira vez usando o **Modo Local**, o modelo Whisper multilíngue será baixado e salvo em cache no navegador (~77 MB em WASM ou ~206 MB em WebGPU para o `whisper-base`; ~40 MB para o `whisper-tiny`).
   - Você pode pré-baixar o modelo local e os pacotes de tradução nativos do Chrome na página de **Configurações**.

---

## Arquitetura do Projeto

```text
├── public/manifest.json              # Manifest V3 + CSP 'wasm-unsafe-eval'
├── scripts/
│   ├── generate-icons.mjs            # Gera ícones PNG 16/32/48/128 (zero deps)
│   ├── build.mjs                     # Build Vite (ES modules + IIFE content/worklet + ORT WASM)
│   └── verify-dist.mjs               # Valida manifest, ícones, scripts clássicos e WASM
├── src/
│   ├── shared/                       # Idiomas, storage, WAV, VAD chunker, filtro, tradutor, cloud, SRT
│   ├── background/index.ts           # Service worker MV3 (tabCapture, offscreen, badge, atalho)
│   ├── offscreen/
│   │   ├── audio-processor.ts        # AudioWorklet downsampling 48kHz/44.1kHz → 16kHz mono
│   │   ├── whisper-worker.ts         # Web Worker @huggingface/transformers (WebGPU/WASM local)
│   │   └── offscreen.ts              # Mantém áudio audível + fila em tempo real
│   ├── content/index.ts              # Overlay Shadow DOM + fullscreen sync + <track> opcional
│   ├── popup/                        # Interface popup 380px em PT-BR
│   └── options/                      # Página de configurações com preview ao vivo
├── demo/test-player.html             # Player HTML5 de teste local (6 idiomas + tela cheia)
└── tests/                            # Testes unitários Vitest
```

---

## Solução de Problemas

- **O áudio ficou mudo?** O offscreen document reconecta automaticamente `MediaStreamSource -> AudioContext.destination`. Se a aba estiver suspensa, clique no play do vídeo e reative as legendas.
- **Erro em páginas `chrome://` ou Chrome Web Store:** o Chrome bloqueia captura de áudio em páginas internas. Teste em um site comum com vídeo (`https://...`) ou em `demo/test-player.html`.
- **Modelo local lento em PC sem GPU dedicada:** abra **Configurações**, troque para **Whisper Tiny (~40 MB)** ou configure uma chave gratuita da **Groq**.
- **Legendas não aparecem em vídeos `file://`:** em `chrome://extensions`, clique em **Detalhes** da extensão e ative **Permitir acesso aos URLs de arquivo**.
- **Muitas legendas em música/ruído:** aumente o controle **Sensibilidade de voz (VAD)** nas Configurações (ex.: `0.020`–`0.030`).
