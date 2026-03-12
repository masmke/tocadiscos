# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Proyecto

Reproductor de música online con interfaz visual de tocadiscos. Vanilla HTML + CSS + JS puro, sin frameworks ni dependencias. Se abre directamente en el navegador haciendo clic derecho → "Abrir con" Chrome/Edge.

## Arquitectura

El proyecto consiste en 3 archivos con responsabilidades estrictamente separadas:

- **`index.html`** — Define la estructura y todos los `id` que `app.js` consulta. Cambiar un `id` aquí requiere actualizarlo también en `DOM` dentro de `app.js`.
- **`style.css`** — Dueño exclusivo de las animaciones y transiciones visuales. El estado de reproducción se comunica mediante clases CSS (`playing`/`paused` en `#record`, `playing`/`resting` en `#tonearm-assembly`). JS solo añade/quita clases, nunca escribe estilos inline salvo `width`/`left` en la barra de progreso.
- **`app.js`** — Todo el comportamiento en un IIFE. Organizado en módulos literales de objeto: `FileLoader`, `PlaylistMgr`, `AudioEngine`, `UI`.

### Flujo de datos principal

```
<input type="file">
  → FileLoader.handleFiles()
    → FileReader.readAsArrayBuffer() + parseID3()
      → URL.createObjectURL() para audio y portada
        → PlaylistMgr.addTrack()
          → AudioEngine.loadTrack()
            → audio.src = blob URL → audio.play()
              → UI.setPlayingState() → clases CSS
```

### Animación del vinilo

Usa `animation-play-state: paused` (nunca eliminar la animación) para que el disco se congele en su ángulo actual al pausar sin saltar a 0°.

### Secuencia del tonearm al cambiar pista

Levantar brazo (CSS transition 900ms) → cargar `audio.src` → bajar brazo (500ms delay) → `audio.play()` (400ms adicionales). Controlado por `setTimeout` encadenados. `state.tonearmBusy` previene re-entradas.

### Parser ID3v2

Implementado a mano en `parseID3()` / `decodeAPIC()` / `decodeText()`. Soporta ID3v2.3 y v2.4 (tamaños synchsafe vs big-endian). Para OGG/FLAC sin cabecera ID3, cae al nombre del archivo como título.

### Gestión de memoria

Todo `URL.createObjectURL()` debe tener su `URL.revokeObjectURL()` correspondiente. Los blob URLs de pistas eliminadas se liberan inmediatamente; los de todas las pistas restantes se liberan en `beforeunload`.
