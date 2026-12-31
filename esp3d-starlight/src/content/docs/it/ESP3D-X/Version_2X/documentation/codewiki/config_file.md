---
title: "Modulo Config File"
---

# Modulo Config File

## Panoramica

Il modulo **Config File** (`ESP3DConfigFile`) è un parser leggero in stile INI per leggere e, opzionalmente, revocare i file di configurazione memorizzati in qualsiasi filesystem esposto da [`ESP3DGlobalFileSystem`](filesystem.md). Funziona interamente su buffer di stack di dimensione fissa, il che lo rende sicuro nei vincoli di memoria di questo firmware per pulsantiera basato su ESP32.

Il modulo serve due casi d'uso distinti:

| Caso d'uso | Costruttore | Chiamata `processFile()` |
|---|---|---|
| **Scansione completa con callback** | Fornire un `processingFunction_t` | `processFile()` — visita ogni terna `(section, key, value)` |
| **Ricerca di una singola chiave** | Nessuna callback (`fn = nullptr`) | `processFile(section, key, buf, size)` — si ferma alla prima corrispondenza |

Dopo l'elaborazione, `revokeFile()` può sostituire in modo atomico il file originale con una copia sanificata che oscura le chiavi protette designate, quindi elimina l'originale. Questo impedisce che le credenziali vengano riapplicate ai boot successivi.

---

## File

| File | Ruolo |
|---|---|
| `main/modules/config_file/esp3d_config_file.h` | Dichiarazione della classe, typedef `processingFunction_t` |
| `main/modules/config_file/esp3d_config_file.cpp` | Implementazione |

---

## Dipendenze

| Dipendenza | Scopo |
|---|---|
| [`ESP3DGlobalFileSystem`](filesystem.md) (`globalFs`) | Apertura / chiusura / lettura / scrittura / rinomina / rimozione / esistenza dei file |
| `esp3d_log` | Registrazione a livello di errore in caso di errori di parsing e I/O |

---

## Formato INI

```ini
; This is a comment
# This is also a comment

[section_name]
KEY=value
Another Key = spaced value
```

**Regole applicate dal parser:**

- Le righe che iniziano con `;` o `#` (dopo il trimming) vengono saltate silenziosamente.
- Un'intestazione di sezione è una riga il cui primo carattere non-spazio è `[` e il cui ultimo carattere non-spazio è `]`.
- Una coppia chiave/valore richiede che `=` appaia da qualche parte tra la posizione 1 e `len-2` (cioè, sia la chiave sia il valore devono essere non vuoti — un semplice `KEY=` non è accettato).
- Gli spazi bianchi iniziali e finali vengono rimossi da sezioni, chiavi e valori.
- Le righe che superano `LINE_MAX_SIZE` (255) vengono troncate rigidamente; i campi sezione/chiave/valore sono limitati singolarmente (vedi [Limiti](#limiti)).
- Una coppia chiave/valore è valida solo quando è stata vista prima almeno un'intestazione di sezione; le righe `KEY=value` orfane prima della prima `[section]` vengono ignorate.

---

## API

### Tipo: `processingFunction_t`

```cpp
typedef std::function<bool(const char*, const char*, const char*)> processingFunction_t;
```

Firma della callback: `(section, key, value) → bool`. Restituisci `false` per segnalare un errore di elaborazione; il parser lo registra ma continua fino alla fine del file. Il valore di ritorno finale di `processFile()` riflette eventuali ritorni `false` dalla callback.

---

### Costruttore

```cpp
ESP3DConfigFile(const char* path,
                processingFunction_t fn = nullptr,
                const char* scrambledpath = nullptr,
                const char** protectedkeys = nullptr);
```

| Parametro | Descrizione |
|---|---|
| `path` | Percorso del filesystem del file INI da leggere. |
| `fn` | Callback invocata per ogni coppia chiave/valore. Passa `nullptr` per la modalità di ricerca di una singola chiave. |
| `scrambledpath` | Percorso di destinazione usato da `revokeFile()`. Necessario solo se è richiesta la revoca. |
| `protectedkeys` | Array terminato da `nullptr` di nomi di chiavi i cui valori vengono sostituiti con `********` nel file revocato. Ignorato se `scrambledpath` è `nullptr`. |

---

### `processFile()`

```cpp
bool processFile(const char* section_request = nullptr,
                 const char* key_request    = nullptr,
                 char*       value_found    = nullptr,
                 size_t      max_size       = 0);
```

Apre il file, lo analizza riga per riga e distribuisce come segue:

- **Modalità callback** (`_pfunction` impostato): invoca la callback per ogni terna `(section, key, value)` valida. Restituisce `false` se il file non può essere aperto o se qualsiasi invocazione della callback ha restituito `false`.
- **Modalità di ricerca** (nessuna callback): scansiona finché `section_request` e `key_request` corrispondono entrambi, copia il valore in `value_found` (terminato da NUL, limitato a `max_size`), quindi si ferma anticipatamente. Restituisce `false` solo se il file non può essere aperto.

Nella modalità di ricerca, un risultato "non trovato" restituisce `true` con `value_found` non modificato — chi chiama deve inizializzarlo con un valore predefinito prima di chiamare.

---

### `revokeFile()`

```cpp
bool revokeFile();
```

Richiede che `scrambledpath` sia stato fornito durante la costruzione. Passi:

1. Se `scrambledpath` esiste già, rinominalo in `scrambledpath1`, `scrambledpath2`, … finché non viene trovato un nome libero.
2. Apri `scrambledpath` in scrittura e `path` in lettura.
3. Copia ogni riga non vuota. Se la chiave della riga corrisponde a una qualsiasi voce in `protectedkeys` (senza distinzione tra maiuscole e minuscole), scrivi `KEY=********` invece del valore originale.
4. Chiudi entrambi i file, quindi **elimina l'originale `path`**.

Restituisce `false` e lascia `path` intatto se un passaggio qualsiasi fallisce.

**Corrispondenza delle chiavi protette** viene eseguita da `isScrambleKey()`: la stringa della chiave candidata deve corrispondere all'inizio della riga grezza (senza distinzione tra maiuscole e minuscole), seguita da spazi opzionali e poi `=`. Ciò significa che `AP_Password = secret` viene correttamente corrisponduto dalla voce di chiave protetta `"AP_Password"`.

---

### Helper di ispezione delle righe

Questi sono `public` ma destinati a fungere da helper interni usati da `processFile()` e `revokeFile()`. Operano in-place sul buffer fornito.

| Metodo | Firma | Descrizione |
|---|---|---|
| `trimSpaces` | `char* trimSpaces(char* line, uint8_t maxsize=0)` | Rimuove gli spazi bianchi iniziali/finali; se `maxsize > 0`, tronca a quella lunghezza. Restituisce un puntatore dentro `line` (non una copia). |
| `isComment` | `bool isComment(char* line)` | Restituisce `true` se il primo carattere è `;` o `#`. |
| `isSection` | `bool isSection(char* line)` | Restituisce `true` se la riga inizia con `[` e finisce con `]`. |
| `isValue` | `bool isValue(char* line)` | Restituisce `true` se `=` appare in una posizione diversa dalla prima o dall'ultima (richiesta lunghezza ≥ 3). |
| `getSectionName` | `char* getSectionName(char* line)` | Rimuove `[` e `]` da `line` in-place; restituisce un puntatore interno ripulito. |
| `getKeyName` | `char* getKeyName(char* line)` | Sostituisce il primo `=` con `\0`; restituisce la chiave ripulita. Modifica `line`. |
| `getValue` | `char* getValue(char* line)` | Restituisce la sottostringa ripulita dopo il `\0` inserito da `getKeyName()`. Deve essere chiamata sullo stesso buffer, dopo `getKeyName()`. |

> **Attenzione:** `getSectionName`, `getKeyName` e `getValue` modificano il buffer del loro argomento. Devono essere chiamate solo sulla copia di lavoro all'interno di `processFile()` / `revokeFile()`.

---

## Limiti

| Costante | Valore | Si applica a |
|---|---|---|
| `LINE_MAX_SIZE` | 255 | Lunghezza della riga grezza (byte, escluso `\0`) |
| `SECTION_MAX_SIZE` | 30 | Nome della sezione dopo il trimming |
| `KEY_MAX_SIZE` | 30 | Nome della chiave dopo il trimming |
| `VALUE_MAX_SIZE` | 128 | Stringa del valore dopo il trimming |

Tutti i buffer interni sono allocati sullo stack. Non avviene alcuna allocazione dinamica durante il parsing.

---

## Chiamanti noti

### Servizio di aggiornamento (`ESP3DUpdateService`)

```cpp
// main/modules/update/esp3d_update_service.cpp
ESP3DConfigFile updateConfiguration(
    ESP3D_SD_FS_HEADER ESP3D_CONFIG_FILE,          // e.g. /sd/esp3dcnf.ini
    ESP3DUpdateService::processingFileFunction,
    ESP3D_SD_FS_HEADER ESP3D_CONFIG_FILE_OK,       // e.g. /sd/esp3dcnf.ok
    ESP3DProtectedKeys);                            // nullptr-terminated

updateConfiguration.processFile();   // applies all settings to NVS
updateConfiguration.revokeFile();    // deletes .ini, writes .ok with secrets masked
```

`ESP3DProtectedKeys` è definito in `esp3d_update_service.cpp`:

```cpp
const char* ESP3DProtectedKeys[] = {
    "NOTIF_TOKEN1", "NOTIF_TOKEN2",
    "AP_Password",
    /* ... */
    nullptr
};
```

Vedi [Servizio di aggiornamento](update_service.md) per l'elenco completo e le impostazioni che applica.

---

### Servizio di traduzione (`ESP3DTranslationService`)

```cpp
// main/modules/translations/esp3d_translation_service.cpp
ESP3DConfigFile pack(fullPath.c_str(), lngPackIniCallback);
pack.processFile();   // callback mode — no revocation
```

I file `.lng` dei pacchetti linguistici usano lo stesso formato INI. Vedi [Traduzioni](translations.md).

---

### Parser del tema dell'interfaccia web (`UIManager`)

```cpp
// main/display/esp3d_ui.cpp
ESP3DConfigFile themeFile(ESP3D_SD_FS_HEADER "/esp3dtheme.ini", s_parseThemeIniEntry);
themeFile.processFile();   // callback mode — no revocation
```

File di personalizzazione del tema caricati da SD all'avvio. Vedi [Core dell'interfaccia web](ui_core.md).

---

### Gestore delle macro

```cpp
// main/display/cnc/screens/macro_manager.cpp
ESP3DConfigFile configFile(MACRO_FILE_PATH, processMacroEntry);
configFile.processFile();   // callback mode — no revocation
```

Liste di macro memorizzate nel filesystem flash interno.

---

## Pattern di utilizzo

### Scansione completa con callback

```cpp
bool myCallback(const char* section, const char* key, const char* value) {
    // process each entry
    return true;  // return false to signal an error (parsing continues)
}

ESP3DConfigFile cfg("/sdcard/settings.ini", myCallback);
if (!cfg.processFile()) {
    // file open failure, or at least one callback returned false
}
```

### Ricerca di una singola chiave

```cpp
char value[32] = "default";
ESP3DConfigFile cfg("/sdcard/settings.ini");  // no callback
cfg.processFile("network", "ssid", value, sizeof(value));
// value holds the matched string, or "default" if not found
```

### Elaborazione e revoca

```cpp
static const char* protected_keys[] = { "password", nullptr };

ESP3DConfigFile cfg(
    "/sdcard/esp3dcnf.ini",
    myCallback,
    "/sdcard/esp3dcnf.ok",
    protected_keys);

cfg.processFile();  // apply settings
cfg.revokeFile();   // delete .ini, write .ok with password=********
```

---

## Note di progettazione

- La classe è `final` — non destinata a fungere da classe base.
- Il blocco `extern "C"` nell'header consente di includere l'header da unità di traduzione C anche se `ESP3DConfigFile` è una classe C++.
- `getValue()` dipende dal `\0` scritto nel buffer da `getKeyName()`. Le due chiamate sono sempre accoppiate all'interno di `processFile()` / `revokeFile()` sullo stesso array locale `line[]`. Chiamare `getValue()` su un buffer non modificato è un comportamento indefinito.
- La callback non trasporta alcun puntatore a dati dell'utente. Chi chiama che ha bisogno di stato (ad es. il parser del tema dell'interfaccia web, il servizio di traduzione) lo memorizza in un puntatore a livello di modulo, impostato prima di `processFile()` e azzerato dopo.
