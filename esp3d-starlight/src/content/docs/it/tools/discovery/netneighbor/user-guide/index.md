---
title: "Guida utente di NetNeighbor"
description: "Guida utente di NetNeighbor: finestra principale, menu, opzioni dei dispositivi, preferenze, area di notifica e risoluzione dei problemi."
---

## Che cos'è NetNeighbor?

NetNeighbor rileva e monitora i dispositivi della tua rete locale.
Ascolta gli annunci dei dispositivi (SSDP, mDNS/Bonjour, WS-Discovery, NetBIOS) e
li mostra con icone o in un elenco — senza bisogno di una scansione attiva delle porte.

I dispositivi già visti in precedenza appaiono immediatamente all'avvio dalla cache locale; il rilevamento in tempo
reale li aggiorna entro pochi secondi.

È consentita una sola istanza di NetNeighbor alla volta; un secondo avvio porta in primo piano la finestra esistente.

---

## Finestra principale

![Finestra principale — vista a griglia di icone](../../../../../tools/discovery/netneighbor/user-guide/main-grid.png)

- **Vista elenco** e **griglia di icone** — alterna da **Visualizza → Visualizzazione**
- **Barra laterale**: categorie raggruppate per tipo di dispositivo o posizione (**Visualizza → Disponi**)
- **Visualizza → Ricarica rilevamento**: forza un aggiornamento immediato di tutti i protocolli di rilevamento

### Menu della barra

#### Menu Visualizza

![Menu Visualizza](../../../../../tools/discovery/netneighbor/user-guide/menu-view.png)

| Voce | Descrizione |
|------|-------------|
| **Ricarica rilevamento** | Forza l'aggiornamento di tutti i protocolli di rilevamento |
| **Barra laterale** | Mostra/nascondi la barra laterale sinistra |
| **Visualizzazione → Icone / Elenco** | Passa dalla griglia di icone alla vista elenco |
| **Disponi → Non ordinati / per Tipo / per Posizione** | Raggruppa i dispositivi nella barra laterale e nella griglia |
| **Dimensione icone → Piccole / Medie / Grandi / Molto grandi** | Dimensione delle tessere della griglia di icone (solo vista icone) |
| **Preferenze…** (`Ctrl+,`) | Apre la finestra di dialogo delle preferenze |
| **Esci** (`Ctrl+Q`) | Chiude l'applicazione |

#### Menu Strumenti

![Menu Strumenti](../../../../../tools/discovery/netneighbor/user-guide/menu-tools.png)

| Voce | Descrizione |
|------|-------------|
| **Cronologia notifiche** | Visualizza le notifiche passate dei dispositivi online/offline |
| **Dispositivi nascosti** | Gestisce i dispositivi nascosti dalla vista principale |

#### Menu Aiuto

| Voce | Descrizione |
|------|-------------|
| **Informazioni su NetNeighbor** | Informazioni sulla versione e riconoscimenti |

### Vista icone

Due modalità di disposizione controllate da **Visualizza → Disponi**:

- **Non ordinati**: griglia piatta di tutte le tessere dei dispositivi
- **per Tipo / per Posizione**: i dispositivi sono raggruppati in sezioni comprimibili (facce clic sull'intestazione della sezione per comprimere/espandere)

### Vista elenco

![Finestra principale — vista elenco](../../../../../tools/discovery/netneighbor/main-list.png)

Tabella con colonne: **Nome · IP · Tipo · Posizione · Online**. Facce clic sull'intestazione di una colonna per ordinare.

---

## Apertura dei dispositivi

**Facce doppio clic** o clic destro → **Apri** avvia la connessione migliore per quel dispositivo.

Ordine di priorità: `HTTP → HTTPS → SMB → SSH → FTP → SFTP → Telnet`

Per ogni schema la risoluzione segue:
1. Comando **Override** (dalla scheda Opzioni del dispositivo) — sostituisce il valore predefinito rilevato automaticamente
2. Valore predefinito **rilevato** (URL pubblicizzato dal rilevamento)
3. Comando **Additional** (dalla scheda Opzioni del dispositivo) — viene aggiunto al sottomenu senza sostituire
4. **Comando personalizzato** (da **Visualizza → Preferenze… → Applicazioni**)
5. Nessuno — Apri è disabilitato

Quando un dispositivo ha **due o più** destinazioni di connessione, il clic destro mostra **Apri ▶** con un sottomenu
che le elenca tutte con le etichette (`HTTP`, `SSH (Admin)`, `HTTP (override)` ecc.).

---

## Menu del clic destro

![Menu contestuale del clic destro](../../../../../tools/discovery/netneighbor/context-menu.png)

| Azione | Descrizione |
|--------|-------------|
| **Apri** / **Apri ▶** | Avvia la connessione (destinazione singola o sottomenu) |
| **Esegui comando personalizzato** | Esegue il comando personalizzato impostato in **Preferenze → Applicazioni** (mostrato solo se è configurato un modello) |
| **Dettagli** | Apre la finestra di dialogo dei dettagli (schede Panoramica, Servizi, Dati del dispositivo) |
| **Opzioni** | Apre la finestra di dialogo dei dettagli direttamente sulla scheda Opzioni (icona, comandi di connessione) |
| **Monitora** / **Non seguire più** | Mantiene il dispositivo visibile quando è offline (tessera in grigio) / interrompe il monitoraggio |
| **Nascondi dispositivo** | Rimuove questo dispositivo dalla vista principale (recuperabile da **Strumenti → Dispositivi nascosti**) |
| **Rinomina** | Imposta un nome di visualizzazione personalizzato per questo dispositivo |
| **Elimina dispositivo** | Rimuove completamente questo dispositivo dalla cache, dalle icone e da tutte le preferenze. Il dispositivo sparirà immediatamente; se è ancora attivo sulla rete riapparirà alla prossima scansione di rilevamento con dati nuovi e completi. Utile per pulire voci incomplete o duplicate causate da scansioni interrotte. |
| **Posizione ▶** | Assegna un'etichetta di posizione (Automatica o elenco preimpostato) |
| **Tipo di dispositivo ▶** | Sostituisce il tipo di dispositivo rilevato automaticamente (Automatico o elenco preimpostato) |

---

## Finestra di dialogo dei dettagli del dispositivo

### Scheda Panoramica

![Dettagli del dispositivo — scheda Panoramica](../../../../../tools/discovery/netneighbor/user-guide/device-details.png)

Riepilogo dei campi rilevati: IP, nome, tipo, posizione, ultimo visto, servizi.

### Scheda Servizi

Record di servizio mDNS con campi TXT. Facendo clic destro su una riga TXT puoi usare un valore come:
- **Usa come nome amichevole**
- **Usa come Posizione**
- **Usa come Informazioni**

Contiene anche la tabella delle **regole di mappatura dei campi** (regole che mappano i record TXT sui campi del dispositivo).

### Scheda Dati del dispositivo

XML SSDP/UPnP grezzo ricevuto dal dispositivo. Un pulsante **Copia negli appunti** copia l'intero contenuto.

### Scheda Opzioni

![Dettagli del dispositivo — scheda Opzioni](../../../../../tools/discovery/netneighbor/user-guide/device-options.png)

**Origine dell'icona** — scegli tra:
- **Sistema**: usa l'icona di tipo inclusa nel pacchetto di icone attivo
- **Dal dispositivo**: usa l'icona recuperata dall'URL SSDP/mDNS del dispositivo (mostrata solo se disponibile)
- **Personalizzata**: apre il selettore di icone per scegliere dal pacchetto attivo o dai tuoi file PNG

![Selettore di icone](../../../../../tools/discovery/netneighbor/user-guide/icon-picker.png)

Il selettore di icone mostra tutte le icone del pacchetto attivo (con le icone integrate come alternativa per quelle mancanti). L'id selezionato viene memorizzato in modo indipendente dal pacchetto: se in seguito cambi pacchetto, viene applicata automaticamente la versione di quell'icona del nuovo pacchetto.

**Comandi di connessione** — override e comandi aggiuntivi per dispositivo:

| Colonna | Descrizione |
|--------|-------------|
| **Schema** | `http`, `https`, `smb`, `ftp`, `ssh`, `sftp`, `telnet` |
| **Comando** | Modello di comando (lascia vuoto per l'URL rilevato automaticamente) |
| **Porta** | Lascia vuoto o `0` per usare la porta predefinita dello schema |
| **Modalità** | **Override** — sostituisce il valore predefinito rilevato automaticamente. **Additional** — aggiunge una voce extra nel sottomenu Apri |
| **Etichetta** | Nome visualizzato nel sottomenu (ad es. `Admin`). Se vuoto, viene generato automaticamente |

Facce clic su **Aggiungi** per aggiungere una riga, **Elimina** per rimuovere la riga selezionata, **Applica** per salvare.

Segnaposto per i modelli di comando: `{url}  {ip}  {port}  {name}  {type}  {category}`

---

## Preferenze

Si apre con **Visualizza → Preferenze…** (`Ctrl+,`).

### Scheda Generale

![Preferenze — scheda Generale](../../../../../tools/discovery/netneighbor/preferences-general.png)

**Tema**

| Opzione | Descrizione |
|--------|-------------|
| **Chiaro** | Forza lo schema di colori chiaro |
| **Automatico** | Segue l'impostazione del sistema operativo/desktop |
| **Scuro** | Forza lo schema di colori scuro |

**Pacchetto di icone**

| Impostazione | Descrizione |
|---------|-------------|
| Menu a discesa del pacchetto | Seleziona il pacchetto di icone attivo per le icone dei tipi di dispositivo. La striscia scorrevole sottostante mostra un'anteprima di tutte le icone del pacchetto selezionato. |
| **Apri cartella…** | Apre `~/.config/netneighbor_icon_packs/` nel gestore dei file. L'elenco si aggiorna automaticamente al ritorno nella finestra di dialogo. |

I pacchetti installati dall'utente vanno in `~/.config/netneighbor_icon_packs/{pack_id}/` (una sottocartella per pacchetto).
Ogni cartella può contenere un `iconpack.json` facoltativo con i campi `name`, `owner`, `version`, `license`, `repository`.
I file delle icone vengono collocati in sottodirectory `{N}x{N}/` o piatte `{N}/` (sono supportate entrambe le convenzioni di denominazione).
Il pacchetto *NetNeighbor* integrato si trova in `assets/icons/netneighbor/` ed è sempre disponibile come alternativa.

**Sessione**

| Impostazione | Descrizione |
|---------|-------------|
| **Chiudi nell'area di notifica o nel pannello invece di uscire** | Nasconde la finestra invece di chiudere l'applicazione alla chiusura (richiede l'icona nell'area di notifica) |
| **Avvia ridotto a icona nell'area di notifica** | Si avvia nascosto nel pannello; apri dall'icona dell'area di notifica |
| **Avvia NetNeighbor all'accesso** | Aggiunge/rimuove una voce di avvio automatico della sessione (chiave Run del registro su Windows, LaunchAgent su macOS, `~/.config/autostart/` su Linux) |

**Manutenzione**

| Pulsante | Descrizione |
|--------|-------------|
| **Reimposta tutti i dati dell'applicazione…** | Elimina definitivamente tutte le impostazioni, le icone nella cache, i dati di rilevamento e i log (richiede conferma; dopo è consigliato riavviare) |

### Scheda Notifiche

| Opzione | Descrizione |
|--------|-------------|
| **Notifiche disattivate** | Nessuna notifica desktop |
| **Solo dispositivi monitorati** | Notifica solo per i dispositivi impostati su Monitora |
| **Tutti i dispositivi** | Notifica per ogni dispositivo che va online o che va offline |

### Scheda Posizioni

![Preimpostazioni di posizione](../../../../../tools/discovery/netneighbor/user-guide/location-presets.png)

Gestisce l'elenco delle etichette di posizione disponibili nel menu **Posizione** del clic destro.

| Pulsante | Azione |
|--------|--------|
| **Aggiungi** | Crea una nuova etichetta di posizione |
| **Rinomina** | Modifica l'etichetta selezionata |
| **Rimuovi** | Elimina l'etichetta selezionata |
| **Cancella tutto** | Rimuove tutte le preimpostazioni di posizione |

Casella di controllo: **Aggiungi automaticamente a questo elenco le posizioni rilevate sulla rete**

Le etichette sono memorizzate in `~/.config/netneighbor/ui_prefs.json`.

### Scheda Tipi

![Preimpostazioni di tipo](../../../../../tools/discovery/netneighbor/user-guide/type-presets.png)

Gestisce l'elenco dei tipi di dispositivo disponibili nel menu **Tipo di dispositivo** del clic destro.
Ogni voce ha un'**Etichetta** (nome visualizzato) e un **ID tipo** (slug interno usato per la ricerca dell'icona).

| Pulsante | Azione |
|--------|--------|
| **Aggiungi** | Crea una nuova voce di tipo |
| **Modifica** | Modifica la voce selezionata |
| **Rimuovi** | Elimina la voce selezionata |
| **Ripristina predefiniti** | Reimposta i tipi di dispositivo integrati |

### Scheda Applicazioni

![Applicazioni esterne](../../../../../tools/discovery/netneighbor/user-guide/external-applications.png)

Sostituisce il comando usato per aprire i dispositivi **per schema** (HTTP, HTTPS, SMB, FTP, SSH, Telnet, SFTP).
Lascia vuoto un campo per usare il valore predefinito del sistema (`xdg-open` per HTTP/HTTPS, gestore dei file per SMB/FTP/SFTP, terminale per SSH/Telnet).

Su **Windows** i valori predefiniti usano pseudo-schemi `local*://` — `localhttp://{ip}`, `localhttps://{ip}`, `localftp://{ip}`, `localsftp://{ip}` e `localsmb://{ip}`. Vengono aperti direttamente tramite Windows invece che con un comando `cmd.exe`, quindi **non lampeggia alcuna finestra di console effimera** all'apertura di un dispositivo. Rispettano comunque i segnaposto `{ip}`/`{port}`, così puoi sovrascrivere la porta, ad es. `localhttp://{ip}:{port}` o `localhttps://{ip}:8443`.

- `localhttp://` / `localhttps://` aprono il browser predefinito (`ShellExecute`).
- `localsmb://` usa la finestra di dialogo nativa di Windows per le credenziali (WNetAddConnection2) prima di aprire la condivisione in Explorer.
- `localftp://` / `localsftp://` aprono in **Explorer** di Windows (i browser non supportano più FTP). Il client FTP di Explorer si connette prima di mostrare la finestra, quindi possono servire alcuni secondi; per trasferimenti più rapidi sostituisci il modello con un client dedicato, ad es. `"C:\Program Files (x86)\WinSCP\WinSCP.exe" ftp://{ip}` o FileZilla.

Sostituiscine uno con un comando personalizzato se preferisci un client diverso.

**Reimposta** ripristina il valore predefinito integrato per quello schema.

**Personalizzato** in fondo imposta il comando eseguito da **clic destro → Esegui comando personalizzato** —
utile per scansioni di porte, launcher di terminali ecc.

Segnaposto: `{url}`, `{ip}`, `{port}`, `{name}`, `{type}`, `{category}`

---

## Area di notifica

![Menu dell'area di notifica](../../../../../tools/discovery/netneighbor/tray-menu.png)

Quando l'icona nell'area di notifica è attiva, la finestra può essere mostrata/nascondata dall'area di notifica.

| Azione nell'area di notifica | Descrizione |
|-------------|-------------|
| **Clic sinistro** sull'icona | Alterna la visibilità della finestra |
| **Mostra finestra** | Porta la finestra principale in primo piano |
| **Nascondi finestra** | Manda la finestra principale nell'area di notifica |
| **Esci** | Chiude l'applicazione |

---

## Il rilevamento automatico è euristico

I nomi e i tipi dei dispositivi sono dedotti da SSDP, mDNS e dai dati nella cache. Sono risultati indicativi e
potrebbero non corrispondere a ogni dispositivo o revisione del firmware.

Correzioni:

1. **Override per dispositivo**: facce clic destro su una tessera di dispositivo → **Rinomina**, **Tipo di dispositivo**, **Posizione** o **Opzioni** (icona + comandi di connessione).
2. **Regole aggiuntive dell'utente**: file JSON in `~/.config/netneighbor/` estendono la corrispondenza mDNS e SSDP
(vedi [`COMMUNITY_OVERRIDES.md`](https://github.com/luc-github/NetNeighbor/blob/2.X/docs/contributing/COMMUNITY_OVERRIDES.md)).

---

## Risoluzione dei problemi

**Il dispositivo non appare:**
- Verifica che il dispositivo si trovi sullo stesso segmento della rete locale
- Consenti UDP 1900 (multicast SSDP) nel firewall locale
- Attendi qualche secondo dopo l'avvio; usa **Visualizza → Ricarica rilevamento**

**Il dispositivo appare/scompare:**
- SSDP `byebye` provoca l'offline immediato; offline basato su timeout se gli annunci cessano
- Un dispositivo scollegato o spento viene rilevato entro ~3 minuti da un controllo di raggiungibilità in background (ping ICMP), anche se non ha inviato alcun messaggio di arrivederci
- Una volta offline, un dispositivo **monitorato** resta visibile in grigio; un dispositivo non monitorato viene rimosso dall'elenco. Un dispositivo che torna (ad es. si riattiva dal sonno) riappare automaticamente alla successiva scansione di discovery o dopo **View → Reload discovery**
- Dopo **Reload discovery**, i dispositivi che non rispondono più vengono eliminati entro ~15 secondi invece di attendere il timeout completo

**Il dispositivo è nell'elenco ma la sua icona non si carica, Open non funziona oppure continua ad andare offline e tornare online:**
- NetNeighbor vede il dispositivo tramite gli annunci multicast (mDNS/SSDP), ma il download dell'icona,
  Open e i controlli di raggiungibilità richiedono una connessione diretta al dispositivo
- Una VPN o un firewall in esecuzione **sul dispositivo stesso** (ad es. un'app VPN su una smart TV) può bloccare
  queste connessioni locali mentre gli annunci continuano ad arrivare. Il dispositivo appare, non supera
  il controllo di raggiungibilità, scompare e riappare al suo prossimo annuncio
- Un dispositivo di questo tipo può continuare ad annunciarsi anche in standby, mentre lo stesso modello
  senza VPN resta silenzioso quando viene spento
- Disconnetti la VPN oppure consenti l'accesso alla rete locale nelle sue impostazioni, poi usa
  **View → Reload discovery**
- Per verificare, apri in un browser del tuo computer l'URL dell'icona mostrato in Details: se lì non
  si carica nemmeno, il blocco è sul lato del dispositivo o della rete

**Open è disabilitato:**
- Non è stata trovata una destinazione di connessione; controlla l'IP/i servizi del dispositivo in Details
- Aggiungi un comando manualmente nella scheda Options del dispositivo

**I nomi NetBIOS non vengono mostrati:**
- Installa `samba-common-bin` (`sudo apt install samba-common-bin`)

**Nessuna icona nella barra di sistema:**
- Su Linux, il supporto per il tray richiede un system tray (la maggior parte degli ambienti desktop ne include uno)

**Icone errate dopo un aggiornamento del firmware di un dispositivo:**
- Apri **View → Preferences… → General → Reset all application data…** per cancellare la cache delle icone,
  oppure elimina `~/.cache/netneighbor/remote_icon_index.json` e riavvia
