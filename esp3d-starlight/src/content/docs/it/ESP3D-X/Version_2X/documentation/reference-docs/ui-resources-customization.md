---
title: "Personalizzazione delle icone e dei caratteri dello schermo"
---

Questa guida spiega come cambiare il logo, le icone o i caratteri mostrati sullo schermo della pulsantiera CNC — **senza reinstallare il firmware** — usando solo una scheda SD.

> ⚠️ Questo metodo con la scheda SD richiede una pulsantiera con uno slot per scheda SD. I modelli privi di questo slot (ad es. **DLC32 MAX LCD**) non supportano questo flusso di lavoro per l'utente finale — personalizzare le icone/i caratteri su questi modelli richiede riflashare la partizione `ui_resources` da un PC, vedi `docs/guides/ui_resources_guide.md`.

---

## Di cosa ho bisogno?

- Il **kit di personalizzazione** fornito con il firmware: una cartella `ui_resources_kit/` contenente un file `ui_resources_manifest_*_{transport}_{fw}.json`, script Python e una cartella `defaults/`. Un kit funziona solo per **una variante e una versione del firmware** (entrambe indicate nel `README.md` del kit): la pulsantiera rifiuta un file creato con un altro kit. Dopo un aggiornamento del firmware, usa il kit fornito con il nuovo firmware.
- [Python 3](https://www.python.org/downloads/) installato sul computer.
- I pacchetti Python richiesti, elencati in `requirements.txt` dentro il kit:
  ```bash
  pip install -r requirements.txt
  ```
- Le tue immagini personalizzate in formato PNG (e, se necessario, font personalizzati — vedi [Personalizzare un font](#personalizzazione-di-un-font-avanzata), più avanzato).
- Una scheda SD compatibile con la tua pulsantiera.

Non ti serve alcun altro strumento e non devi clonare il codice sorgente del firmware: il kit contiene tutto il necessario.

---

## Passo 1 — Prepara le tue immagini personalizzate

Apri la cartella `ui_resources_kit/defaults/`: contiene ogni immagine e ogni font usati dal tuo firmware, con il loro nome file esatto (ad esempio `logo.png`, `ok_b.png`, ...).

Per personalizzare un'immagine:

1. Crea una nuova cartella, ad esempio `my_images/`.
2. Copia al suo interno la tua immagine personalizzata, dandole **esattamente lo stesso nome** dell'immagine originale che vuoi sostituire (ad es. `logo.png`).
3. La tua immagine deve avere **esattamente le stesse dimensioni** (larghezza × altezza) dell'originale. Puoi verificare queste dimensioni aprendo l'immagine originale in `defaults/` con qualsiasi visualizzatore di immagini.

Puoi personalizzare una singola immagine (ad esempio solo il logo) o diverse: non è necessario sostituire tutto. Tutto ciò che non fornisci resta invariato (valore predefinito).

---

## Passo 2 — Genera il file di aggiornamento

Apri un terminale nella cartella `ui_resources_kit/` ed esegui (sostituendo `XXXXX` con il nome file esatto del manifest presente nella cartella — ce n'è solo uno):

```bash
python build_ui_resources_from_manifest.py --manifest ui_resources_manifest_XXXXX.json --defaults defaults/ --overrides my_images/ --out ui_resources.bin
```

Lo script controlla automaticamente che ogni immagine fornita corrisponda a quanto previsto (dimensioni, formato). Se qualcosa non corrisponde, lo segnala chiaramente e **non genera nulla** — nessun rischio di produrre un file che mostrerebbe contenuti non validi sullo schermo.

In caso di successo, ottieni un file `ui_resources.bin` nella cartella.

> 💡 Per verificare che tutto sia corretto senza generare nulla, aggiungi `--dry-run` al comando.
> 💡 Per tornare alle immagini originali, esegui di nuovo il comando senza `--overrides`.

---

## Passaggio 3 — Distribuzione sulla scheda SD

1. Copia il file `ui_resources.bin` generato nel passaggio precedente.
2. Incollalo nella **radice** (non in una sottocartella) della scheda SD.
3. Il nome del file deve restare esattamente `ui_resources.bin`.

---

## Passaggio 4 — Applicare l'aggiornamento

1. Spegni la pulsantiera.
2. Inserisci la scheda SD.
3. Accendi la pulsantiera.

All'avvio, la schermata mostra "Resources Update" con una barra di avanzamento. L'aggiornamento viene applicato automaticamente, poi il dispositivo si riavvia: le nuove immagini/font sono ora attivi.

Il file sulla scheda SD viene quindi rinominato automaticamente in:
- `ui_resources.ok` se tutto è andato bene,
- `ui_resources.bad` se si è verificato un problema (puoi quindi riprovare rinominando il file originale, oppure generando un nuovo `ui_resources.bin`).

Questa rinomina impedisce all'aggiornamento di essere eseguito di nuovo a ogni avvio.

---

## Personalizzazione di un font (avanzata)

I font vengono personalizzati nello stesso modo delle immagini — inserisci il tuo file di font personalizzato (stesso nome) nella cartella dei file personalizzati.

Il firmware usa tre file di font, uno per ogni dimensione di testo usata nell'interfaccia:

| Ruolo dimensione | File da sostituire | Usato per |
|---|---|---|
| Piccolo | `orbitron_10.c` | Testo piccolo |
| Medio | `orbitron_14.c` | Testo dei menu |
| Grande | `orbitron_22.c` | Testo di stato (posizioni). Solo cifre, poche lettere e `°`: un font grande personalizzato deve mantenere almeno `-`, `.`, `0`-`9` e `°` (U+00B0) |

Puoi personalizzarne uno, due o tutti e tre — tutto ciò che non fornisci resta invariato. Il tuo font personalizzato **non** deve avere le stesse dimensioni in byte di quello originale: ogni font ha uno slot riservato generoso nella partizione (~46 KB ciascuno, contro ~5–11 KB per i font di serie), quindi un tipo di carattere, una dimensione o un intervallo di caratteri diverso trovano spazio comodamente.

Per generare un file di font compatibile, ti serve lo strumento [lv_font_conv](https://github.com/lvgl/lv_font_conv) (richiede Node.js). Questo è un passaggio più tecnico, destinato a utenti a proprio agio con la riga di comando — fai riferimento alle opzioni già utilizzate (mostrate come commento in cima a ogni file `.c` nella cartella `defaults/`) per riprodurre le stesse impostazioni (dimensione, formato del colore).

**Alternativa, senza Node.js:** questo kit include anche `ttf_to_fnt.py`, un convertitore in puro Python che passa da un file di font `.ttf`/`.woff` a un blob di font `.fnt` — senza bisogno di installare `lv_font_conv`/Node.js. Installa una volta sola le sue dipendenze (`pip install -r requirements_font_tools.txt`), poi eseguirlo con le opzioni `--size`/`--bpp`/`--range` che preferisci (quelle usate per i font di serie sono indicate nel commento del file `.c` esistente), ad es.:

```bash
python ttf_to_fnt.py --font MyFont-Bold.ttf --size 14 --bpp 4 \
    --range "32-126,176,192-253" --out orbitron_14.fnt
```

Denomina l'output come il file `.c` che sostituisce (ad es. `orbitron_14.fnt` per il font medio) e inseriscilo nella cartella dei file personalizzati: il passaggio di ricompilazione ("Passaggio 2") lo rileva esattamente come una sostituzione di un `.c`. Per distribuirlo come **patch a font singolo** invece di una ricompilazione completa, incapsularlo prima con `generate_single_resource.py font --name medium_font --font orbitron_14.fnt --manifest ...` (l'output grezzo di `ttf_to_fnt.py` da solo non è una patch distribuibile — manca l'intestazione della patch), poi continua al ["Aggiornamento di una singola icona o di un font", passaggio 2](#2-distribuire-sulla-scheda-sd) qui sotto.

Inclusi anche: `font_c_to_fnt.py`/`image_c_to_bin.py`, che convertono un file `.c` esistente (font o immagine) direttamente in `.fnt`/`.bin` — utile per verificare una conversione, oppure se hai solo il sorgente `.c` e non il `.ttf`/`.png` originale.

---

## Pacchetti di lingua

Le schermate della pulsantiera sono mostrate **in inglese per impostazione predefinita**: questa lingua è sempre disponibile, integrata nel firmware, e non può essere rimossa. È possibile installare fino a 3 lingue aggiuntive contemporaneamente (francese, spagnolo e italiano sono inclusi per impostazione predefinito), con lo stesso tipo di aggiornamento tramite scheda SD usato per icone/font/colori dei temi descritti sopra.

Consulta **[`language_packs.md`](language-packs.md)** per la guida completa: cambio della lingua sul dispositivo, installazione/sostituzione di un pacchetto di lingua dalla scheda SD, scrittura della propria traduzione (restrizioni del set di caratteri, segnaposto) e risoluzione dei problemi.

## Personalizzazione dei colori dei temi

La pulsantiera ha 4 temi ("Theme 1" ... "Theme 4") e **ciascuno di essi è personalizzabile**: le palette di colori sono memorizzate insieme alle immagini e ai font.

**Metodo più semplice — senza strumenti per PC:** crea un file di testo semplice chiamato `esp3dtheme.ini`, copialo nella **radice della scheda SD**, inserisci la scheda e accendi l'alimentazione. Il firmware applica i colori e riavvia (il file viene rinominato `esp3dtheme.ok`, oppure `.bad` in caso di errore).

Il file contiene una sezione per ogni tema che vuoi modificare, e solo i colori che vuoi modificare: tutto ciò che non indichi mantiene il valore attuale:

```ini
[theme2]
accent_active = 0x00FF88
text_primary  = 0xDDDDDD

[theme4]
bg_main = 0x101020
```

L'elenco completo dei 26 nomi di colore, con il valore predefinito di ogni tema, si trova in `defaults/themes_default.ini` in questo kit: copia una sezione da lì come punto di partenza. Esistono anche preset pronti delle 4 palette originali (`theme-1.ini` … `theme-4.ini` nel repository del firmware, `docs/ui_resources/`), ad esempio per ripristinare i colori predefiniti di un tema.

**Tramite il kit:** trascina il tuo `esp3dtheme.ini` nella cartella dei file personalizzati: il passaggio di ricompilazione ("Step 2") integra i colori in `ui_resources.bin` insieme alle tue immagini e ai tuoi font personalizzati.

> Suggerimento: `text_on_*` (il testo disegnato su un pulsante colorato, ad es. `text_on_select`) è un colore semplice come tutti gli altri: impostalo esplicitamente per ottenere un buon contrasto rispetto allo sfondo `accent_*` corrispondente.

> Avanzato: i colori accettano un'opacità facoltativa come **ultimo byte aggiuntivo** (`0xRRGGBBAA`, ad es. `0x00FF004C` = verde al 30%). Un valore `0xRRGGBB` semplice significa completamente opaco. L'opacità si applica ovunque il colore venga disegnato (aloni, veli, riempimenti, bordi, testo).

---

## Personalizzazione dei suoni

Sulle pulsantiere con un buzzer, ogni suono (pressione dei tasti, clic dell'encoder, errore, blocco, melodia di avvio, ...) può essere modificato o disattivato singolarmente. L'impostazione globale audio acceso/spento del dispositivo si applica comunque in aggiunta.

**Metodo più semplice — senza strumenti per PC:** crea un file di testo semplice denominato `esp3dsound.ini`, copialo nella **radice della scheda SD**, inserisci la scheda e accendi l'alimentazione. Il firmware applica i suoni e riavvia (il file viene rinominato `esp3dsound.ok`, oppure `esp3dsound.bad` in caso di errore: in quel caso non viene modificato nulla).

Il file contiene una sezione per ogni suono che vuoi modificare: ogni suono che non menzioni mantiene il suo valore attuale.

```ini
# Triple beep on error
[error]
notes = 200:100, 0:50, 200:100, 0:50, 200:100

# Silent encoder in one direction
[forward]
notes = off

# New startup melody
[startup]
notes = C5:100, E5:100, G5:100, C6:300
```

Come scrivere `notes`:

- Un elenco di coppie `frequency:duration` separate da virgole; la durata è espressa in millisecondi.
- La frequenza è in Hz (da 100 a 5000) oppure il nome di una nota da `C3` a `B8`, con `#` per i diesis (`C#5`). `0` indica un silenzio.
- `notes = off` disattiva quel suono.
- Una riga contiene al massimo 127 caratteri. Per una melodia lunga, aggiungi altre righe `notes =` nella stessa sezione: vengono accodate alla prima.
- I commenti vanno solo su una riga a parte (`#` è anche il segno del diesis).

I suoni e i loro limiti (qualsiasi cosa più lunga viene tagliata dal firmware):

| Sezione | Quando viene riprodotto | Max |
|---|---|---|
| `forward`, `backward` | Passo dell'encoder, in ciascuna direzione | 1 nota, 40 ms |
| `selection` | Pressione del pulsante / convalida | 2 note, 150 ms |
| `back` | Uscita da una schermata | 2 note, 150 ms |
| `active_item` | Valore scelto in un elenco | 2 note, 150 ms |
| `response_no` | "No" / annulla in una finestra di dialogo | 2 note, 150 ms |
| `error` | Errore (comando rifiutato, allarme, anomalia) | 5 note, 800 ms |
| `lock`, `unlock` | Blocco inserito o azione bloccata / blocco rilasciato | 5 note, 800 ms |
| `wakeup` | Riattivazione dello schermo | 5 note, 1 s |
| `success` | Aggiornamento completato | 5 note, 1 s |
| `startup` | Melodia di accensione | 16 note, 3 s |

Il valore predefinito di ogni suono si trova in `defaults/sounds_default.ini` in questo kit — copia una sezione da lì come punto di partenza, oppure per ripristinare un suono. Per provare una frequenza prima di scriverla, invia `[ESP250]F=<Hz> D=<ms>` alla pulsantiera (una nota alla volta).

**Tramite il kit:** inserisci il tuo `esp3dsound.ini` nella cartella dei file personalizzati — la fase di rebuild integra i suoni in `ui_resources.bin` insieme alle tue immagini/font/colori personalizzati.

---

## Riferimento delle immagini personalizzabili

La tabella seguente elenca tutte le immagini che puoi sostituire, le loro dimensioni in pixel per ciascuna risoluzione dello schermo e una breve nota sull'uso a cui servono. Non è esaustiva: in caso di dubbio, controlla la documentazione della schermata corrispondente in `docs/`, oppure apri direttamente l'immagine originale in `defaults/` per vederne le dimensioni effettive.

> Le dimensioni in pixel dipendono dalla **risoluzione dello schermo** del tuo modello di pulsantiera: 320×240 o 480×320. La tua `ui_resources_kit/` contiene solo la cartella `defaults/` relativa alla tua risoluzione — usa la colonna corrispondente qui sotto.

| Immagine | 320×240 | 480×320 | Descrizione |
|---|---|---|---|
| `logo.png` | 220×220 | 293×293 | Schermata splash/logo |
| `read_only_s.png` | 24×24 | 32×32 | Indicatore della modalità sola lettura (grblHAL) — solo bianco + trasparente: il firmware lo ricolora (arancione) nella barra di stato e nella schermata Informazioni |
| `take_token_b.png` | 24×24 | 32×32 | Schermata di connessione: riprende il controllo dell'MPG (grblHAL, seriale + modalità MPG) |
| `give_token_b.png` | 24×24 | 32×32 | Schermata di connessione: cede il controllo dell'MPG ad altri mittenti (grblHAL, seriale + modalità MPG) |
| `M3_b.png` | 40×20 | 53×27 | Pulsante mandrino in senso orario (M3) |
| `M4_b.png` | 40×20 | 53×27 | Pulsante mandrino in senso antiorario (M4) |
| `M5_b.png` | 40×20 | 53×27 | Pulsante mandrino spento (M5) |
| `M7_b.png` | 40×20 | 53×27 | Pulsante nebulizzazione refrigerante (M7) |
| `M8_b.png` | 40×20 | 53×27 | Pulsante liquido refrigerante (M8) |
| `M9_b.png` | 40×20 | 53×27 | Pulsante refrigerante spento (M9) |
| `alarm_s.png` | 24×24 | 32×32 | Schermata di stato: stato di allarme |
| `home_s.png` | 24×24 | 32×32 | Schermata di stato: stato di homing |
| `jog_s.png` | 24×24 | 32×32 | Schermata di stato: stato di jog |
| `macros_m.png` | 24×24 | 32×32 | Menu principale: Macro |
| `remove_macro_b.png` | 24×24 | 32×32 | Schermata File/Macro: elimina macro |
| `changetool_m.png` | 24×24 | 32×32 | Menu principale: Cambio utensile |
| `change_b.png` | 24×24 | 32×32 | Schermata Stato/Cambio utensile: avvia il cambio utensile |
| `check_s.png` | 24×24 | 32×32 | Schermata di stato: stato della modalità di verifica |
| `door_s.png` | 24×24 | 32×32 | Schermata di stato: stato porta aperta |
| `hold_s.png` | 24×24 | 32×32 | Schermata di stato: stato feed hold |
| `idle_s.png` | 24×24 | 32×32 | Schermata di stato: stato inattivo |
| `run_s.png` | 24×24 | 32×32 | Schermata di stato: stato in esecuzione |
| `sleep_s.png` | 24×24 | 32×32 | Schermata di stato: stato di sospensione |
| `tools_s.png` | 24×24 | 32×32 | Schermata di stato: stato cambio utensile |
| `alarm_off_b.png` | 24×24 | 32×32 | Schermata di stato: pulsante cancellazione allarme |
| `stop_jog_b.png` | 24×24 | 32×32 | Schermata di stato: pulsante arresto jog |
| `hold_feed_b.png` | 24×24 | 32×32 | Schermata di stato: pulsante feed hold |
| `soft_reset_b.png` | 24×24 | 32×32 | Schermata di stato del firmware: pulsante soft reset |
| `status_query_b.png` | 24×24 | 32×32 | Schermata di stato del firmware: pulsante query di stato (`?`) — sola lettura, non agisce sulla macchina |
| `home_b.png` | 24×24 | 32×32 | Schermata Jog: homing di un singolo asse |
| `home_all_b.png` | 24×24 | 32×32 | Schermata Jog: homing di tutti gli assi |
| `zero_b.png` | 24×24 | 32×32 | Schermata Jog/Sonda: azzeramento asse |
| `error_s.png` | 24×24 | 32×32 | Schermata di stato: stato di errore |
| `status_s.png` | 24×24 | 32×32 | Indicatore di stato generico |
| `settings_m.png` | 24×24 | 32×32 | Menu principale: Impostazioni |
| `files_m.png` | 24×24 | 32×32 | Menu principale: File |
| `jog_m.png` | 24×24 | 32×32 | Menu principale: Jog |
| `probe_m.png` | 24×24 | 32×32 | Menu principale: Sonda |
| `refresh_b.png` | 24×24 | 32×32 | Pulsante di aggiornamento / reinvio dei comandi di inizializzazione |
| `information_m.png` | 24×24 | 32×32 | Menu principale: Informazioni |
| `positions_m.png` | 24×24 | 32×32 | Menu principale: Posizioni |
| `back_b.png` | 24×24 | 32×32 | Pulsante per tornare indietro (più schermate) |
| `close_b.png` | 24×24 | 32×32 | Pulsante di chiusura della finestra di dialogo |
| `lock_b.png` | 24×24 | 32×32 | Pulsante di blocco dell'interfaccia |
| `lock_s.png` | 24×24 | 32×32 | Indicatore dello stato di blocco |
| `unlock_b.png` | 24×24 | 32×32 | Pulsante di sblocco dell'interfaccia |
| `ok_b.png` | 24×24 | 32×32 | Pulsante di conferma/OK |
| `rotation_m.png` | 24×24 | 32×32 | Schermata Impostazioni: rotazione dello schermo |
| `palette_m.png` | 24×24 | 32×32 | Schermata Impostazioni: tema/palette |
| `baud_m.png` | 24×24 | 32×32 | Schermata Impostazioni: baud rate |
| `lock_disabled_m.png` | 24×24 | 32×32 | Schermata Impostazioni: impostazione di blocco dell'interfaccia |
| `scan_m.png` | 24×24 | 32×32 | Schermata Impostazioni: scansione Bluetooth |
| `edit_b.png` | 24×24 | 32×32 | Pulsante di modifica (più schermate) |
| `disconnect_serial_m.png` | 24×24 | 32×32 | Schermata di connessione: disconnetti seriale |
| `serial_m.png` | 24×24 | 32×32 | Schermata di connessione: trasporto seriale |
| `disconnect_ext_module_m.png` | 24×24 | 32×32 | Schermata di connessione: disconnetti modulo esterno |
| `ext_module_m.png` | 24×24 | 32×32 | Schermata di connessione: modulo esterno |
| `language_m.png` | 24×24 | 32×32 | Schermata Impostazioni: lingua |
| `go_up.png` | 18×18 | 24×24 | Schermata Jog: spostamento verso l'alto |
| `go_down.png` | 18×18 | 24×24 | Schermata Jog: spostamento verso il basso |
| `go_right.png` | 24×24 | 32×32 | Schermata Jog: spostamento verso destra |
| `go_left.png` | 24×24 | 32×32 | Schermata Jog: spostamento verso sinistra |
| `go_right_cont.png` | 24×24 | 32×32 | Schermata Jog: spostamento continuo verso destra |
| `go_left_cont.png` | 24×24 | 32×32 | Schermata Jog: spostamento continuo verso sinistra |
| `reset_b.png` | 24×24 | 32×32 | Schermata Impostazioni: reimpostazione delle impostazioni |
| `factory_b.png` | 24×24 | 32×32 | Schermata Impostazioni: riavvio nell'app Factory |
| `generic_img.png` | 24×24 | 32×32 | Immagine segnaposto (definisce anche la dimensione standard delle icone) |
| `play_b.png` | 24×24 | 32×32 | Schermata di stato: ripresa/inizio ciclo |
| `pause_b.png` | 24×24 | 32×32 | Schermata di stato: feed hold/pausa |
| `stop_b.png` | 24×24 | 32×32 | Schermata di stato: arresto |
| `up_down_b.png` | 24×24 | 32×32 | Pulsante di cambio modalità |
| `connect_telnet_b.png` | 24×24 | 32×32 | Schermata di connessione: connetti telnet/server (WiFi) |
| `disconnect_telnet_b.png` | 24×24 | 32×32 | Schermata di connessione: disconnetti telnet/server (WiFi) |
| `wifi_s.png` | 24×24 | 32×32 | Schermata di connessione: WiFi connesso |
| `no_wifi_s.png` | 24×24 | 32×32 | Schermata di connessione: WiFi disconnesso |
| `scan_wifi_b.png` | 24×24 | 32×32 | Schermata Impostazioni: scansione delle reti WiFi |
| `scan_server_b.png` | 24×24 | 32×32 | Schermata Impostazioni: scansione telnet/server |
| `bluetooth_m.png` | 24×24 | 32×32 | Schermata di connessione: trasporto Bluetooth |
| `bluetooth_ble_m.png` | 24×24 | 32×32 | Schermata di connessione: trasporto Bluetooth BLE |
| `connect_bt_b.png` | 24×24 | 32×32 | Schermata di connessione: connetti Bluetooth |
| `disconnect_bt_b.png` | 24×24 | 32×32 | Schermata di connessione: disconnetti Bluetooth |
| `sound_m.png` | 24×24 | 32×32 | Schermata Impostazioni: suono/beeper |
| `no_sound_m.png` | 24×24 | 32×32 | Schermata Impostazioni: suono disattivato |
| `light_m.png` | 24×24 | 32×32 | Schermata Impostazioni: retroilluminazione/LED |
| `arrow_up_b.png` | 24×24 | 32×32 | Schermata di stato del firmware: scorri verso l'alto |
| `arrow_down_b.png` | 24×24 | 32×32 | Schermata di stato del firmware: scorri verso il basso |
| `snowflake_mini_b.png` | 18×18 | 24×24 | Schermata di stato: vista override mandrino/refrigerante |
| `bar_progress_mini_b.png` | 18×18 | 24×24 | Schermata di stato: vista avanzamento lavoro |
| `code_mini_b.png` | 18×18 | 24×24 | Schermata di stato: vista G-code/parser |
| `gauge_high_mini_b.png` | 18×18 | 24×24 | Schermata di stato: vista override avanzamento rapido |
| `sliders_mini_b.png` | 18×18 | 24×24 | Schermata di stato: vista override avanzamento/mandrino |

Alcune immagini esistono solo per una specifica combinazione firmware/trasporto (ad es. `logo.png` è diverso tra le build grblHAL e FluidNC, le immagini `bluetooth_*`/`connect_bt_b`/`disconnect_bt_b`/`scan_m` esistono solo nelle build Bluetooth, `wifi_s`/`no_wifi_s`/`scan_wifi_b`/`connect_telnet_b` solo nelle build WiFi). La tua cartella `defaults/` contiene solo le immagini che si applicano effettivamente alla build del tuo firmware.

---

## Aggiornamento di una singola icona o di un font (patch individuale rapida)

Se devi modificare **una sola immagine** (ad es. solo il logo) senza ricompilare l'intero `ui_resources.bin`, puoi usare invece una patch individuale.

### 1. Genera il file della patch

Dalla cartella `ui_resources_kit/`:

```bash
# For an image (e.g. logo.png → logo.bin)
python generate_single_resource.py image \
    --name logo \
    --png my_logo.png \
    --manifest ui_resources_manifest_*.json \
    --out logo.bin

# For a font (e.g. small font → small_font.fnt)
python generate_single_resource.py font \
    --name small_font \
    --c my_font.c \
    --manifest ui_resources_manifest_*.json \
    --out small_font.fnt
```

Per vedere l'elenco dei nomi delle risorse disponibili: `python generate_single_resource.py list --manifest ui_resources_manifest_*.json`

### 2. Distribuire sulla scheda SD

Crea una cartella chiamata `esp3dres` nella **radice** della scheda SD e copia al suo interno il/i file:

```
SD card:
└── esp3dres/
    └── logo.bin
```

È possibile posizionare più file contemporaneamente — vengono tutti applicati nello stesso ciclo di avvio.

### 3. Inserisci la scheda e accendi

La pulsantiera rileva i file di patch e mostra la schermata di avanzamento, come per un aggiornamento completo delle risorse. Dopo l'applicazione, ogni file viene rinominato in `.ok` (successo) o `.bad` (errore). La pulsantiera si riavvia automaticamente.

> ⚠️ Le singole patch hanno **priorità inferiore** rispetto a un aggiornamento completo di `ui_resources.bin`: se sono presenti entrambi, l'aggiornamento completo viene eseguito prima (richiede un riavvio completo per ogni tipo di aggiornamento).

---

## Risoluzione dei problemi

| Sintomo | Causa probabile | Soluzione |
|---|---|---|
| Lo script rifiuta di generare il file, messaggio "dimension mismatch" | L'immagine non ha le stesse dimensioni dell'originale | Ridimensiona l'immagine in modo che corrisponda esattamente |
| Lo script rifiuta, messaggio "bpp mismatch" | Il font personalizzato non ha il formato di colore corretto | Rigenera il font con le stesse opzioni dell'originale |
| Dopo il riavvio, il file è diventato `ui_resources.bad` | Si è verificato un errore durante la scrittura (scheda SD difettosa, file corrotto) | Copia di nuovo il file `ui_resources.bin` sulla scheda e riprova |
| Le icone/i font non cambiano affatto | Il file `ui_resources.bin` non si trova nella radice della scheda SD oppure ha un nome errato | Controlla il percorso e il nome esatto del file |
| Il file è diventato `ui_resources.bad` e non è cambiato nulla sullo schermo | Il file è stato creato con un kit per un'altra variante o versione del firmware | Usa il kit incluso con il firmware **attualmente installato** (variante e versione sono indicate nel `README.md` del kit) |
