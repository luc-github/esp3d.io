---
title: "Configurazione HTTPS / TLS — certificato autofirmato"
---

> Si applica a: build ESP32-S3 + PSRAM con `HTTPS_SERVICE=ON`
> Ultimo aggiornamento: 2026-04-16

---

## Panoramica

Quando `HTTPS_SERVICE=ON` è attivo, il servizio HTTP cerca un certificato e una chiave privata
su LittleFS all'avvio:

```
/fs/cert/server.crt   ← PEM certificate (self-signed, or CA-signed)
/fs/cert/server.key   ← PEM private key (unencrypted)
```

- **File trovati** → il server si avvia in modalità HTTPS. Gli endpoint WebSocket (`/ws`,
  `/wsdata`) diventano automaticamente `wss://`: nessuna configurazione aggiuntiva necessaria.
- **File assenti** → il server passa a HTTP semplice, così puoi caricare il certificato
  tramite WebDAV o il file manager della WebUI, poi riavviare.

---

## Prerequisiti

Installa **OpenSSL** (qualsiasi piattaforma):

| Piattaforma | Installazione |
|----------|---------|
| Windows | [Win64 OpenSSL](https://slproweb.com/products/Win32OpenSSL.html) oppure `winget install ShiningLight.OpenSSL` |
| macOS | `brew install openssl` (presente già sulla maggior parte dei sistemi) |
| Linux | `sudo apt install openssl` |

Verifica: `openssl version` → dovrebbe stampare `OpenSSL 3.x.x …`

---

## Passaggio 1 — Genera la chiave privata

```bash
openssl genrsa -out server.key 2048
```

- RSA 2048 bit — compatibile con tutti i browser e con i valori predefiniti di mbedTLS in ESP-IDF.
- La chiave è **non cifrata** (nessuna passphrase `-aes256`). mbedTLS su ESP32
  non può chiedere una passphrase a runtime.

**Alternativa ECDSA** (handshake più piccolo e veloce, risparmia ~4 KB di memoria crittografica temporanea):

```bash
openssl ecparam -name prime256v1 -genkey -noout -out server.key
```

---

## Passaggio 2 — Genera il certificato autofirmato

```bash
openssl req -new -x509 \
  -key server.key \
  -out server.crt \
  -days 3650 \
  -subj "/CN=esp32pendant" \
  -addext "subjectAltName=IP:192.168.1.x,DNS:esp32pendant.local"
```

Sostituisci `192.168.1.x` con l'IP statico della pulsantiera (o l'IP che ottiene di solito
dal router) e `esp32pendant.local` con il suo nome host mDNS.

`-days 3650` = 10 anni. I browser avvisano alla scadenza ma non rifiutano la connessione
(l'utente fa clic su "Accept risk" una volta per browser).

### Cosa inserire in `-subj` e `subjectAltName`

| Campo | Valore | Perché |
|-------|-------|-----|
| `CN` | qualsiasi etichetta (ad es. `esp32pendant`) | Visualizzata nella finestra del certificato del browser |
| `IP:…` | IP LAN della pulsantiera | Chrome/Firefox richiedono il SAN per l'accesso tramite IP |
| `DNS:…` | nome mDNS della pulsantiera | Consente `https://esp32pendant.local/` |

Se non conosci in anticipo l'IP, ometti `IP:` e usa solo il nome DNS,
oppure usa un wildcard: `DNS:*.local` (accettato dalla maggior parte dei browser in LAN).

### Comando rapido in una riga (senza SAN — solo per test)

```bash
openssl req -new -x509 -key server.key -out server.crt -days 3650 \
  -subj "/CN=esp32pendant"
```

Senza SAN i browser mostreranno un avviso, ma la connessione resta cifrata.

---

## Passaggio 3 — Verifica i file

```bash
# Check the certificate
openssl x509 -in server.crt -noout -text | grep -E "Subject|Not After|Alt"

# Check the key matches the certificate
openssl x509 -noout -modulus -in server.crt | openssl md5
openssl rsa  -noout -modulus -in server.key | openssl md5
# Both lines must print the same MD5 hash.
# For ECDSA keys use: openssl ec -noout -pubout -in server.key | openssl md5
```

Output atteso (esempio RSA):

```
        Subject: CN=esp32pendant
        Not After : Apr 15 2036 ...
            IP Address:192.168.1.42, DNS:esp32pendant.local
(stdin)= a3f2c1...   ← same on both lines
(stdin)= a3f2c1...
```

---

## Passaggio 4 — Carica i file nella pulsantiera

La pulsantiera deve essere in esecuzione (HTTPS_SERVICE=ON, nessun certificato ancora → fallback HTTP).

### Opzione A — WebDAV (consigliata)

Monta la condivisione WebDAV della pulsantiera nel tuo file manager o con `cadaver` / WinSCP:

```
http://<pendant-ip>/webdav/
```

Crea la directory `/cert/` e carica entrambi i file:

```
/cert/server.crt
/cert/server.key
```

### Opzione B — file manager della WebUI

Apri `http://<pendant-ip>/` in un browser, vai alla sezione **Files**,
crea la directory `/cert/` e carica prima `server.crt` poi `server.key`.

### Opzione C — curl

```bash
# Create /cert/ directory first (WebDAV MKCOL)
curl -X MKCOL http://<pendant-ip>/webdav/cert/

# Upload certificate
curl -T server.crt http://<pendant-ip>/webdav/cert/server.crt

# Upload private key
curl -T server.key http://<pendant-ip>/webdav/cert/server.key
```

---

## Passaggio 5 — Riavvia

Dopo il caricamento, riavvia la pulsantiera (ciclo di alimentazione o comando `[ESP444]`).

All'avvio successivo il servizio HTTP:
1. Legge `/fs/cert/server.crt` e `/fs/cert/server.key` nei buffer della PSRAM.
2. Chiama `httpd_ssl_start()` — il server funziona su `https://<ip>:<port>/`.
3. Log: `TLS cert loaded: cert=NNN B  key=NNN B`

Il log di avvio dovrebbe mostrare:

```
I: Starting HTTPS server on port: '80'
I: TLS cert loaded: cert=1423 B  key=1702 B
```

(La porta 80 è l'impostazione predefinita della porta HTTP; HTTPS può funzionare su qualsiasi porta.)

---

## Fiducia del browser

I browser non si fidano dei certificati autofirmati per impostazione predefinita.
Opzioni per l'uso in LAN:

### Fidarsi del certificato in modo permanente (consigliato per l'uso quotidiano)

Importa `server.crt` nell'archivio dei certificati attendibili del browser o del sistema operativo:

| Piattaforma | Passi |
|----------|-------|
| **Windows** | Fai doppio clic su `server.crt` → Installa → **Local Machine** → **Trusted Root Certification Authorities** |
| **macOS** | `sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain server.crt` |
| **Linux (Chrome/Chromium)** | Impostazioni → Privacy → Gestisci certificati → Autorità → Importa |
| **Firefox** | `about:config` → `security.enterprise_roots.enabled = true`, poi importa nell'archivio del sistema operativo (sopra) |
| **Android** | Impostazioni → Sicurezza → Installa certificato → Certificato CA |

### Eccezione una tantum

Vai su `https://<pendant-ip>/`, fai clic su **Advanced** → **Proceed anyway**.
L'eccezione persiste per profilo del browser. Sufficiente per accessi occasionali.

### Avviso "Not secure" e compressione Brotli

Anche quando il browser mostra il lucchetto **"Not secure"** (certificato autofirmato
non attendibile), la connessione resta **HTTPS cifrata**. Due conseguenze pratiche:

| Funzionalità | Comportamento |
|---------|-----------|
| **Brotli** (`index.html.br`) | Servito correttamente — il browser invia `Accept-Encoding: br` su qualsiasi connessione HTTPS, attendibile o meno. |
| **Aggiornamento HSTS / CSP** | Applicato — gli header `upgrade-insecure-requests` e `Strict-Transport-Security` vengono inviati indipendentemente dalla fiducia nel certificato. |
| **WebSocket (`wss://`)** | Funziona — la stessa sessione TLS copre gli aggiornamenti WebSocket. |

L'etichetta "not secure" significa che il browser non può **verificare l'identità del server**
(nessuna catena CA attendibile). **Non** significa che i dati non sono cifrati.

Per servire Brotli serve:
- `HTTPS_SERVICE=ON` nella build
- Un file `.br` presente su LittleFS accanto al corrispondente `.gz` oppure al suo posto
  (ad es. `/fs/index.html.br`)
- Il server in esecuzione in modalità HTTPS (certificato + chiave presenti all'avvio)

In fallback HTTP semplice (senza certificato), il server servirà il `.gz` o il file originale;
i file `.br` sul filesystem vengono ignorati.

---

## Rinnovo o sostituzione del certificato

1. Genera una nuova coppia `server.crt` / `server.key` (passaggi 1–2).
2. Caricala tramite WebDAV o WebUI (la pulsantiera funziona in fallback HTTP se il vecchio
   certificato è stato eliminato, oppure in HTTPS se il vecchio certificato è ancora valido).
3. Riavvia.

Per forzare il fallback HTTP (ad es. per sostituire il certificato via HTTP dopo la scadenza):
- Elimina `/fs/cert/server.crt` **o** `/fs/cert/server.key` dal file manager
  della WebUI.
- Riavvia → la pulsantiera si avvia in modalità fallback HTTP.
- Carica la nuova coppia e riavvia di nuovo.

---

## Risoluzione dei problemi

| Sintomo | Causa | Soluzione |
|---------|-------|-----|
| Dopo il caricamento del certificato la pulsantiera si avvia in HTTP | File mancante o percorso errato | Controlla i percorsi esatti in WebUI: `/cert/server.crt` e `/cert/server.key` (senza `/fs/` iniziale); LittleFS aggiunge internamente il prefisso `/fs` |
| Log di avvio: `No TLS cert/key at /fs/cert/server.crt` | File non trovati su LittleFS | Carica di nuovo e verifica con l'elenco dei file della WebUI |
| Log di avvio: `Failed to allocate cert/key buffers` | PSRAM non inizializzata | Controlla `CONFIG_SPIRAM=y` in sdkconfig |
| Browser: `ERR_CERT_COMMON_NAME_INVALID` | SAN mancante o IP/DNS errato | Rigenera il certificato con il `subjectAltName` corretto |
| Browser: `ERR_CERT_AUTHORITY_INVALID` | Certificato autofirmato non attendibile | Importa il certificato nell'archivio attendibile del sistema operativo/browser (vedi sopra) |
| `openssl … modulus`: MD5 non corrispondente | La chiave non corrisponde al certificato | Rigenera entrambi i file insieme |
| Il caricamento WebDAV fallisce con 401 | Autenticazione abilitata | Fornisci le credenziali: `curl -u admin:password -T …` |

---

## Note sulla sicurezza

- La chiave privata (`server.key`) consente di decifrare tutto il traffico TLS.
  Conservala in modo riservato: non condividerla fuori dalla tua LAN.
- LittleFS sulla memoria flash non è cifrata. Su una pulsantiera in LAN questo è accettabile:
  l'accesso fisico alla scheda garantisce già l'accesso completo alla flash.
- Per un livello di sicurezza superiore, usa un certificato firmato da una CA (ad es. Let's Encrypt con
  una DNS challenge locale) e imposta un periodo di validità breve.
- Non riutilizzare la stessa chiave su più dispositivi.

---

---

## Client WebSocket CNC su `wss://` (fase 2)

Quando il controller CNC (FluidNC, grblHAL…) ha TLS abilitato sul suo endpoint
WebSocket, aggiungi il prefisso `wss://` all'indirizzo del CNC nelle impostazioni della pulsantiera.

### Come abilitarlo

Nella WebUI della pulsantiera o con il comando `[ESP410]`, imposta il campo **indirizzo del server CNC** su:

```
wss://192.168.1.42
```

invece del valore semplice:

```
192.168.1.42
```

La pulsantiera rileva il prefisso `wss://` all'avvio, lo rimuove e abilita TLS
sulla connessione in uscita `esp_websocket_client`. Anche il prefisso `ws://` è
accettato (WebSocket semplice esplicito). Qualsiasi valore senza prefisso usa `ws://` come predefinito.

### Criteri di verifica TLS per il collegamento CNC

Il certificato del lato CNC **non viene verificato** (nessun controllo del certificato CA,
`skip_cert_common_name_check = true`). Questo è intenzionale per l'uso in LAN:

- Il controller CNC ha tipicamente un certificato autofirmato senza una CA corrispondente.
- L'obiettivo è la **cifratura del traffico CNC**, non l'autenticazione reciproca.
- Per configurazioni più rigorose, incorpora il certificato CA del controller CNC e imposta
  `cfg.cert_pem` in `esp3d_websocket_client.cpp`.

### Indipendente da `HTTPS_SERVICE`

Il client CNC `wss://` funziona indipendentemente dal fatto che il server HTTP
della pulsantiera funzioni in HTTPS o in HTTP semplice. I due contesti TLS sono completamente separati.

---

## Vedi anche

- [features.md §9.1](features-matrix.md) — analisi dell'uso della memoria HTTPS e requisiti di PSRAM
- [feature_resource_matrix.md](feature-resource-matrix.md) — coesistenza WiFi / HTTPS
- [esp32_memory_constraints.md §9](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — regole di allocazione della PSRAM
- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) — strumenti per il test WebSocket
