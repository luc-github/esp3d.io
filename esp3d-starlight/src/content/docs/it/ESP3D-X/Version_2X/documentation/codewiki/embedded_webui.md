---
title: "embedded_webui"
---

# embedded_webui

## Panoramica

Il modulo **embedded_webui** (`embedded/`) è la pagina web integrata minima servita direttamente dalla memoria flash dell'ESP32 dall'[http_service](http_service.md). Fornisce un'interfaccia di riserva senza installazione — console terminale, browser di file e aggiornamento del firmware/delle risorse — quando il pacchetto completo ESP3D-WEBUI 3.0 non è installato sul dispositivo.

È un progetto JavaScript/webpack semplice (senza framework) tenuto volutamente minuscolo: la build di produzione produce un **singolo `index.html` compresso in gzip** che deve restare **sotto i 15 KB**, funziona **interamente offline** e non carica **nessuna risorsa esterna**. Versione corrente della pagina: `3.0.0.a6`.

> **Modulo principale:** [Network_&_Web_Services](Network_and_Web_Services.md) — la pagina è servita dal server HTTP del firmware da `main/embedded/index.html.gz` e consuma i suoi endpoint REST/WebSocket.

---

## Panoramica dell'architettura

```mermaid
flowchart LR
    subgraph Browser["Browser"]
        PAGE["index.html + index.js\n(bundle monolitico)"]
    end

    subgraph Firmware["firmware ESP32"]
        HTTP["http_service\nserver HTTP"]
        CMD["esp3d_commands\n[ESP800] / /command"]
        FS["filesystem\nfile system flash / SD"]
        UPD["update_service\nOTA + ui_resources"]
        WSS["websocket_server\nendpoint /ws"]
        AUTH["authentication\n/login"]
    end

    PAGE -->|"GET /command?cmd=[ESP800]"| CMD
    PAGE -->|"GET/POST /files · /sdfiles"| FS
    PAGE -->|"POST /updatefw"| UPD
    PAGE -->|"ws://host/ws (asincrono)"| WSS
    PAGE -->|"POST /login"| AUTH
    HTTP -->|"serve index.html.gz"| PAGE
```

---

## Struttura dei sorgenti

| Percorso | Ruolo |
|------|------|
| `embedded/src/index.html` | Shell HTML — pannelli, modale di login, ID degli elementi usati dal JS |
| `embedded/src/index.js` | **Tutto il comportamento a runtime** (987 righe, unite da webpack) |
| `embedded/src/menu.js` | Link esterni del menu superiore (repo del firmware, repo della WebUI, wiki) |
| `embedded/src/style.css` | Stili, estratti e incorporati inline in fase di build |
| `embedded/config/webpack.prod.js` | Build di produzione → singolo HTML inline → `dist/index.html.gz` |
| `embedded/config/webpack.dev.js` | Configurazione del server di sviluppo (`npm run dev`) |
| `embedded/config/server.js` | Backend di sviluppo locale (express + express-ws, simula l'API del firmware) |
| `embedded/config/buildassets.js` | Post-build: comprime in gzip la favicon, copia `index.html.gz` in `main/embedded/` |
| `embedded/tools/format_sources.py` | Helper per la formattazione dei sorgenti |

---

## Sequenza di avvio (rilevamento `[ESP800]`)

1. `window.onload` collega tutti gli event listener, quindi chiama `getFWData()`.
2. `getFWData()` issues `GET /command?cmd=[ESP800]json=YES version=3.0.0.a6 time=<PC time>`.
3. `processFWJson()` convalida il contenitore `{status, cmd, data}`, quindi configura l'interfaccia da `json.data`:
   - `Authentication == "Enabled"` → mostra il link di accesso
   - `FWVersion` → etichetta della versione (il click apre `/config`)
   - `FlashFileSystem` / `SDConnection` → mostra il pannello dei file (ricorre a `/sdfiles` se non è presente un FS su flash)
   - `WebUpdate` → mostra il pannello di aggiornamento del firmware; `WebUpdateResources` → mostra il selettore delle risorse dell'interfaccia
   - `HostPath`, `Hostname` (→ `document.title`), `RadioMode` (rilevamento captive portal → avviso "ambiente limitato")
4. Bootstrap WebSocket (vedi sotto), quindi `SendFileCommand("list", "all")` popola il browser dei file.

---

## Aree funzionali

### Console terminale
- Pannello comprimibile; input `GET /command?cmd=<text>`; risposta renderizzata tramite `processCmdJson` (JSON formattato, altrimenti testo grezzo; `ESP3D says: command forwarded` viene filtrato).
- Buffer circolare delle ultime **300 righe**, autoscroll facoltativo.

### Browser di file
- Endpoint: `GET <fspath>?action=<list|delete|createdir|deletedir>&filename=...&path=...` dove `fspath` è `/files` (flash) o `/sdfiles` (fallback SD).
- Genera la barra di stato (totale/usato/indicatore di occupazione), le directory (dimensione `-1`) e poi i file, ordinati senza distinguere tra maiuscole e minuscole; navigazione tramite `currentPath`, voce "Up..", eliminazione del singolo elemento con conferma.
- Facendo clic su un file lo apre in una nuova scheda. Se viene rilevato `index.html(.gz)` in `HostPath`, appare il **collegamento WebUI** (gateway verso la completa ESP3D-WEBUI).
- Caricamento di più file: `POST <fspath>` con `FormData` — ogni file è preceduto da un campo `<path><name>S` che ne contiene le dimensioni, così il firmware può verificarne la completezza; barra di avanzamento tramite `upload.progress`.

### Aggiornamento del firmware e delle risorse UI
- `POST /updatefw` (firmware OTA) o `POST /updatefw?partition=ui_resources` (partizione delle risorse), con lo stesso contratto `FormData` con prefisso delle dimensioni.
- Firmware aggiornato → conto alla rovescia (40 s) e poi ricaricamento della pagina; risorse aggiornate → "Please restart device".

### Authentication
- Login modale: `POST /login` con i campi del modulo `USER` / `PASSWORD` / `SUBMIT=yes`; un HTTP **401** in qualsiasi punto innesca `handle401()` (mostra di nuovo la modale, nasconde tutti i pannelli). Vedi [autenticazione](authentication.md).

### WebSocket channel
- **Modalità asincrona** (predefinita): `ws(s)://<same host>/ws`, sottoprocollo `webui-v3` — gestita da [websocket_server](websocket_server.md).
- **Modalità sincrona (precedente)**: `ws://<WebSocketIP>:<WebSocketPort>` dai campi `[ESP800]`.
- I frame binari vengono decodificati in testo e aggiunti alla console; messaggi di controllo di testo: `currentID` (id della sessione), `activeID` (espelle dalla pagina se un altro client ha preso il controllo), `ERROR` (interrompe un caricamento in corso).
- Chiusura non pulita / errore → `finalizeServerDisconnect()` (nasconde l'interfaccia, segna il titolo "(disconnected)"); chiusura pulita → tentativo di riconnessione dopo 3 s.

### Rilevamento del captive portal
`isLimitedEnvironment()` confronta l'host della pagina con i domini noti per le verifiche di connettività (Android/Apple/Microsoft) quando `RadioMode == "AP"` e avverte l'utente di aprire invece l'IP reale della scheda.

---

## Pipeline di build

```bash
npm run build   # = npm run pack && npm run convert-assets
```

1. **`pack`** — build di produzione webpack: Babel (`preset-env` + core-js), estrazione CSS, `HtmlWebpackPlugin` + plugin per script/css inline → un singolo file HTML, minificato, poi `CompressionPlugin` → `dist/index.html.gz`.
2. **`convert-assets`** — `buildassets.js` comprime in gzip la favicon e copia `index.html.gz` in **`main/embedded/index.html.gz`**, dove il server HTTP del firmware la recupera.

Sviluppo: `npm run dev` avvia webpack-dev-server insieme al backend mock di express (`config/server.js`).

---

## Dipendenze

| Consuma | Fornito da |
|---|---|
| capabilities JSON `[ESP800]`, `/command` | [esp3d_commands](esp3d_commands.md), [gcode_host](gcode_host.md) |
| server HTTP, servizio di file statici | [http_service](http_service.md) |
| WebSocket asincrono `/ws` | [websocket_server](websocket_server.md) |
| `/login`, flusso 401 | [authentication](authentication.md) |
| azioni `/files`, `/sdfiles` | [filesystem](filesystem.md) |
| `/updatefw` OTA + partizione risorse | [update_service](update_service.md) |

## Documenti di design correlati (repository)

- [Embedded WebUI — inventario delle funzioni](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/embedded_webui_function_inventory.md)
- [Embedded WebUI — flusso di build e contratto JSON/API](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/embedded_webui_build_and_json_flow.md)
- [Embedded WebUI — rischi di riscrittura e anti-pattern](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/embedded_webui_rewrite_risks_and_antipatterns.md)
- [README di docs/embedded](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/README.md)


## Documenti di design (repository)

- [compression-support](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/compression-support.md)
