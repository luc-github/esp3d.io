---
title: "Guida allo scripting Lua"
---

> Funzionalità disponibile quando il firmware è compilato con `LUA_INTERPRETER_SERVICE=ON`

---

## Che cos'è lo scripting Lua?

La pulsantiera può eseguire script Lua 5.4 memorizzati nel suo filesystem flash o sulla scheda SD. Gli script possono:

- Inviare comandi GCode o ESP3D alla macchina CNC (`print`)
- Leggere le risposte dalla macchina (`available`, `readData`)
- Controllare i pin GPIO (rilevamento pulsanti, LED, relè)
- Attendere, eseguire cicli e reagire agli eventi hardware

Gli script vengono eseguiti in un task in background: **non bloccano** l'interfaccia della pulsantiera né la comunicazione.

---

## Attivazione della funzionalità

In `CMakeLists.txt`:

```cmake
OPTION(LUA_INTERPRETER_SERVICE "Lua 5.4 interpreter service" ON)
```

Oppure tramite il build manager per la variante `8mb_wifi_fluidnc` (già abilitata per impostazione predefinita).

Controlla l'output di `[ESP420]`: cerca la riga `lua:`.

---

## Posizione e denominazione degli script

| Percorso | Filesystem |
|------|------------|
| `/fs/script.lua` | Flash (LittleFS) |
| `/sd/script.lua` | Scheda SD |

Carica gli script nella flash usando il file manager della WebUI o WebDAV. Gli script SD possono essere scritti direttamente sulla scheda.

**Limite di dimensione:** 2 048 byte per file di script.

---

## Esecuzione di uno script

Invia il comando da qualsiasi client connesso (terminale seriale, console WebUI, macro):

```
[ESP300]/fs/myscript.lua
```

Può essere eseguito **un solo script alla volta**. Avviarne uno secondo mentre uno è attivo restituisce un errore.

---

## Controllo di uno script in esecuzione

```
[ESP301]                  → query current status
[ESP301]action=PAUSE      → pause at the next safe point
[ESP301]action=RESUME     → resume from pause
[ESP301]action=ABORT      → stop immediately
```

**Risposta di stato (testo semplice):**
```
Status: running Script: /fs/myscript.lua Duration: 00:01:23
Status: paused  Script: /fs/myscript.lua Duration: 00:00:45
Status: idle
Status: error   Error: attempt to call nil value
```

**Risposta di stato (JSON):**
```
[ESP301]json
{"status":"running","script":"/fs/myscript.lua","duration":"00:01:23"}
{"status":"idle"}
{"status":"error","error":"attempt to call nil value"}
```

---

## Avvio automatico

Per eseguire automaticamente uno script a ogni avvio, definiscilo in `customizations/lua/customizations.h`:

```c
#define ESP3D_LUA_AUTOSTART_SCRIPT "/fs/init.lua"
```

Lo script viene avviato dopo l'inizializzazione dell'interprete. Non blocca la sequenza di avvio.

---

## Riferimento dell'API Lua

### `print(str)`

Invia una stringa come comando alla macchina CNC (come se la digitassi sulla porta seriale).

```lua
print("G0 X0 Y0\n")       -- move to origin
print("[ESP444]\n")        -- restart ESP3D
```

Concludi sempre la stringa con `\n`: la CNC attende un newline per elaborare il comando.

---

### `available() → int`

Restituisce il numero di messaggi di risposta della CNC in attesa di lettura.

```lua
if available() > 0 then
    local msg = readData()
end
```

---

### `readData() → string | nil`

Legge il successivo messaggio di risposta della CNC. Restituisce `nil` se la coda è vuota.

```lua
local response = readData()
if response then
    print("echo:" .. response .. "\n")
end
```

**Nota:** i messaggi in ingresso vengono troncati a 128 byte.

---

### `delay(ms)`

Mette in pausa lo script per `ms` millisecondi. Controlla lo stato di pausa/annullamento durante l'attesa: è sicuro da usare nei cicli.

```lua
delay(500)   -- wait 500 ms
```

---

### `yield()`

Cede il controllo allo scheduler FreeRTOS. Chiamalo nei cicli stretti che non vanno in sleep, per impedire l'attivazione del watchdog.

```lua
while true do
    -- do something fast
    yield()
end
```

---

### `millis() → int`

Restituisce i millisecondi trascorsi dall'avvio.

```lua
local start = millis()
while millis() - start < 5000 do
    yield()
end
```

---

### `pinMode(pin, mode)`

Configura un pin GPIO.

| Costante di modalità | Effetto |
|---------------|--------|
| `INPUT` | Ingresso fluttuante |
| `INPUT_PULLUP` | Ingresso con pull-up interno |
| `INPUT_PULLDOWN` | Ingresso con pull-down interno |
| `OUTPUT` | Uscita |

```lua
pinMode(0, INPUT_PULLUP)   -- boot button on most ESP32 boards
pinMode(2, OUTPUT)         -- built-in LED
```

---

### `digitalWrite(pin, val)`

Imposta il livello di uscita di un GPIO. Usa `HIGH` (1) o `LOW` (0).

```lua
digitalWrite(2, HIGH)     -- LED on
delay(500)
digitalWrite(2, LOW)      -- LED off
```

---

### `digitalRead(pin) → int`

Legge il livello di ingresso di un GPIO. Restituisce `HIGH` (1) o `LOW` (0).

```lua
local state = digitalRead(0)
if state == LOW then
    print("Button pressed\n")
end
```

---

### Moduli Lua standard disponibili

`string`, `table`, `math`, `utf8`: tutte le funzioni standard di questi moduli funzionano normalmente.

`io`, `os`, `package`, `debug`, `coroutine`: **non disponibili** (esclusi per motivi di sicurezza e memoria).

---

## Vincoli degli script

| Limite | Valore |
|-------|-------|
| Dimensione massima del file | 2 048 byte |
| Script simultanei | 1 |
| Stack del task | 8 192 byte |
| Coda in ingresso (CNC → script) | 10 messaggi, max 128 B ciascuno |
| `analogRead` / `analogWrite` | Non implementati in questa versione |

---

## Esempi

### Eco delle risposte della CNC

Legge tutte le risposte dalla CNC e le rispedisce con il prefisso `echo:`.

```lua
while true do
    if available() > 0 then
        local msg = readData()
        if msg then
            print("echo:" .. msg .. "\n")
        end
    end
    yield()
end
```

---

### Pulsante → comando GCode

Monitora il GPIO 0 (pulsante BOOT) e invia un comando GCode alla pressione. Debounce di 1 secondo.

```lua
local pin = 0
local last = millis()

pinMode(pin, INPUT_PULLUP)

while true do
    if digitalRead(pin) == LOW then
        if millis() - last > 1000 then
            last = millis()
            print("G0 X0 Y0 Z0\n")   -- go to home position
        end
    end
    delay(50)
end
```

---

### Lampeggio del LED

```lua
pinMode(2, OUTPUT)

while true do
    digitalWrite(2, HIGH)
    delay(500)
    digitalWrite(2, LOW)
    delay(500)
end
```

---

### Invia un comando e attendi la conferma

```lua
print("G28\n")   -- home all axes

local timeout = millis() + 30000   -- 30 second timeout

while millis() < timeout do
    if available() > 0 then
        local msg = readData()
        if msg and string.find(msg, "ok") then
            print("Homing complete\n")
            break
        end
    end
    delay(100)
end
```

---

## Risoluzione dei problemi

| Sintomo | Causa | Soluzione |
|---------|-------|-----|
| `[ESP300]` restituisce "A script is already running" | Lo script precedente è ancora attivo | Invia prima `[ESP301]action=ABORT` |
| `[ESP300]` restituisce "Script too large" | Il file supera i 2 048 B | Dividi in script più piccoli o riduci la dimensione |
| `[ESP300]` restituisce "File not found" | Percorso o filesystem errato | Controlla il prefisso del percorso (`/fs/` o `/sd/`) |
| Lo script smette di rispondere | Ciclo infinito senza `yield()` o `delay()` | Aggiungi `yield()` nei cicli stretti |
| `readData()` restituisce sempre nil | `dispatch()` non collegato, oppure la CNC non invia risposte | Controlla la connessione della CNC e la temporizzazione dello script |
