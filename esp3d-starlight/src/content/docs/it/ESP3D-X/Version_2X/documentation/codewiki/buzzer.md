---
title: "Modulo Buzzer (sistema audio)"
---

# Modulo Buzzer (sistema audio)

Il modulo **Buzzer** fornisce un feedback acustico per il firmware della pulsantiera ESP3D-X. Da a14 è il **modulo audio** (`main/modules/buzzer/`, globale `esp3d_sound`): il resto del firmware indica solo *che cosa è successo* (`ESP3DSoundEvent`), mai come suona. Il modulo risolve ogni evento in un elenco di note (valori predefiniti compilati, blob `ui_resources` oppure un `/esp3dsound.ini` dell'utente), lo sequenzia con un unico `esp_timer` e gestisce l'hardware tramite un'interfaccia di backend. L'unico backend attuale è un tono PWM sul driver del buzzer LEDC; in futuro si può aggiungere un backend di decodifica audio senza toccare il codice chiamante.

Riferimento di design autorevole: [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) (regole API, motore, priorità, limiti, formato ini, layout del blob). Razionale del design e lavoro rimanente: [sound_customization_design.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/sound_customization_design.md).

Compilato solo quando `BUZZER_SERVICE` è ON (`ESP3D_BUZZER_FEATURE`); oggi solo `pibot_pendant_v1_0` lo abilita.

---

## Indice

- [Panoramica dell'architettura](#panoramica-dellarchitettura)
- [Livello 1 — Driver hardware](#livello-1--driver-hardware)
- [Livello 2 — Modulo audio](#livello-2--modulo-audio)
- [Definizioni e personalizzazione](#definizioni-e-personalizzazione)
- [Integrazione dell'UI](#integrazione-dellinterfaccia)
- [Configurazione a livello di scheda](#configurazione-a-livello-di-scheda)
- [Buzzer dell'app di fabbrica e del bootloader](#buzzer-dellapp-di-fabbrica-e-del-bootloader)
- [Configurazione della build](#configurazione-della-build)
- [Moduli correlati](#moduli-correlati)

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph Callers["Chi le chiama"]
        UI["Macro dell'interfaccia (esp3d_ui.h)\nESP3D_SELECTION_BEEP …"]
        CMD["[ESP250] playTone()\n[ESP910] / [ESP401] begin()"]
        SET["settings_screen\nenable()"]
    end
    subgraph Module["main/modules/buzzer/"]
        SND["ESP3DSound (esp3d_sound)\neventi · priorità · limiti\nstack di mute · impostazione enabled"]
        DEF["Definizioni\nvalori predefiniti compilati (esp3d_sound_defaults.h)\no blob ui_resources 'sounds'"]
        TIM["esp_timer one-shot\nsequenziatore di note (task esp_timer, Core 0)"]
        BK["ESP3DSoundBackend\nbackend dei toni (esp3d_sound_backend_tone.cpp)"]
    end
    subgraph Driver["hardware/common/drivers/buzzer/"]
        DRV["buzzer.c\nbuzzer_tone_start() / buzzer_tone_stop()\nLEDC PWM"]
    end
    UI --> SND
    CMD --> SND
    SET --> SND
    SND --> DEF
    SND --> TIM --> BK --> DRV
    BSP["board_init()\nbuzzer_configure(&buzzer_cfg)"] --> DRV
```

## Livello 1 — Driver hardware

**Posizione:** `hardware/common/drivers/buzzer/` (`buzzer.c`, `buzzer.h`, `buzzer_config.h`)

Il driver si limita ad avviare e arrestare un tono PWM. La sequenziazione e le tempistiche appartengono al modulo audio. Il precedente `buzzer_bip()` bloccante, il `buzzer_play()` basato su malloc + task e `buzzer_tone.h` sono stati rimossi.

| Funzione | Descrizione |
|---|---|
| `esp_err_t buzzer_configure(const buzzer_config_t *config)` | Configura il timer e il canale LEDC per il GPIO del buzzer |
| `esp_err_t buzzer_tone_start(uint16_t freq_hz)` | Avvia un tono continuo; non bloccante, nessun log in caso di successo, sicuro anche da una callback `esp_timer`. `0` silenzia il buzzer |
| `esp_err_t buzzer_tone_stop(void)` | Silenzia il buzzer; non bloccante, nessun log in caso di successo |

`buzzer_config_t`:

| Campo | Significato |
|---|---|
| `output_invert` | Inverte il GPIO (buzzer attivo a livello basso) |
| `gpio_num` | GPIO del buzzer |
| `timer_idx` / `channel_idx` | Timer / canale LEDC |
| `freq_hz` | Frequenza PWM predefinita |
| `resolution_bits` | Risoluzione PWM |
| `duty_percent` | Ciclo di lavoro del tono 1–50 % = **volume** (50 = volume massimo, valori inferiori = volume più basso e minore corrente assorbita); 0 (campo omesso) = 50 %, il comportamento precedente |

---

## Livello 2 — Modulo audio

**Posizione:** `main/modules/buzzer/`

| File | Ruolo |
|---|---|
| `esp3d_sound.h` | API pubblica: `ESP3DSoundEvent`, `ESP3DSound`, `esp3d_sound` |
| `esp3d_sound.cpp` | Motore: definizioni, limiti, priorità, sequenziatore `esp_timer`, stack di mute, aggiornamento di `/esp3dsound.ini` |
| `esp3d_sound_defaults.h` | **Generato** (ignorato da git) da `resources/sounds/sounds_default.ini`: valori predefiniti compilati + ID del blob |
| `esp3d_sound_backend.h` | Interfaccia del backend (interna) |
| `esp3d_sound_backend_tone.cpp` | Backend dei toni (driver del buzzer LEDC) |

### Eventi

`selection`, `forward`, `backward`, `active_item`, `back`, `response_no`, `error`, `lock`, `wakeup`, `success`, `startup`, `unlock` (`ESP3DSoundEvent`, in ordine di memorizzazione — i nuovi eventi vengono sempre aggiunti in coda).

### API `ESP3DSound`

| Metodo | Descrizione |
|---|---|
| `begin()` / `end()` | Avvio (idempotente, ricarica anche lo stato di abilitazione dalle impostazioni) / arresto |
| `reloadDefinitions()` | Punta ogni evento al suo slot nel blob `ui_resources` mappato, oppure mantiene il valore predefinito compilato |
| `enabled(fromSettings)` / `enable(on, toSettings)` | Attivazione / disattivazione globale (impostazione `esp3d_buzzer_on`) |
| `play(event)` | Non bloccante, da qualsiasi task, best effort: viene scartato se disabilitato o se è in riproduzione un suono con priorità superiore |
| `playTone(freq_hz, duration_ms)` | Tono grezzo per `[ESP250]`: 100–5000 Hz, 1–3000 ms; `ESP_ERR_INVALID_STATE` se disabilitato o occupato, `ESP_ERR_INVALID_ARG` se fuori intervallo |
| `stop()` | Arresta il suono corrente |
| `muteAndSave()` / `restoreMute()` / `resetMute()` | Stack di mute contati (cambio utensile, sonda…); non tocca l'impostazione |

### Motore

Un unico `esp_timer` statico one-shot sequenzia le note: nessun task, nessuna coda, nessuna allocazione sull'heap al momento della riproduzione. `play()` salva l'evento come in sospeso sotto uno spinlock e avvia il timer; la callback del timer (task esp_timer, Core 0) avvia / arresta le note tramite il backend fuori dallo spinlock, con un intervallo di 10 ms tra una nota e l'altra. L'hardware viene toccato solo dalla callback, quindi non ci sono accessi concorrenti al LEDC. La callback condivide il task esp_timer con il timer di tick di LVGL: nessuna chiamata LVGL, nessuna chiamata bloccante, nessun log nel percorso normale.

**Priorità** — un nuovo suono prereimpila quello corrente se la sua priorità è ≥ a quella corrente, altrimenti viene scartato: 0 = `forward` / `backward`; 1 = `selection`, `back`, `active_item`, `response_no`; 2 = `error`, `lock`, `unlock`, `wakeup`, `success`, `startup`, tono grezzo. Un errore non viene mai interrotto da un clic dell'encoder, e le rotazioni rapide dell'encoder riavviano il clic invece di accumularlo.

**Limiti** (applicati al momento della riproduzione) — numero massimo di note / durata totale per classe di evento, da 1 nota / 40 ms (`forward`, `backward`) a 16 note / 3000 ms (`startup`); le frequenze fuori dall'intervallo 100–5000 Hz vengono riprodotte come pause. Tabella completa: [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) "Limits".

---

## Definizioni e personalizzazione

Unica fonte dei suoni predefiniti: `resources/sounds/sounds_default.ini`. `generate_resources.py` (con `tools/build_scripts/sound_defs.py`) ne deriva sia il blob `sounds` della partizione `ui_resources` sia l'header di fallback compilato.

- Avvio iniziale: `esp3d_sound.begin()` usa i valori predefiniti compilati (la partizione non è ancora mappata).
- `UIManager::initialize()` chiama `reloadDefinitions()` subito dopo `esp3d_resources_init()`: gli eventi leggono quindi il blob mappato (senza copia); un blob assente, non valido o più vecchio (meno eventi) mantiene i valori predefiniti compilati.

Percorsi di personalizzazione (stesso formato ini, consentiti file parziali):

| Percorso | Come |
|---|---|
| Scheda SD `/esp3dsound.ini` | Applicato all'avvio dal servizio di aggiornamento (`ESP3DUpdateType::sounds`): unito alle definizioni correnti, blob riscritto, file rinominato `.ok` / `.bad`, riavvio. Un errore di sintassi rifiuta l'intero file |
| Overlay della scheda | `boards/<board>/resources/sounds/esp3dsound.ini`, unito durante la build |
| Ricompilazione | Modifica `sounds_default.ini` e ricompila `ui_resources` |
| Kit SD (`ui_resources_kit`) | Un `esp3dsound.ini` nella cartella delle override viene integrato nel `ui_resources.bin` ricompilato |

Formato (una sezione per evento, `notes = freq:duration_ms, …`, nomi delle note `C3`..`B8` con `#` facoltativo, `0` = pausa, `off` silenzia l'evento):

```ini
[error]
notes = 100:200
[forward]
notes = off
```

Guida per l'utente: `docs/user documentation/ui_resources_customization.md`; esempio: `docs/ui_resources/esp3dsound.ini.example`.

---

## Integrazione dell'interfaccia

`main/display/esp3d_ui.h` associa le macro dell'interfaccia agli eventi (vuota quando la funzione è disattivata): `ESP3D_SELECTION_BEEP` → `selection`, `ESP3D_MOVEMENT_FORWARD_BEEP` / `_BACKWARD_BEEP` → `forward` / `backward`, `ESP3D_ACTIVE_ITEM_BEEP`, `ESP3D_BACK_BEEP`, `ESP3D_RESPONSE_NO_BEEP`, `ESP3D_ERROR_BEEP`, `ESP3D_LOCK_BEEP`, `ESP3D_UNLOCK_BEEP`, `ESP3D_WAKEUP_SOUND`, `ESP3D_SUCCESS_SOUND`, `ESP3D_STARTING_SOUND`; `ESP3D_SAVE_SOUND_STATE_AND_DISABLE` / `ESP3D_RESTORE_SOUND_STATE` → `muteAndSave()` / `restoreMute()`. Vedi [ui_core.md](ui_core.md) §3.7.

---

## Configurazione a livello di scheda

**File:** `boards/pibot_pendant_v1_0/components/bsp/buzzer_def.h`

```c
buzzer_config_t buzzer_cfg = {
    .output_invert   = !BUZZER_ACTIVE_HIGH_FLAG, // Invert if not active-high
    .gpio_num        = BUZZER_PIN,
    .timer_idx       = BUZZER_PWM_TIMER_IDX,
    .channel_idx     = BUZZER_PWM_CHANNEL_IDX,
    .freq_hz         = BUZZER_PWM_FREQ_HZ,
    .resolution_bits = BUZZER_PWM_RESOLUTION_BITS,
    .duty_percent    = BUZZER_PWM_DUTY_PERCENT,
};
```

`board_init()` lo passa a `buzzer_configure()` quando `ESP3D_BUZZER_FEATURE` è impostato. PiBot: `BUZZER_PWM_DUTY_PERCENT` = 15 (ridotto perché si sospetta che i picchi di corrente dello SC8002B durante i beep rapidi e ripetuti dei tasti causino reset BROWNOUT, 2026-11-01, non ancora confermato su hardware). Il volume è fisso al momento della build: non esiste un'impostazione di volume per l'utente.

Il campo `output_invert` gestisce sia i buzzer active-high sia quelli active-low senza modificare la logica del driver: `!BUZZER_ACTIVE_HIGH_FLAG` inverte il segnale GPIO per l'hardware active-low, mantenendo corretta la forma d'onda di pilotaggio in entrambe le polarità.

Le schede prive di un buzzer fisico lasciano `ESP3D_BUZZER_FEATURE` su OFF nel loro CMakeLists, oppure definiscono `BUZZER_PIN` come `GPIO_NUM_NC`. In questo secondo caso il controllo `GPIO_IS_VALID_OUTPUT_GPIO` del driver restituisce `ESP_ERR_INVALID_ARG` in fase di configurazione.

---

## Buzzer dell'app di fabbrica e del bootloader

L'applicazione di test di fabbrica e il bootloader personalizzato usano implementazioni del buzzer completamente separate e minimaliste. Queste **non hanno alcuna dipendenza** dallo stack del buzzer del firmware principale.

### App di fabbrica (GPIO bit-banged)

**Posizione:** `boards/*/Factory/main/buzzer.c` e `buzzer.h`

Implementato come un ciclo diretto di toggle del GPIO con `esp_rom_delay_us`. Nessun LEDC, nessun task FreeRTOS.

```mermaid
flowchart LR
    A([buzzer_init]) --> B[gpio_config OUTPUT]
    B --> C[gpio_set_level 0]

    D([buzzer_beep_short]) --> E{GPIO_IS_VALID_GPIO?}
    E -- No --> SKIP([return])
    E -- Sì --> F["Attiva/disattiva il GPIO a BEEP_FREQ_HZ\nper BEEP_DURATION_MS cicli"]
```

Le schede prive di hardware buzzer definiscono `BUZZER_PIN` come `GPIO_NUM_NC`; la protezione `GPIO_IS_VALID_GPIO(BUZZER_PIN)` rende entrambe le funzioni no-op sicure su quelle schede.

### Bootloader personalizzato (GPIO-LL)

**Posizione:** `boards/pibot_pendant_v1_0/Factory/custom_bootloader/hooks.c`

Prima che lo scheduler RTOS venga avviato, gli hook del bootloader usano `gpio_ll_set_level()` direttamente, bypassando completamente il livello driver:

| Funzione | Tono prodotto |
|---|---|
| `beep_short()` | 2700 Hz, 100 ms |
| `beep_confirm()` | 2700 Hz 150 ms → 100 ms di silenzio → 3200 Hz 150 ms |

Queste funzioni forniscono una conferma uditiva degli eventi di reset di fabbrica attivati dal pulsante durante la fase del bootloader, in cui non sono disponibili né heap, né RTOS, né la configurazione della periferica LEDC.

### Riepilogo: tre contesti del buzzer

```mermaid
graph LR
    A["Bootloader\ngpio_ll_set_level\nNessun RTOS, nessun heap"] --> B["App di fabbrica\nGPIO toggle + esp_rom_delay_us\nNessun LEDC, nessun task"]
    B --> C["Firmware principale\nLEDC PWM + sequenziatore esp_timer\nmodulo audio"]
```

Le app Factory mantengono le proprie copie di `buzzer.c`, indipendenti dal driver del firmware principale.

---

## Configurazione della build

```cmake
# CMakeLists.txt
OPTION(BUZZER_SERVICE "Buzzer service" OFF)
```

`cmake/features.cmake` lo trasforma in `-DESP3D_BUZZER_FEATURE=1`. Senza di esso, il modulo sonoro non viene compilato, le macro dell'interfaccia sono vuote, `board_init()` salta `buzzer_configure()` e non viene allocato alcun timer o canale LEDC.

## Moduli correlati

| Modulo | Relazione |
|---|---|
| [bsp_board_initialization](bsp_board_initialization.md) | `board_init()` chiama `buzzer_configure()` con il `buzzer_cfg` specifico della scheda |
| [bsp_buzzer](bsp_buzzer.md) | Vista BSP del driver |
| [ui_core](ui_core.md) | Macro sonore dell'interfaccia utente, chiamata a `reloadDefinitions()` in `UIManager::initialize()` |
| [esp3d_commands](esp3d_commands.md) | `[ESP250]` tono grezzo, `[ESP910]` abilita / disabilita |
| [update_service](update_service.md) | Aggiornamento SD di `/esp3dsound.ini` (`ESP3DUpdateType::sounds`) |
| [tools_resource_generation](tools_resource_generation.md) | Generazione del blob `sounds` |
| [factory_app](factory_app.md) | Implementazioni buzzer autonome delle app di fabbrica e del bootloader personalizzato |
