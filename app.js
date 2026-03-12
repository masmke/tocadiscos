(function () {
  'use strict';

  /* =====================================================
     ESTADO GLOBAL
     ===================================================== */
  const state = {
    playlist:     [],
    currentIndex: -1,
    isPlaying:    false,
    volume:       0.8,
    isSeeking:    false,
    tonearmBusy:  false,
  };

  const audio = new Audio();

  /* =====================================================
     REFERENCIAS DOM
     ===================================================== */
  const DOM = {};

  function initDOM() {
    DOM.record         = document.getElementById('record');
    DOM.tonearm        = document.getElementById('tonearm-assembly');
    DOM.ambientGlow    = document.getElementById('ambient-glow');
    DOM.albumArt       = document.getElementById('album-art');
    DOM.labelFallback  = document.getElementById('label-fallback');
    DOM.labelTitle     = document.getElementById('label-title');
    DOM.labelArtist    = document.getElementById('label-artist');
    DOM.songTitle      = document.getElementById('song-title');
    DOM.songArtist     = document.getElementById('song-artist');
    DOM.progressBar    = document.getElementById('progress-bar');
    DOM.progressFill   = document.getElementById('progress-fill');
    DOM.progressThumb  = document.getElementById('progress-thumb');
    DOM.timeCurrent    = document.getElementById('time-current');
    DOM.timeTotal      = document.getElementById('time-total');
    DOM.btnPlay        = document.getElementById('btn-play');
    DOM.btnPrev        = document.getElementById('btn-prev');
    DOM.btnNext        = document.getElementById('btn-next');
    DOM.volumeSlider   = document.getElementById('volume-slider');
    DOM.btnUpload      = document.getElementById('btn-upload');
    DOM.fileInput      = document.getElementById('file-input');
    DOM.playlistPanel  = document.getElementById('playlist-panel');
    DOM.playlistList   = document.getElementById('playlist-list');
    DOM.dropHint       = document.getElementById('drop-hint');
  }

  /* =====================================================
     UTILIDADES
     ===================================================== */
  function formatTime(seconds) {
    if (!isFinite(seconds) || seconds < 0) return '0:00';
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  }

  function titleFromFilename(name) {
    return name
      .replace(/\.[^.]+$/, '')
      .replace(/[-_]/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  /* =====================================================
     PARSER ID3v2 (sin librerías)
     ===================================================== */
  function decodeText(data) {
    if (!data || data.length < 2) return null;
    const encoding = data[0];
    const textBytes = data.slice(1);
    try {
      let str;
      if (encoding === 1 || encoding === 2) {
        str = new TextDecoder('utf-16').decode(textBytes);
      } else if (encoding === 3) {
        str = new TextDecoder('utf-8').decode(textBytes);
      } else {
        // ISO-8859-1 fallback
        str = Array.from(textBytes).map(b => String.fromCharCode(b)).join('');
      }
      return str.replace(/\0/g, '').trim() || null;
    } catch (e) {
      return null;
    }
  }

  function decodeAPIC(data) {
    if (!data || data.length < 10) return null;
    try {
      const encoding = data[0];
      let i = 1;

      // Saltar MIME type (null-terminated)
      while (i < data.length && data[i] !== 0) i++;
      i++; // saltar null

      // Saltar picture type byte
      i++;

      // Saltar description (null-terminated)
      if (encoding === 1 || encoding === 2) {
        while (i + 1 < data.length && !(data[i] === 0 && data[i + 1] === 0)) i += 2;
        i += 2;
      } else {
        while (i < data.length && data[i] !== 0) i++;
        i++;
      }

      if (i >= data.length) return null;

      const imgBytes = data.slice(i);
      const blob = new Blob([imgBytes]);
      return URL.createObjectURL(blob);
    } catch (e) {
      return null;
    }
  }

  function parseID3(buffer) {
    const result = { title: null, artist: null, album: null, artUrl: null };
    const bytes = new Uint8Array(buffer);

    // Verificar cabecera ID3
    if (bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) {
      return result;
    }

    const version = bytes[3];

    // Tamaño del tag (synchsafe integers)
    const tagSize =
      ((bytes[6] & 0x7F) << 21) |
      ((bytes[7] & 0x7F) << 14) |
      ((bytes[8] & 0x7F) << 7)  |
       (bytes[9] & 0x7F);

    let offset = 10;
    const tagEnd = Math.min(10 + tagSize, bytes.length);

    while (offset + 10 < tagEnd) {
      const frameId = String.fromCharCode(
        bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]
      );

      // Tamaño del frame
      let frameSize;
      if (version === 4) {
        frameSize =
          ((bytes[offset + 4] & 0x7F) << 21) |
          ((bytes[offset + 5] & 0x7F) << 14) |
          ((bytes[offset + 6] & 0x7F) << 7)  |
           (bytes[offset + 7] & 0x7F);
      } else {
        frameSize =
          (bytes[offset + 4] << 24) |
          (bytes[offset + 5] << 16) |
          (bytes[offset + 6] << 8)  |
           bytes[offset + 7];
      }

      if (frameSize <= 0 || frameSize > tagEnd - offset - 10) break;

      const frameData = bytes.slice(offset + 10, offset + 10 + frameSize);

      if (frameId === 'TIT2') result.title  = decodeText(frameData);
      if (frameId === 'TPE1') result.artist = decodeText(frameData);
      if (frameId === 'TALB') result.album  = decodeText(frameData);
      if (frameId === 'APIC' && !result.artUrl) result.artUrl = decodeAPIC(frameData);

      offset += 10 + frameSize;
    }

    return result;
  }

  /* =====================================================
     FILE LOADER
     ===================================================== */
  const FileLoader = {

    handleFiles(fileList) {
      const files = Array.from(fileList).filter(f => /\.(mp3|ogg|wav|flac|m4a)$/i.test(f.name));
      if (!files.length) return;
      files.forEach(file => {
        FileLoader.readMetadata(file).then(track => {
          PlaylistMgr.addTrack(track);
        });
      });
    },

    readMetadata(file) {
      return new Promise(resolve => {
        const url = URL.createObjectURL(file);

        const reader = new FileReader();
        reader.onload = function (e) {
          const meta = parseID3(e.target.result);
          resolve({
            file,
            url,
            title:    meta.title  || titleFromFilename(file.name),
            artist:   meta.artist || 'Artista desconocido',
            album:    meta.album  || '',
            artUrl:   meta.artUrl || null,
            duration: 0,
          });
        };
        reader.onerror = function () {
          resolve({
            file, url,
            title:  titleFromFilename(file.name),
            artist: 'Artista desconocido',
            album:  '',
            artUrl: null,
            duration: 0,
          });
        };
        reader.readAsArrayBuffer(file);
      });
    },
  };

  /* =====================================================
     PLAYLIST MANAGER
     ===================================================== */
  const PlaylistMgr = {

    addTrack(track) {
      state.playlist.push(track);
      PlaylistMgr.renderItem(track, state.playlist.length - 1);
      DOM.playlistPanel.classList.add('has-tracks');

      // Auto-cargar primera pista
      if (state.playlist.length === 1) {
        AudioEngine.loadTrack(0, false);
      }
    },

    renderItem(track, index) {
      const li = document.createElement('li');
      li.dataset.index = index;

      const artHTML = track.artUrl
        ? `<img src="${track.artUrl}" alt="" />`
        : `<div class="track-art-placeholder"></div>`;

      li.innerHTML = `
        <div class="track-art">${artHTML}</div>
        <div class="track-info">
          <span class="track-title">${escapeHTML(track.title)}</span>
          <span class="track-artist">${escapeHTML(track.artist)}</span>
        </div>
        <span class="track-duration">--:--</span>
      `;

      li.addEventListener('click', () => {
        if (parseInt(li.dataset.index) === state.currentIndex) {
          AudioEngine.togglePlay();
        } else {
          AudioEngine.loadTrack(parseInt(li.dataset.index), true);
        }
      });

      DOM.playlistList.appendChild(li);
    },

    setActive(index) {
      DOM.playlistList.querySelectorAll('li').forEach((li, i) => {
        li.classList.toggle('active', i === index);
      });
      // Scroll a la pista activa
      const activeLi = DOM.playlistList.children[index];
      if (activeLi) activeLi.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    },

    updateDuration(index, seconds) {
      const li = DOM.playlistList.children[index];
      if (li) {
        const span = li.querySelector('.track-duration');
        if (span) span.textContent = formatTime(seconds);
      }
    },
  };

  /* =====================================================
     AUDIO ENGINE
     ===================================================== */
  const AudioEngine = {

    loadTrack(index, autoplay) {
      const track = state.playlist[index];
      if (!track) return;

      const wasPlaying = state.isPlaying || autoplay;

      // Si hay una pista cargada, animar el brazo
      if (state.currentIndex >= 0 || state.tonearmBusy) {
        AudioEngine._transitionTrack(track, index, wasPlaying);
      } else {
        AudioEngine._doLoad(track, index, wasPlaying);
      }
    },

    _transitionTrack(track, index, autoplay) {
      if (state.isPlaying) audio.pause();
      state.isPlaying = false;
      state.tonearmBusy = true;

      // Levantar brazo
      UI.setTonearmState('resting');

      setTimeout(() => {
        AudioEngine._doLoad(track, index, false);

        // Bajar brazo
        setTimeout(() => {
          UI.setTonearmState('playing');
          state.tonearmBusy = false;

          if (autoplay) {
            setTimeout(() => AudioEngine.play(), 400);
          }
        }, 500);
      }, 900);
    },

    _doLoad(track, index, autoplay) {
      state.currentIndex = index;
      audio.src = track.url;
      audio.volume = state.volume;
      audio.load();

      UI.updateSongInfo(track);
      UI.updateAlbumArt(track);
      PlaylistMgr.setActive(index);

      document.title = `${track.title} — ${track.artist}`;

      if (autoplay) AudioEngine.play();
    },

    play() {
      if (state.currentIndex < 0) return;
      audio.play()
        .then(() => {
          state.isPlaying = true;
          UI.setPlayingState(true);
        })
        .catch(err => console.warn('Error de reproducción:', err));
    },

    pause() {
      audio.pause();
      state.isPlaying = false;
      UI.setPlayingState(false);
    },

    togglePlay() {
      if (state.currentIndex < 0) return;
      state.isPlaying ? AudioEngine.pause() : AudioEngine.play();
    },

    prev() {
      if (!state.playlist.length) return;
      // Si llevamos más de 3 segundos, reiniciar la pista actual
      if (audio.currentTime > 3) {
        audio.currentTime = 0;
        return;
      }
      const idx = (state.currentIndex - 1 + state.playlist.length) % state.playlist.length;
      AudioEngine.loadTrack(idx, state.isPlaying);
    },

    next() {
      if (!state.playlist.length) return;
      const idx = (state.currentIndex + 1) % state.playlist.length;
      AudioEngine.loadTrack(idx, state.isPlaying);
    },

    seek(fraction) {
      if (!isFinite(audio.duration) || audio.duration === 0) return;
      audio.currentTime = Math.max(0, Math.min(1, fraction)) * audio.duration;
    },

    setVolume(val) {
      state.volume = val;
      audio.volume = val;
      // Cambiar icono según nivel
      if (val === 0)       DOM.volIcon && (DOM.volIcon.textContent = '🔇');
      else if (val < 0.4)  DOM.volIcon && (DOM.volIcon.textContent = '🔈');
      else if (val < 0.7)  DOM.volIcon && (DOM.volIcon.textContent = '🔉');
      else                 DOM.volIcon && (DOM.volIcon.textContent = '🔊');
    },

    bindEvents() {
      audio.addEventListener('loadedmetadata', () => {
        state.duration = audio.duration;
        UI.updateDuration(audio.duration);
        PlaylistMgr.updateDuration(state.currentIndex, audio.duration);
      });

      audio.addEventListener('timeupdate', () => {
        if (!state.isSeeking) {
          UI.updateProgress(audio.currentTime, audio.duration);
        }
      });

      audio.addEventListener('ended', () => {
        AudioEngine.next();
      });

      audio.addEventListener('error', () => {
        state.isPlaying = false;
        UI.setPlayingState(false);
      });
    },
  };

  /* =====================================================
     UI
     ===================================================== */
  const UI = {

    setPlayingState(isPlaying) {
      DOM.record.classList.toggle('playing', isPlaying);
      DOM.record.classList.toggle('paused',  !isPlaying);

      if (!state.tonearmBusy) {
        UI.setTonearmState(isPlaying ? 'playing' : 'resting');
      }

      DOM.ambientGlow.classList.toggle('active', isPlaying);

      DOM.btnPlay.innerHTML = isPlaying
        ? '&#9646;&#9646;'
        : '&#9654;';
      DOM.btnPlay.setAttribute('aria-label', isPlaying ? 'Pausar' : 'Reproducir');
    },

    setTonearmState(state) {
      DOM.tonearm.classList.remove('playing', 'resting');
      DOM.tonearm.classList.add(state);
    },

    updateSongInfo(track) {
      DOM.songTitle.textContent  = track.title;
      DOM.songArtist.textContent = track.artist;
    },

    updateAlbumArt(track) {
      if (track.artUrl) {
        DOM.albumArt.src          = track.artUrl;
        DOM.albumArt.style.display = 'block';
        DOM.labelFallback.style.display = 'none';
      } else {
        DOM.albumArt.style.display      = 'none';
        DOM.labelFallback.style.display = 'flex';
        DOM.labelTitle.textContent      = track.title;
        DOM.labelArtist.textContent     = track.artist;
      }
    },

    updateProgress(currentTime, duration) {
      if (!isFinite(duration) || duration === 0) return;
      const pct = (currentTime / duration) * 100;
      DOM.progressFill.style.width = pct + '%';
      DOM.progressThumb.style.left = pct + '%';
      DOM.timeCurrent.textContent  = formatTime(currentTime);
    },

    updateDuration(duration) {
      DOM.timeTotal.textContent = formatTime(duration);
    },
  };

  /* =====================================================
     BARRA DE PROGRESO (click + drag)
     ===================================================== */
  function bindProgressBar() {
    function getFraction(e) {
      const rect   = DOM.progressBar.getBoundingClientRect();
      const clientX = (e.touches ? e.touches[0].clientX : e.clientX);
      return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    }

    DOM.progressBar.addEventListener('mousedown', e => {
      state.isSeeking = true;
      AudioEngine.seek(getFraction(e));
    });

    document.addEventListener('mousemove', e => {
      if (state.isSeeking) {
        AudioEngine.seek(getFraction(e));
        UI.updateProgress(audio.currentTime, audio.duration);
      }
    });

    document.addEventListener('mouseup', () => {
      state.isSeeking = false;
    });

    DOM.progressBar.addEventListener('touchstart', e => {
      state.isSeeking = true;
      AudioEngine.seek(getFraction(e));
    }, { passive: true });

    document.addEventListener('touchmove', e => {
      if (state.isSeeking) AudioEngine.seek(getFraction(e));
    }, { passive: true });

    document.addEventListener('touchend', () => {
      state.isSeeking = false;
    });
  }

  /* =====================================================
     ESCAPE HTML (seguridad XSS)
     ===================================================== */
  function escapeHTML(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* =====================================================
     EVENT LISTENERS
     ===================================================== */
  function bindEvents() {
    // Controles de transporte
    DOM.btnPlay.addEventListener('click', () => AudioEngine.togglePlay());
    DOM.btnPrev.addEventListener('click', () => AudioEngine.prev());
    DOM.btnNext.addEventListener('click', () => AudioEngine.next());

    // Volumen
    DOM.volIcon = document.getElementById('vol-icon');
    DOM.volumeSlider.addEventListener('input', e => {
      AudioEngine.setVolume(parseFloat(e.target.value));
    });

    // Botón upload
    DOM.btnUpload.addEventListener('click', () => DOM.fileInput.click());
    DOM.fileInput.addEventListener('change', e => {
      FileLoader.handleFiles(e.target.files);
      e.target.value = '';
    });

    // Drag & drop sobre el panel
    DOM.playlistPanel.addEventListener('dragover', e => {
      e.preventDefault();
      DOM.playlistPanel.classList.add('drag-over');
    });

    DOM.playlistPanel.addEventListener('dragleave', e => {
      if (!DOM.playlistPanel.contains(e.relatedTarget)) {
        DOM.playlistPanel.classList.remove('drag-over');
      }
    });

    DOM.playlistPanel.addEventListener('drop', e => {
      e.preventDefault();
      DOM.playlistPanel.classList.remove('drag-over');
      if (e.dataTransfer.files.length) {
        FileLoader.handleFiles(e.dataTransfer.files);
      }
    });

    // Atajos de teclado
    document.addEventListener('keydown', e => {
      // No activar si hay un input de texto enfocado
      if (e.target.tagName === 'INPUT' && e.target.type !== 'range') return;
      switch (e.code) {
        case 'Space':
          e.preventDefault();
          AudioEngine.togglePlay();
          break;
        case 'ArrowLeft':
          if (e.shiftKey) { AudioEngine.prev(); }
          else { AudioEngine.seek((audio.currentTime - 5) / audio.duration); }
          break;
        case 'ArrowRight':
          if (e.shiftKey) { AudioEngine.next(); }
          else { AudioEngine.seek((audio.currentTime + 5) / audio.duration); }
          break;
        case 'ArrowUp':
          e.preventDefault();
          DOM.volumeSlider.value = Math.min(1, parseFloat(DOM.volumeSlider.value) + 0.05);
          AudioEngine.setVolume(parseFloat(DOM.volumeSlider.value));
          break;
        case 'ArrowDown':
          e.preventDefault();
          DOM.volumeSlider.value = Math.max(0, parseFloat(DOM.volumeSlider.value) - 0.05);
          AudioEngine.setVolume(parseFloat(DOM.volumeSlider.value));
          break;
      }
    });

    // Liberar memoria al cerrar
    window.addEventListener('beforeunload', () => {
      state.playlist.forEach(track => {
        URL.revokeObjectURL(track.url);
        if (track.artUrl) URL.revokeObjectURL(track.artUrl);
      });
    });

    // Eventos del audio
    AudioEngine.bindEvents();

    // Barra de progreso
    bindProgressBar();
  }

  /* =====================================================
     INICIALIZACIÓN
     ===================================================== */
  function init() {
    initDOM();
    bindEvents();

    // Estado visual inicial
    DOM.record.classList.add('paused');
    DOM.tonearm.classList.add('resting');
    audio.volume = state.volume;
  }

  init();

})();
