---
title: "UI Studio — strumento di personalizzazione per sviluppatori"
---

# UI Studio — strumento di personalizzazione per sviluppatori

`tools/ui_studio/` è un'**applicazione web Flask locale** che offre a sviluppatori e utenti finali
una GUI basata sul browser per personalizzare i tre tipi di risorse UI integrate nella
partizione flash `ui_resources` della pulsantiera: **colori del tema**, **immagini** e **caratteri**.

Funziona interamente sulla macchina dello sviluppatore: nessun cloud e nessuna connessione al
dispositivo sono necessari. Dopo la modifica, produce gli artefatti utilizzati dalla
[pipe line delle risorse UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md):

| Artefatto in output | Dove va |
|---|---|
| `esp3dtheme.ini` | radice della scheda SD → applicato all'avvio; oppure salvato nel kit per una ricreazione completa |
| `<name>.bin` | scheda SD per una patch singola di un'immagine |
| `<name>.fnt` | scheda SD per una patch singola di un carattere |
| `ui_resources.bin` | Flash via USB (ricreazione completa, incluse tutte le personalizzazioni) |

> **Documentazione correlata**
> - [Riferimento per lo sviluppo delle risorse UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — formato binario, layout della partizione, meccanismi di aggiornamento
> - [Riferimento della palette dei temi](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — tutti i 26 token semantici, valori per tema, formato RGBA
> - [Guida allo stile UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — LVGL `ThemeStyles`, funzioni `apply*`, inventario per schermata
> - [Personalizzazione delle risorse UI (documentazione utente)](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/ui_resources_customization.md) — guida per l'utente finale al kit SD

---

## Panoramica dell'architettura

```mermaid
graph TB
    subgraph Browser["Browser (localhost:5000)"]
        direction TB
        TabColors["Tab Colors<br/>(main.js)"]
        TabImages["Tab Images<br/>(images.js)"]
        TabFonts["Tab Fonts<br/>(fonts.js)"]
        KitBar["Barra Kit<br/>(kit.js - condiviso)"]
    end

    subgraph Server["Server Flask (app.py + kit_api.py)"]
        direction TB
        AppPy["app.py<br/>API Colors + rendering delle pagine"]
        KitApi["Blueprint kit_api.py<br/>/api/kit/*"]
    end

    subgraph Filesystem["Macchina dello sviluppatore"]
        RepoResources["repo/resources/<br/>(font TTF per l'anteprima)"]
        ThemeIniFiles["docs/ui_resources/theme-*.ini<br/>(palette predefinite)"]
        StandaloneDir["tools/ui_studio/standalone/<br/>(esp3d_ui_simulator.html)"]
        KitDir["ui_resources_kit/<br/>(fornito dall'utente)"]
        CustomDir["kit/custom/<br/>(override preparati)"]
        DefaultsDir["kit/defaults/<br/>(risorse originali)"]
        ManifestJSON["kit/ui_resources_manifest_*.json"]
        KitScripts["kit/*.py<br/>(script inclusi)"]
    end

    subgraph Outputs["Artefatti generati"]
        ThemeIni["esp3dtheme.ini"]
        PatchBin["name.bin (patch dell'immagine)"]
        PatchFnt["name.fnt (patch del font)"]
        FullBin["ui_resources.bin (ricostruzione completa)"]
    end

    TabColors -- "POST /api/colors/import<br/>POST /api/export" --> AppPy
    TabImages -- "GET|POST|DELETE /api/kit/override<br/>POST /api/kit/generate_one" --> KitApi
    TabFonts -- "POST /api/kit/convert_font<br/>POST /api/kit/generate_one" --> KitApi
    KitBar -- "GET /api/kit/resources<br/>POST /api/kit/generate_all" --> KitApi

    AppPy --> ThemeIniFiles
    AppPy --> StandaloneDir
    AppPy --> RepoResources

    KitApi --> KitDir
    KitDir --> ManifestJSON
    KitDir --> DefaultsDir
    KitDir --> KitScripts
    KitDir --> CustomDir

    AppPy -- "export" --> ThemeIni
    KitApi -- "generate_one" --> PatchBin
    KitApi -- "generate_one" --> PatchFnt
    KitApi -- "generate_all<br/>(subprocess)" --> FullBin
    KitApi -- "convert_font<br/>(subprocess)" --> PatchFnt
```

---

## Struttura del modulo

```
tools/ui_studio/
├── app.py                    ← Flask entry point + Colors tab backend
├── kit_api.py                ← Blueprint: Images & Fonts tab backend (/api/kit/*)
├── templates/
│   └── index.html            ← Jinja2 template: three-tab layout
├── static/
│   └── js/
│       ├── main.js           ← Colors tab: token editing, import/export, live preview
│       ├── kit.js            ← Shared: kit path selection, "Generate all" button
│       ├── images.js         ← Images tab: grid rendering, override upload, patch gen
│       └── fonts.js          ← Fonts tab: grid rendering, TTF conversion, patch gen
└── standalone/
    └── esp3d_ui_simulator.html ← Embedded live preview iframe (Colors tab)
```

---

## Dettagli dei componenti

### `app.py` — Applicazione principale + backend dei colori

La root dell'applicazione Flask. Gestisce:

1. **Rendering delle pagine** (`GET /`) — legge `docs/ui_resources/theme-1.ini` come palette predefinita,
   passa le 26 definizioni di token e i loro valori predefiniti nel template Jinja2.

2. **Servizio di asset statici** per l'anteprima live:
   - `GET /preview/<filename>` → `tools/ui_studio/standalone/` (ospita `esp3d_ui_simulator.html`)
   - `GET /resources/<filename>` → `repo/resources/` (gli asset TTF del repository referenziati dal simulatore)

3. **API dei colori**:
   - `POST /api/colors/import` — accetta un `esp3dtheme.ini` caricato, lo analizza con
     `configparser` e restituisce il dizionario di token e il numero di tema rilevato come JSON.
   - `POST /api/export` — accetta un corpo JSON `{ tokens: {...}, theme: 1..4 }`, convalida tutti
     i 26 token, li normalizza nel formato `0xRRGGBBAA` e restituisce in streaming un file allegato
     `esp3dtheme.ini`.

4. **Filtri Jinja2**: `csshex` (→ `#rrggbb`) e `alphapct` (→ `0-100`) per l'uso nei template.

#### Gruppi di token

I 26 token semantici sono organizzati in 8 gruppi denominati corrispondenti a `esp3dtheme.ini.example`:

```mermaid
graph LR
    subgraph Tokens["26 token di colore semantici"]
        G1["Sfondi (4)<br/>bg_main · bg_panel · bg_overlay · bg_disabled"]
        G2["Testo (3)<br/>text_primary · text_secondary · text_disabled"]
        G3["Icone (1)<br/>icon_idle"]
        G4["Bordi (2)<br/>border_idle · border_focus"]
        G5["Sfondo di accento (4)<br/>accent_select · accent_active · accent_alert · accent_action"]
        G6["Testo su accento (4)<br/>text_on_select · text_on_active · text_on_alert · text_on_action"]
        G7["Glow (4)<br/>glow_select · glow_active · glow_alert · glow_action"]
        G8["Indicatori di stato (4)<br/>indicator_success · indicator_info · indicator_error · indicator_warning"]
    end
```

Vedi [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) per il riferimento completo dei token con i valori per tema e le convenzioni di design.

---

### `kit_api.py` — Blueprint del kit per immagini e font

Registrato in `/api/kit`. Opera su una **cartella `ui_resources_kit/` fornita dall'utente** (il
kit autonomo distribuito con ogni release del firmware — vedi
[development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) per il processo di pacchettizzazione del kit).

Il contratto della cartella del kit:

| Percorso | Ruolo |
|---|---|
| `ui_resources_manifest_*.json` | Esattamente un manifest (immagini + elenco font, dimensioni, dimensioni degli slot) |
| `defaults/` | Directory piatta con le immagini PNG predefinite e i file `.c` di lv_font_conv |
| `custom/` | Creata dal tool; override preparati (PNG, `.c`, `.fnt`, `esp3dtheme.ini`) |
| `generate_single_resource.py` | Script incluso nel kit: risorsa singola → blob di patch |
| `build_ui_resources_from_manifest.py` | Script incluso nel kit: ricostruzione completa di `ui_resources.bin` |
| `ttf_to_fnt.py` | Script incluso nel kit: TTF/OTF/WOFF → blob `.fnt` |

> **Principio di design**: `kit_api.py` è un wrapper di orchestrazione leggero. Prepara i file e
> si appoggia agli script inclusi nel kit per tutta la logica di conversione e convalida. Non
> duplica mai la logica del formato binario o del rendering dei font: gli script del kit restituiscono
> errori espliciti in caso di mancata corrispondenza, e questi vengono mostrati all'utente così come sono.

#### Funzioni di supporto interne

| Funzione di supporto | Scopo |
|---|---|
| `_resolve_kit(path_str)` | Convalida la cartella del kit, individua il manifest univoco, restituisce `(kit_dir, manifest, manifest_path)` |
| `_entries(manifest, kind)` | Restituisce `manifest["images"]` o `manifest["fonts"]` |
| `_font_fit(entry, blob_size)` | Calcola il feedback sulle dimensioni tra patch e slot: bool `patchable` + dimensioni in byte |
| `_parse_font_opts(kit_dir, source_file)` | Analizza il commento `Opts:` in un file `.c` predefinito per recuperare `size`/`bpp`/sorgenti originali |
| `_extra_bundled_fonts(defaults_dir, used)` | Individua i file di font aggiuntivi in `defaults/` non ancora usati da una voce di font (ad esempio i font di icone) |
| `_font_override_paths(custom_dir, source_file)` | Restituisce `[stem.fnt, source_file]`: il `.fnt` ha la priorità quando esistono entrambi |
| `_remember_kit_path(kit_dir)` | Salva l'ultimo percorso del kit in `.work/last_kit_path.txt` |
| `_script_error(result)` | Estrae le righe `ERROR` dall'output del subprocess per messaggi di errore leggibili |

---

### `static/js/kit.js` — Stato condiviso del kit

Definisce il singleton condiviso `kitState = { path, manifest }` e l'elenco di iscritti
`kitListeners` usato sia da `images.js` sia da `fonts.js`.

```mermaid
sequenceDiagram
    participant User
    participant KitBar as kit.js (initKitBar)
    participant Server as /api/kit/*
    participant ImgTab as images.js
    participant FntTab as fonts.js

    User->>KitBar: Inserisci o sfoglia il percorso del kit → "Load"
    KitBar->>Server: GET /api/kit/resources?path=…
    Server-->>KitBar: { variant, fw, transport, resolution, images[], fonts[] }
    KitBar->>KitBar: Aggiorna kitState.manifest
    KitBar->>ImgTab: notifyKitChange() → renderImageGrid()
    KitBar->>FntTab: notifyKitChange() → renderFontGrid()

    User->>KitBar: "Generate all"
    KitBar->>Server: POST /api/kit/generate_all { path }
    Server->>Server: subprocess: build_ui_resources_from_manifest.py
    Server-->>KitBar: ui_resources.bin (octet-stream)
    KitBar->>User: Download dal browser
```

**Comportamento all'avvio**: al caricamento della pagina, `initKitBar()` chiama `GET /api/kit/last`. Se esiste un percorso memorizzato, lo carica automaticamente in modo silenzioso (gli errori vengono registrati nei log, non segnalati con un avviso — il percorso memorizzato potrebbe essere stato eliminato o spostato dall'ultima sessione).

---

### `static/js/main.js` — Scheda Colori

Gestisce l'editor dei colori con 26 token. Tre controlli sincronizzati per token:

```
[color picker]  ↔  [alpha % input]  ↔  [hex input (0xRRGGBBAA)]
                                              ↑ source of truth on export
```

#### Funzioni di conversione del formato colore

| Funzione | Scopo |
|---|---|
| `iniHexToCssHex(iniHex)` | `0xRRGGBB[AA]` → `#rrggbb` per `<input type=color>` |
| `cssHexToIniHex(cssHex)` | `#rrggbb` → `0xRRGGBB` (solo la parte RGB) |
| `alphaPercentFromIniHex(iniHex)` | Estrae il byte alpha come 0–100% |
| `setHexAlphaPercent(hexInput, percent)` | Sovrascrive il byte alpha in un campo esadecimale |
| `buildIniHex(rgb6, alpha)` | Combina RGB + byte alpha → `0xRRGGBBAA` |
| `parseIniHex(iniHex)` | Analizza in `{ rgb, alpha }` — tollera l'assenza di alpha (lo tratta come FF) |

#### Anteprima in tempo reale

Un `<iframe>` incorpora `esp3d_ui_simulator.html` da `tools/ui_studio/standalone/`. Le modifiche ai token vengono inviate all'iframe tramite `postMessage`:

```javascript
previewFrame.contentWindow.postMessage({ type: "esp3d-preview-update", tokens }, "*");
```

Lo script dell'iframe ascolta questo messaggio e ridisegna l'interfaccia della pulsantiera simulata
usando la palette fornita — senza bisogno di ricaricare la pagina.

#### Integrazione del kit (Salva nel kit)

Il pulsante "Save to kit" (`save-theme-kit-btn`) chiama `POST /api/kit/theme_ini` per preparare la
palette corrente come `custom/esp3dtheme.ini` nella cartella del kit caricata. Questo file viene
quindi rilevato automaticamente da "Generate all" e integrato in `ui_resources.bin`.

È possibile accumulare più temi: ogni `POST` unisce la nuova sezione `[themeN]` al file esistente,
quindi i temi 1–4 possono essere personalizzati singolarmente in sessioni di modifica separate.

---

### `static/js/images.js` — Scheda immagini

Genera una griglia di schede, una per ogni voce immagine in `kitState.manifest.images`.

Ogni scheda mostra:
- Una miniatura caricata da `GET /api/kit/default_file?kind=image&source_file=…`
- Nome dell'immagine, dimensioni e formato
- Un campo di caricamento file (solo `.png`)
- Stato di sostituzione (`Default` / `Custom`)
- **"Generate patch (.bin)"** — invoca `POST /api/kit/generate_one` e avvia il download nel browser
  del file patch `.bin` risultante

Al caricamento, la miniatura di anteprima viene sostituita immediatamente usando `URL.createObjectURL()`, così l'utente vede la modifica prima di generare la patch.

---

### `static/js/fonts.js` — Scheda Font

Renderizza una griglia di card, una per ogni voce di font in `kitState.manifest.fonts`. È più complesso delle immagini perché i font possono essere forniti in tre forme:

1. **Sostituzione `.c` di lv_font_conv** — carica il file C grezzo prodotto da `lv_font_conv`
2. **Blob `.fnt` pre-serializzato** — carica un file `.fnt` da `ttf_to_fnt.py` / `font_c_to_fnt.py`
3. **Conversione da TTF/WOFF/OTF nel browser** — compila il pannello "Convert from TTF/WOFF…" e fai clic su **Convert & stage**

#### Feedback sulla dimensione degli slot (`fontFitLabel`)

Per la patch via SD, il blob `.fnt` generato deve rientrare nello slot riservato nella partizione **già flashata**. Se non rientra, la patch non può essere applicata tramite scheda SD: funziona solo una ricostruzione completa di `ui_resources.bin` (tramite "Generate all"), perché ricalcola le dimensioni degli slot. La funzione `fontFitLabel()` mostra visivamente questa distinzione:

```
orbitron_14 — 18.3 KB / 24.0 KB slot (SD patch OK)
orbitron_14 — 26.1 KB exceeds the 24.0 KB slot: use Generate all (full rebuild)
```

#### Pannello di conversione TTF

Precompilato con i parametri di generazione originali (commento `Opts:` nel `.c` predefinito),
il panel espone:

- **Size (px)** — regolabile liberamente; dopo la conversione lo strumento segnalerà la dimensione del blob rispetto allo slot
- **bpp** — 1 / 2 / 4 / 8
- Fino a **2 righe di origine**, ciascuna con:
  - Una casella di controllo "Keep the bundled `<font>`" (per i font già inclusi in `defaults/`)
  - Un caricamento di file per un TTF/OTF/WOFF sostitutivo
  - Un campo per gli intervalli Unicode (ad es. `32-126,176,192-253`)

Viene proposta una seconda riga facoltativa per eventuali file di font aggiuntivi individuati in `defaults/`
(ad es. un font di icone), consentendo agli utenti di unire i glifi dei simboli in qualsiasi font.

---

## Diagrammi del flusso di dati

### Scheda Colors: modifica → esporta / applica

```mermaid
flowchart TD
    A([Apri UI Studio]) --> B[Load theme-1.ini defaults\nfrom docs/ui_resources/]
    B --> C[Render 26 token rows\ncolor picker + alpha + hex]
    C --> D{Azione dell'utente}

    D -- Importa .ini --> E[POST /api/colors/import\nparse configparser]
    E --> F[Compila tutti i campi token]
    F --> C

    D -- Modifica token --> G[Sync color picker + alpha% + hex\npostMessage to preview iframe]
    G --> C

    D -- Esporta .ini --> H[POST /api/export\nnormalize to 0xRRGGBBAA]
    H --> I([Scarica esp3dtheme.ini])

    D -- Salva nel kit --> J[POST /api/kit/theme_ini\nunisci in custom/esp3dtheme.ini]
    J --> K([Palette preparata per Genera tutto])
```

### Tab Images: Override → Patch

```mermaid
flowchart TD
    A([Seleziona la cartella del kit]) --> B[GET /api/kit/resources\nanalizza il manifest JSON]
    B --> C[Genera la griglia di immagini\nCarica le miniature predefinite]
    C --> D{Azione dell'utente}

    D -- Carica .png --> E[POST /api/kit/override\nsalvato in kit/custom/source_file.png]
    E --> F[Aggiorna l'anteprima della miniature\nstato: Custom]

    D -- Genera patch --> G[POST /api/kit/generate_one\nsottoprocesso: generate_single_resource.py image]
    G --> H([Scarica name.bin])

    D -- Cancella override --> I[DELETE /api/kit/override\nelimina kit/custom/source_file.png]
    I --> J[stato: Predefinito]
```

### Tab Fonts: Convert → Patch

```mermaid
flowchart TD
    A([Seleziona cartella del kit]) --> B[GET /api/kit/resources\nparse font Opts: comments]
    B --> C[Render font grid\npre-fill size/bpp/ranges]
    C --> D{Azione dell'utente}

    D -- Carica .c o .fnt --> E[POST /api/kit/override\ncheck slot fit if .fnt]
    E --> F[stato: Personalizzato + etichetta compatibilità slot]

    D -- Converti da TTF --> G[POST /api/kit/convert_font\nsubprocess: ttf_to_fnt.py]
    G --> H[Salvato come custom/stem.fnt]
    H --> I[Restituisci feedback sulla compatibilità dello slot + ultime righe del log]

    D -- Genera patch --> J[POST /api/kit/generate_one\nsubprocess: generate_single_resource.py font]
    J --> K([Scarica name.fnt])

    D -- Cancella override --> L[DELETE /api/kit/override\nelimina .fnt e/o .c]
    L --> M[stato: Predefinito]
```

### Flusso di rigenerazione completa

```mermaid
flowchart TD
    Start([Tutte le personalizzazioni pronte in kit/custom/]) --> A

    A["POST /api/kit/generate_all"] --> B{custom/ dir\nnon-empty?}

    B -- Sì --> C["subprocess: build_ui_resources_from_manifest.py\n--manifest ...\n--defaults kit/defaults/\n--overrides kit/custom/"]
    B -- No --> D["subprocess: build_ui_resources_from_manifest.py\n--manifest ...\n--defaults kit/defaults/"]

    C --> E{Exit code 0\nand output exists?}
    D --> E

    E -- Sì --> F([Scarica ui_resources.bin])
    E -- No --> G([Restituisci errore: stdout/stderr dello script])
```

---

## Riferimento dell'API REST

### Endpoint Colors (app.py)

| Metodo | Percorso | Richiesta | Risposta |
|---|---|---|---|
| `GET` | `/` | — | Pagina HTML (index.html con i valori predefiniti dei token) |
| `GET` | `/preview/<filename>` | — | File statico da `standalone/` |
| `GET` | `/resources/<filename>` | — | File statico dalla repository `resources/` |
| `POST` | `/api/colors/import` | multipart `file` (`.ini`) | `{ tokens: {…}, theme: 1..4 }` |
| `POST` | `/api/export` | `{ tokens: {…}, theme: 1..4 }` | Allegato `esp3dtheme.ini` |

### Endpoint Kit (kit_api.py — prefisso `/api/kit`)

| Metodo | Percorso | Richiesta | Risposta |
|---|---|---|---|
| `GET` | `/last` | — | `{ path: string\|null }` |
| `POST` | `/browse` | — | `{ path: string\|null }` (selettore di cartelle nativo del sistema operativo) |
| `GET` | `/resources?path=…` | — | `{ variant, fw, transport, resolution, images[], fonts[] }` |
| `GET` | `/default_file?path=…&kind=…&source_file=…` | — | File grezzo (PNG o testo `.c`) |
| `POST` | `/override` | multipart `path`, `kind`, `source_file`, `file` | `{ ok, fit? }` |
| `DELETE` | `/override?path=…&source_file=…` | — | `{ ok }` |
| `POST` | `/generate_one` | `{ path, kind, name }` | Allegato `.bin` o `.fnt` |
| `POST` | `/convert_font` | multipart `path`, `source_file`, `size`, `bpp`, `file0/1`, `ranges0/1`, `default_font0/1` | `{ ok, stored_as, fit, log[] }` |
| `GET` | `/theme_ini?path=…` | — | `{ sections: ["themeN", …] }` |
| `POST` | `/theme_ini` | `{ path, theme: 1..4, tokens: {…} }` | `{ ok, sections }` |
| `DELETE` | `/theme_ini?path=…` | — | `{ ok }` |
| `POST` | `/generate_all` | `{ path }` | Allegato `ui_resources.bin` |

---

## Formato dei valori colore

Tutti i valori colore usano il formato `0xRRGGBBAA` definito in [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md):

```
0xRRGGBBAA
  ^^^^^^^^
  ||||||||
  ||||++++── Alpha: last byte = LVGL opacity (0x00 = transparent, 0xFF = opaque)
  ++++────── RGB: standard 6-digit hex
```

Gli input del colore dello strumento (`<input type=color>`) espongono solo la componente RGB. Uno slider separato della percentuale alpha controlla il byte `AA`. L'input `hex` accetta la stringa completa `0xRRGGBBAA` ed è l'unica fonte di verità usata durante l'esportazione.

**Catena di conversione** (bidirezionale):

```
<input type=color>  "#3ca0ff"
       ↕  cssHexToIniHex / iniHexToCssHex
hex input           "0x3CA0FFCC"
       ↕  alphaPercentFromIniHex / setHexAlphaPercent
alpha input         "80"  (percent)
```

---

## Dimensione dello slot dei font e compatibilità delle patch

Le singole patch SD vengono applicate a un `ui_resources.bin` **già flashato** le cui dimensioni degli slot sono fisse. Un blob `.fnt` di un font che supera lo slot riservato non può essere applicato come patch — ma resta comunque valido per una ricostruzione completa (in cui gli slot vengono ricalcolati dalle dimensioni effettive).

```mermaid
graph LR
    A["Blob .fnt generato"] --> B{blob_size le slot_size?}
    B -- Sì --> C["SD patch OK\nCopy name.fnt to SD card root"]
    B -- No --> D["Too large for SD patch\nUse Generate all → flash ui_resources.bin"]
    B -- "slot_size = 0" --> E["Pre-slot manifest:\nexact match required"]
```

Il campo `slot_size` proviene dal manifest JSON. Un valore `0` significa che il kit è stato creato
prima dell'introduzione della patchabilità basata sugli slot; in tal caso, il blob deve corrispondere
esattamente al `data_size` memorizzato.

---

## Esecuzione di UI Studio

```bash
# From the repo root
cd tools/ui_studio
python app.py
# Serving on http://127.0.0.1:5000
```

**Dipendenze**: Flask (server), tkinter (facoltativo — selettore di cartelle nativo del sistema operativo per la barra del kit Images/Fonts).

Per la conversione dei font tramite la scheda Fonts, le dipendenze `requirements_font_tools.txt` del kit
devono essere installate anche in questo ambiente Python (`freetype-py`, `fonttools`). Non sono necessari
né Node.js né `lv_font_conv`.

---

## Relazione con i moduli correlati

```mermaid
graph TD
    Studio["tools_ui_studio\n(this module)"]

    BuildScripts["tools_build_scripts\n(generate_resources.py,\nbuild_ui_resources_from_manifest.py,\nresources_config.py)"]

    ResourceGen["tools_resource_generation\n(ttf_to_fnt.py, font_c_to_fnt.py,\nimage_c_to_bin.py)"]

    UiResourcesDocs["docs/ui_resources/\ndevelopment.md - binary format\ntheme_palette.md - token reference\nui_style_guide.md - LVGL usage"]

    UICore["UI_Framework_Screens\n(esp3d_resources.cpp - partition reader\nesp3d_ui.cpp - ThemeStyles/ThemeColors)"]

    Studio -- "esegue tramite shell le copie di kit di" --> BuildScripts
    Studio -- "esegue tramite shell le copie di kit di" --> ResourceGen
    Studio -- "legge i valori predefiniti da" --> UiResourcesDocs
    Studio -- "genera artefatti utilizzati da" --> UICore

    BuildScripts -- "impacchetta gli script in kit/" --> Studio
    ResourceGen -- "impacchetta gli script in kit/" --> Studio
```

Gli script inclusi in ogni `ui_resources_kit/` sono copie (confezionate durante la build del kit
da `package_user_resources_kit.py` in [tools_build_scripts](tools_build_scripts.md)) degli script
`tools/build_scripts/` e `tools/fonts|images/` del repository. UI Studio chiama sempre **le copie del kit stesso**,
mai gli originali del repository, così lo strumento resta autonomo e funziona senza un clone completo
del repository sulla macchina dell'utente finale.

---

## Scelte di design principali

| Decisione | Motivazione |
|---|---|
| Server Flask locale (non un'app desktop) | Funziona su qualsiasi sistema operativo senza un framework GUI nativo; il browser fornisce un'interfaccia ricca senza dipendenze desktop aggiuntive |
| Approccio basato sul kit per Images/Fonts | Il kit risolve tutti i percorsi specifici della variante e include tutti gli script; UI Studio non ha bisogno di conoscere le configurazioni delle schede o i sistemi di build |
| `custom/` si trova nella directory del kit dell'utente | Le personalizzazioni persistono tra le sessioni e sono visibili/gestibili fuori dallo strumento; nessuno stato dell'app nascosto |
| Subprocess per tutte le conversioni | Evita di duplicare la logica dei formati binari o del rendering dei font; gli errori degli script del kit vengono mostrati verbatim |
| La scheda Colors legge direttamente `docs/ui_resources/` del repository | I valori predefiniti del repository sono quelli di riferimento; nessuna duplicazione nello strumento stesso |
| `postMessage` per l'anteprima live | L'iframe carica lo stesso HTML del simulatore usato per la convalida del design; le modifiche ai token vengono inviate senza un ricaricamento della pagina |
| L'override `.fnt` ha la precedenza su `.c` | Coerente con `build_ui_resources_from_manifest.py`; un blob pre-serializzato evita il re-parsing del sorgente C, seguendo la stessa regola di precedenza della pipeline di flash del firmware |
| `theme_ini` unisce le sezioni | Permette all'utente di personalizzare i temi 1–4 in sessioni di modifica separate, in un unico `custom/esp3dtheme.ini` che "Generate all" readerà |
