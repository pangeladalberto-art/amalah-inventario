/**
 * Módulo de escáner de códigos de barras y QR con cámara trasera (html5-qrcode).
 * Formatos soportados: EAN-13, EAN-8, UPC-A, UPC-E, Code 128, Code 39, ITF, DataMatrix y QR.
 *
 * Compatibilidad reforzada para iPhone (Safari) y tablets/celulares Android:
 * - Verificación explícita de navigator.mediaDevices?.getUserMedia con error real en pantalla.
 * - Fallback automático: facingMode exact -> facingMode ideal -> Html5Qrcode.getCameras().
 * - Detección de visor en negro (timeout + verificación de videoWidth > 0 + playsinline/muted).
 * - Escaneo multi-paso para fotos de cámara nativa (redimensionado, recorte central, alto
 *   contraste y rotación 90° para resolver fotos de 12MP–48MP de iPhone/Android).
 */
(function (global) {
  "use strict";

  const CAMERA_START_TIMEOUT_MS = 9000;
  const VIDEO_READY_TIMEOUT_MS = 3800;
  const PREFERRED_CAMERA_STORAGE_KEY = "amalah_scanner_preferred_lens_v1";
  const NATIVE_BARCODE_FORMATS = [
    "ean_13",
    "ean_8",
    "upc_a",
    "upc_e",
    "code_128",
    "code_39",
    "itf",
    "qr_code",
    "data_matrix",
  ];
  const NATIVE_SCAN_INTERVAL_MS = 150;
  const HD_ASSIST_INTERVAL_MS = 450;

  function computeBarcodeQrbox(viewfinderWidth, viewfinderHeight) {
    const vw = Math.max(50, Math.floor(Number(viewfinderWidth) || 300));
    const vh = Math.max(50, Math.floor(Number(viewfinderHeight) || 260));
    return {
      width: Math.min(vw, Math.max(50, Math.floor(vw * 0.85))),
      height: Math.min(vh, Math.max(50, Math.floor(vh * 0.4))),
    };
  }

  function loadPreferredCamera() {
    try {
      const storage = global.localStorage;
      if (!storage || typeof storage.getItem !== "function") return null;
      const raw = storage.getItem(PREFERRED_CAMERA_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return null;
      const id = typeof parsed.id === "string" ? parsed.id.trim() : "";
      const label = typeof parsed.label === "string" ? parsed.label.trim() : "";
      const index = Number.isInteger(parsed.index) && parsed.index >= 0 ? parsed.index : -1;
      if (!id && !label && index < 0) return null;
      return { id, label, index };
    } catch (_) {
      return null;
    }
  }

  function savePreferredCamera({ id = "", label = "", index = -1 } = {}) {
    try {
      const storage = global.localStorage;
      if (!storage || typeof storage.setItem !== "function") return false;
      const cleanId = typeof id === "string" ? id.trim() : "";
      const cleanLabel = typeof label === "string" ? label.trim() : "";
      const cleanIndex = Number.isInteger(index) && index >= 0 ? index : -1;
      if (!cleanId && !cleanLabel && cleanIndex < 0) return false;
      storage.setItem(
        PREFERRED_CAMERA_STORAGE_KEY,
        JSON.stringify({ id: cleanId, label: cleanLabel, index: cleanIndex })
      );
      return true;
    } catch (_) {
      return false;
    }
  }

  function clearPreferredCamera() {
    try {
      const storage = global.localStorage;
      if (storage && typeof storage.removeItem === "function") {
        storage.removeItem(PREFERRED_CAMERA_STORAGE_KEY);
      }
    } catch (_) {
      // Ignorar
    }
  }

  function resolvePreferredCamera(cameras, saved) {
    if (!Array.isArray(cameras) || cameras.length === 0 || !saved) return null;
    if (saved.id) {
      const byId = cameras.find((c) => c && c.id === saved.id);
      if (byId) return byId;
    }
    if (saved.label) {
      const targetLabel = saved.label.trim().toLowerCase();
      const byLabel = cameras.find(
        (c) => c && typeof c.label === "string" && c.label.trim().toLowerCase() === targetLabel
      );
      if (byLabel) return byLabel;
    }
    if (Number.isInteger(saved.index) && saved.index >= 0 && saved.index < cameras.length) {
      return cameras[saved.index] || null;
    }
    return null;
  }

  function extractErrorInfo(err) {
    if (!err) {
      return { name: "CameraError", message: "Error desconocido al acceder a la cámara." };
    }
    if (typeof err === "string") {
      const cleaned = err
        .replace(/^Error getting userMedia,\s*error\s*=\s*/i, "")
        .replace(/^QR code parse error,\s*error\s*=\s*/i, "")
        .trim();
      const match = cleaned.match(/^([A-Za-z0-9_]+)\s*[:\-]\s*(.*)$/i);
      if (match) {
        const rawName = match[1].trim();
        const normalizedName =
          rawName.length <= 2 && /MultiFormat Readers/i.test(match[2] || "")
            ? "NoBarcodeDetected"
            : rawName;
        return {
          name: normalizedName,
          message: (match[2] || cleaned).trim(),
        };
      }
      return { name: "CameraError", message: cleaned || "Error desconocido." };
    }
    const rawName = err.name ? String(err.name) : "CameraError";
    const message = err.message ? String(err.message) : String(err);
    const name =
      rawName.length <= 2 && /MultiFormat Readers/i.test(message)
        ? "NoBarcodeDetected"
        : rawName;
    return { name, message };
  }

  function isPermissionDeniedError(err) {
    const info = extractErrorInfo(err);
    return /NotAllowedError|PermissionDeniedError|Permission dismissed|Permission denied/i.test(
      `${info.name} ${info.message}`
    );
  }

  function isKnownDomCameraError(err) {
    const info = extractErrorInfo(err);
    return /^(NotAllowedError|NotReadableError|OverconstrainedError|NotFoundError|AbortError|SecurityError|TypeError)$/i.test(
      info.name
    );
  }

  function withTimeout(promise, ms, timeoutMessage) {
    let timerId;
    const timeoutPromise = new Promise((_, reject) => {
      timerId = setTimeout(() => {
        const err = new Error(timeoutMessage);
        err.name = "TimeoutError";
        reject(err);
      }, ms);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timerId));
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function loadImageSource(file) {
    // createImageBitmap respeta automáticamente la orientación EXIF de fotos de iPhone/Android
    if (typeof global.createImageBitmap === "function") {
      try {
        const bitmap = await global.createImageBitmap(file);
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          cleanup: () => {
            try {
              if (typeof bitmap.close === "function") bitmap.close();
            } catch (_) {
              // Ignorar
            }
          },
        };
      } catch (_) {
        // Continuar con fallback HTMLImageElement
      }
    }

    if (typeof global.Image !== "function" || !global.URL || typeof global.URL.createObjectURL !== "function") {
      return null;
    }

    const url = global.URL.createObjectURL(file);
    return new Promise((resolve, reject) => {
      const img = new global.Image();
      img.onload = () => {
        resolve({
          source: img,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
          cleanup: () => {
            try {
              global.URL.revokeObjectURL(url);
            } catch (_) {
              // Ignorar
            }
          },
        });
      };
      img.onerror = () => {
        try {
          global.URL.revokeObjectURL(url);
        } catch (_) {
          // Ignorar
        }
        reject(new Error("No se pudo leer la imagen capturada."));
      };
      img.src = url;
    });
  }

  function renderCandidateCanvas(imgData, { maxDim = 1280, cropW = 1, cropH = 1, rotate90 = false, highContrast = false }) {
    if (!global.document || typeof global.document.createElement !== "function") return null;
    const sw = Math.max(1, Math.round(imgData.width * cropW));
    const sh = Math.max(1, Math.round(imgData.height * cropH));
    const sx = Math.max(0, Math.round((imgData.width - sw) / 2));
    const sy = Math.max(0, Math.round((imgData.height - sh) / 2));

    const scale = Math.min(1, maxDim / Math.max(sw, sh));
    const dw = Math.max(1, Math.round(sw * scale));
    const dh = Math.max(1, Math.round(sh * scale));

    const canvas = global.document.createElement("canvas");
    canvas.width = rotate90 ? dh : dw;
    canvas.height = rotate90 ? dw : dh;
    const ctx = canvas.getContext("2d", { willReadFrequently: highContrast });
    if (!ctx) return null;

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.save();
    if (rotate90) {
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(imgData.source, sx, sy, sw, sh, -dw / 2, -dh / 2, dw, dh);
    } else {
      ctx.drawImage(imgData.source, sx, sy, sw, sh, 0, 0, dw, dh);
    }
    ctx.restore();

    if (highContrast) {
      try {
        const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const d = frame.data;
        const factor = 1.75;
        for (let i = 0; i < d.length; i += 4) {
          const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          const boosted = Math.max(0, Math.min(255, (gray - 128) * factor + 128));
          d[i] = boosted;
          d[i + 1] = boosted;
          d[i + 2] = boosted;
        }
        ctx.putImageData(frame, 0, 0);
      } catch (_) {
        // Ignorar si getImageData falla
      }
    }

    return canvas;
  }

  function canvasToFile(canvas, filename) {
    return new Promise((resolve) => {
      if (!canvas || typeof canvas.toBlob !== "function") {
        resolve(null);
        return;
      }
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            resolve(null);
            return;
          }
          try {
            resolve(new File([blob], filename, { type: "image/jpeg" }));
          } catch (_) {
            // Fallback si File constructor no está disponible
            blob.name = filename;
            resolve(blob);
          }
        },
        "image/jpeg",
        0.92
      );
    });
  }

  class BarcodeScannerController {
    constructor(elementId) {
      this.elementId = elementId;
      this.instance = null;
      this.isRunning = false;
      this.isStarting = false;
      this.isHandlingScan = false;
      this.torchEnabled = false;
      this.torchSupported = false;
      this.availableCameras = [];
      this.currentCameraId = null;
      this.currentCameraIndex = -1;
      this.focusMode = "auto"; // 'auto' | 'manual'
      this.focusCapabilities = null;
      this.zoomCapabilities = null;
      this.currentZoom = 1;
      this.currentFocusDistance = null;
      this.resolution = "";
      this._applyingConstraint = false;
      this._pendingFocusDistance = null;
      this._refocusTimer = null;
      this._nativeRafId = null;
      this._nativeIntervalId = null;
      this._hdAssistIntervalId = null;
      this._hdCanvas = null;
      this._nativeDetector = null;
      this._attemptId = 0;
      this.onDetected = null;
      this.onStatusChange = null;
      this.onTorchSupport = null;
      this.onCapabilitiesChange = null;
    }

    _getSupportedFormats() {
      const F = global.Html5QrcodeSupportedFormats;
      if (!F) return undefined;
      return [
        F.EAN_13,
        F.EAN_8,
        F.UPC_A,
        F.UPC_E,
        F.CODE_128,
        F.CODE_39,
        F.ITF,
        F.QR_CODE,
        F.DATA_MATRIX,
      ].filter((v) => v !== undefined);
    }

    _playBeep() {
      try {
        if (global.navigator && typeof global.navigator.vibrate === "function") {
          global.navigator.vibrate(60);
        }
        const AudioCtx = global.AudioContext || global.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(1046.5, ctx.currentTime);
        gain.gain.setValueAtTime(0.08, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.11);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.12);
        osc.onended = () => {
          ctx.close().catch(() => {});
        };
      } catch (_) {
        // Silencioso si el navegador restringe audio sin gesto previo
      }
    }

    _emitStatus(state, message, errorDetail = "") {
      if (typeof this.onStatusChange === "function") {
        this.onStatusChange({ state, message, errorDetail });
      }
    }

    _emitCapabilities() {
      if (typeof this.onCapabilitiesChange !== "function") return;
      const focusCaps = this.focusCapabilities;
      const zoomCaps = this.zoomCapabilities;
      this.onCapabilitiesChange({
        isRunning: this.isRunning,
        resolution: this.resolution,
        torchSupported: this.torchSupported,
        torchEnabled: this.torchEnabled,
        focusMode: this.focusMode,
        focusAutoSupported: Boolean(focusCaps && focusCaps.autoSupported),
        focusManualSupported: Boolean(focusCaps && focusCaps.manualSupported),
        focusDistance:
          focusCaps && focusCaps.manualSupported
            ? {
                min: focusCaps.min,
                max: focusCaps.max,
                step: focusCaps.step,
                value:
                  this.currentFocusDistance !== null
                    ? this.currentFocusDistance
                    : focusCaps.defaultValue,
              }
            : null,
        pointsOfInterestSupported: Boolean(focusCaps && focusCaps.pointsOfInterestSupported),
        zoomSupported: Boolean(zoomCaps),
        zoom: zoomCaps
          ? {
              min: zoomCaps.min,
              max: zoomCaps.max,
              step: zoomCaps.step,
              value: this.currentZoom,
            }
          : null,
        camerasCount: this.availableCameras.length,
        currentCameraIndex: this.currentCameraIndex,
        currentCameraLabel:
          this.currentCameraIndex >= 0 && this.availableCameras[this.currentCameraIndex]
            ? this.availableCameras[this.currentCameraIndex].label || ""
            : "",
      });
    }

    _getActiveVideoTrack() {
      try {
        const mount = global.document && global.document.getElementById(this.elementId);
        const video = mount && mount.querySelector("video");
        const stream = video && video.srcObject;
        if (stream && typeof stream.getVideoTracks === "function") {
          const tracks = stream.getVideoTracks();
          if (tracks && tracks.length > 0) return tracks[0];
        }
      } catch (_) {
        // Ignorar
      }
      return null;
    }

    async _applyTrackAdvanced(advancedObj) {
      const track = this._getActiveVideoTrack();
      if (track && typeof track.applyConstraints === "function") {
        try {
          await track.applyConstraints({ advanced: [advancedObj] });
          return true;
        } catch (_) {
          // Intentar fallback vía html5-qrcode
        }
      }
      if (this.instance && typeof this.instance.applyVideoConstraints === "function") {
        try {
          await this.instance.applyVideoConstraints({ advanced: [advancedObj] });
          return true;
        } catch (_) {
          // No soportado por el navegador/sensor
        }
      }
      return false;
    }

    _clearRefocusTimer() {
      if (this._refocusTimer) {
        clearTimeout(this._refocusTimer);
        this._refocusTimer = null;
      }
    }

    async _inspectAndInitCapabilities(attemptId) {
      const track = this._getActiveVideoTrack();
      const caps =
        track && typeof track.getCapabilities === "function" ? track.getCapabilities() || {} : {};
      const settings =
        track && typeof track.getSettings === "function" ? track.getSettings() || {} : {};

      // Resolución real del visor
      const mount = global.document && global.document.getElementById(this.elementId);
      const video = mount && mount.querySelector("video");
      const rw = (video && video.videoWidth) || settings.width || 0;
      const rh = (video && video.videoHeight) || settings.height || 0;
      this.resolution = rw > 0 && rh > 0 ? `${rw}×${rh}` : "";

      // Enfoque
      const focusModes = Array.isArray(caps.focusMode) ? caps.focusMode : [];
      const autoSupported = focusModes.includes("continuous") || focusModes.includes("single-shot");
      const hasFocusRange = Boolean(
        caps.focusDistance &&
          Number.isFinite(caps.focusDistance.min) &&
          Number.isFinite(caps.focusDistance.max) &&
          caps.focusDistance.max > caps.focusDistance.min
      );
      const manualSupported = focusModes.includes("manual") && hasFocusRange;
      const pointsOfInterestSupported = Boolean(caps.pointsOfInterest);

      if (manualSupported) {
        const min = caps.focusDistance.min;
        const max = caps.focusDistance.max;
        const step = caps.focusDistance.step || (max - min) / 40;
        const defaultValue = Number.isFinite(settings.focusDistance)
          ? Math.min(max, Math.max(min, settings.focusDistance))
          : min + (max - min) * 0.3;
        this.focusCapabilities = {
          modes: focusModes,
          autoSupported,
          manualSupported: true,
          pointsOfInterestSupported,
          min,
          max,
          step,
          defaultValue,
        };
        this.currentFocusDistance = defaultValue;
      } else {
        this.focusCapabilities = {
          modes: focusModes,
          autoSupported,
          manualSupported: false,
          pointsOfInterestSupported,
        };
        this.currentFocusDistance = null;
      }

      // Activar enfoque continuo automático de inmediato si el sensor lo soporta
      this.focusMode = "auto";
      if (focusModes.includes("continuous")) {
        await this._applyTrackAdvanced({ focusMode: "continuous" });
      }

      // Zoom
      if (
        caps.zoom &&
        Number.isFinite(caps.zoom.min) &&
        Number.isFinite(caps.zoom.max) &&
        caps.zoom.max > caps.zoom.min
      ) {
        const zMin = caps.zoom.min;
        const zMax = Math.max(zMin, Math.min(caps.zoom.max, 4));
        const zStep = caps.zoom.step || 0.1;
        const zVal = Number.isFinite(settings.zoom)
          ? Math.min(zMax, Math.max(zMin, settings.zoom))
          : zMin;
        this.zoomCapabilities = { min: zMin, max: zMax, step: zStep };
        this.currentZoom = zVal;
      } else {
        this.zoomCapabilities = null;
        this.currentZoom = 1;
      }

      // Linterna
      this.torchSupported = Boolean(caps.torch);
      this._detectTorchSupport();

      if (attemptId !== this._attemptId) return;

      // Resolver lista de lentes disponibles sin bloquear el encendido
      if (settings.deviceId) {
        this.currentCameraId = settings.deviceId;
      }
      this._emitCapabilities();

      if (global.Html5Qrcode && typeof global.Html5Qrcode.getCameras === "function") {
        try {
          if (this.availableCameras.length === 0) {
            const cams = await global.Html5Qrcode.getCameras();
            if (attemptId !== this._attemptId) return;
            if (Array.isArray(cams) && cams.length > 0) {
              this.availableCameras = cams;
            }
          }
          if (this.availableCameras.length > 0) {
            const matchIdx = this.currentCameraId
              ? this.availableCameras.findIndex((c) => c.id === this.currentCameraId)
              : -1;
            if (matchIdx >= 0) {
              this.currentCameraIndex = matchIdx;
            } else if (this.currentCameraIndex < 0) {
              const rearIdx = this.availableCameras.findIndex((c) =>
                /back|rear|traser|environment/i.test(c.label || "")
              );
              this.currentCameraIndex = rearIdx >= 0 ? rearIdx : 0;
              this.currentCameraId = this.availableCameras[this.currentCameraIndex].id;
            }
          }
          this._emitCapabilities();
        } catch (_) {
          // Ignorar errores de enumeración tardía
        }
      }
    }

    _formatErrorDisplay(err) {
      const info = extractErrorInfo(err);
      const raw = `${info.name}: ${info.message}`;
      let hint =
        "No se pudo iniciar el video en vivo. Usa «Capturar código con cámara nativa» o escribe el código abajo.";

      if (/NotAllowedError|PermissionDenied/i.test(raw)) {
        hint =
          "Permiso de cámara denegado. Habilita la cámara en los permisos del navegador o usa «Capturar código con cámara nativa» abajo.";
      } else if (/NotReadableError|TrackStartError|Could not start video source/i.test(raw)) {
        hint =
          "La cámara está ocupada o bloqueada por el sistema. Cierra otras apps que usen la cámara, pulsa «Reintentar cámara» o usa «Capturar código con cámara nativa».";
      } else if (/OverconstrainedError|ConstraintNotSatisfied/i.test(raw)) {
        hint =
          "La configuración de cámara solicitada no es compatible con este dispositivo. Pulsa «Reintentar cámara» o usa «Capturar código con cámara nativa».";
      } else if (/NotFoundError|DevicesNotFound|Requested device not found/i.test(raw)) {
        hint =
          "No se detectó ninguna cámara disponible. Usa «Capturar código con cámara nativa» o captura el código manualmente abajo.";
      } else if (/TimeoutError|VideoFrameError/i.test(raw)) {
        hint =
          "El visor no recibió imagen de la cámara en vivo. Pulsa «Reintentar cámara» o usa «Capturar código con cámara nativa» abajo.";
      }

      return {
        message: hint,
        errorDetail: `${info.name}: ${info.message}`,
      };
    }

    async _diagnoseGetUserMediaError() {
      const md = global.navigator && global.navigator.mediaDevices;
      if (!md || typeof md.getUserMedia !== "function") {
        const e = new Error("navigator.mediaDevices.getUserMedia no está disponible.");
        e.name = "NotSupportedError";
        return e;
      }
      try {
        const stream = await withTimeout(
          md.getUserMedia({ video: true, audio: false }),
          4500,
          "La cámara no respondió al diagnóstico."
        );
        if (stream && typeof stream.getTracks === "function") {
          stream.getTracks().forEach((t) => t.stop());
        }
        return null;
      } catch (diagErr) {
        return diagErr;
      }
    }

    _normalizeVideoStyles(mount, video) {
      try {
        if (mount && mount.style) {
          mount.style.width = "100%";
          mount.style.height = "100%";
          mount.style.padding = "0";
          mount.style.margin = "0";
          mount.style.border = "none";
        }
        if (mount && typeof mount.querySelectorAll === "function") {
          mount.querySelectorAll("div").forEach((div) => {
            if (!div || div.id === "qr-shaded-region" || !div.style) return;
            div.style.width = "100%";
            div.style.height = "100%";
            div.style.padding = "0";
            div.style.margin = "0";
            div.style.border = "none";
          });
        }
        if (video && video.style) {
          video.style.width = "100%";
          video.style.height = "100%";
          video.style.maxHeight = "none";
          video.style.padding = "0";
          video.style.margin = "0";
          video.style.display = "block";
          video.style.objectFit = "cover";
        }
      } catch (_) {
        // Ignorar en entornos mock sin style
      }
    }

    async _ensureVideoRendering(attemptId) {
      const mount = global.document && global.document.getElementById(this.elementId);
      if (!mount) return;
      const deadline = Date.now() + VIDEO_READY_TIMEOUT_MS;

      while (Date.now() < deadline) {
        if (attemptId !== this._attemptId) return;
        const video = mount.querySelector("video");
        if (video) {
          video.muted = true;
          video.playsInline = true;
          video.autoplay = true;
          video.setAttribute("playsinline", "true");
          video.setAttribute("webkit-playsinline", "true");
          video.setAttribute("muted", "");
          this._normalizeVideoStyles(mount, video);
          if (video.paused) {
            video.play().catch(() => {});
          }
          if (video.videoWidth > 0 && video.readyState >= 2) {
            return;
          }
        }
        await delay(150);
      }

      const video = mount.querySelector("video");
      if (!video || video.videoWidth === 0) {
        const err = new Error("La cámara abrió pero no envió imagen (videoWidth = 0).");
        err.name = "VideoFrameError";
        throw err;
      }
    }

    async _createNativeBarcodeDetector() {
      if (typeof global.BarcodeDetector !== "function") return null;
      if (this._nativeDetector) return this._nativeDetector;

      let formats = NATIVE_BARCODE_FORMATS;
      try {
        if (typeof global.BarcodeDetector.getSupportedFormats === "function") {
          const supported = await global.BarcodeDetector.getSupportedFormats();
          if (Array.isArray(supported) && supported.length > 0) {
            const filtered = NATIVE_BARCODE_FORMATS.filter((f) => supported.includes(f));
            if (filtered.length > 0) formats = filtered;
          }
        }
      } catch (_) {
        // Usar lista por defecto si getSupportedFormats falla
      }

      try {
        this._nativeDetector = new global.BarcodeDetector({ formats });
        return this._nativeDetector;
      } catch (_) {
        try {
          this._nativeDetector = new global.BarcodeDetector();
          return this._nativeDetector;
        } catch (_) {
          return null;
        }
      }
    }

    _stopParallelLiveDetection() {
      if (this._nativeRafId !== null) {
        try {
          if (typeof global.cancelAnimationFrame === "function") {
            global.cancelAnimationFrame(this._nativeRafId);
          }
        } catch (_) {
          // Ignorar
        }
        this._nativeRafId = null;
      }
      if (this._nativeIntervalId !== null) {
        clearInterval(this._nativeIntervalId);
        this._nativeIntervalId = null;
      }
      if (this._hdAssistIntervalId !== null) {
        clearInterval(this._hdAssistIntervalId);
        this._hdAssistIntervalId = null;
      }
      this._hdCanvas = null;
    }

    async _startParallelLiveDetection(onSuccess, attemptId) {
      this._stopParallelLiveDetection();
      if (attemptId !== this._attemptId || !this.isRunning) return;

      const getReadyVideo = () => {
        const mount = global.document && global.document.getElementById(this.elementId);
        const video = mount && mount.querySelector("video");
        if (!video || video.videoWidth <= 0 || video.readyState < 2) return null;
        return video;
      };

      // 1. Bucle paralelo con BarcodeDetector nativo del navegador sobre el <video> completo
      const detector = await this._createNativeBarcodeDetector();
      if (attemptId !== this._attemptId || !this.isRunning) return;

      if (detector) {
        let nativeBusy = false;
        let lastTick = 0;

        const runNativeTick = async () => {
          if (nativeBusy || !this.isRunning || this.isHandlingScan || attemptId !== this._attemptId) {
            return;
          }
          const video = getReadyVideo();
          if (!video) return;

          nativeBusy = true;
          try {
            const found = await detector.detect(video);
            if (
              attemptId === this._attemptId &&
              this.isRunning &&
              !this.isHandlingScan &&
              Array.isArray(found) &&
              found.length > 0 &&
              found[0] &&
              found[0].rawValue
            ) {
              const code = String(found[0].rawValue).trim();
              if (code) {
                this._stopParallelLiveDetection();
                await onSuccess(code);
              }
            }
          } catch (_) {
            // Ignorar errores transitorios de frame
          } finally {
            nativeBusy = false;
          }
        };

        if (typeof global.requestAnimationFrame === "function") {
          const rafLoop = (ts) => {
            if (!this.isRunning || this.isHandlingScan || attemptId !== this._attemptId) {
              this._nativeRafId = null;
              return;
            }
            if (ts - lastTick >= NATIVE_SCAN_INTERVAL_MS) {
              lastTick = ts;
              runNativeTick();
            }
            this._nativeRafId = global.requestAnimationFrame(rafLoop);
          };
          this._nativeRafId = global.requestAnimationFrame(rafLoop);
        } else {
          this._nativeIntervalId = setInterval(runNativeTick, NATIVE_SCAN_INTERVAL_MS);
        }
      }

      // 2. Asistente paralelo de franja horizontal HD (clave en iPhone/Safari sin BarcodeDetector nativo,
      // donde html5-qrcode reduce el canvas de ZXing al ancho CSS del visor y difumina barras EAN-13)
      if (
        this.instance &&
        this.instance.qrcode &&
        typeof this.instance.qrcode.decodeAsync === "function" &&
        global.document &&
        typeof global.document.createElement === "function"
      ) {
        let hdBusy = false;
        let hdTick = 0;

        this._hdAssistIntervalId = setInterval(async () => {
          if (hdBusy || !this.isRunning || this.isHandlingScan || attemptId !== this._attemptId) {
            return;
          }
          const video = getReadyVideo();
          if (!video || video.videoWidth < 320 || !this.instance || !this.instance.qrcode) return;

          hdBusy = true;
          hdTick += 1;
          try {
            const vw = video.videoWidth;
            const vh = video.videoHeight || Math.round((vw * 9) / 16);
            const sw = Math.max(64, Math.round(vw * 0.85));
            const sh = Math.max(48, Math.round(vh * 0.42));
            const sx = Math.max(0, Math.round((vw - sw) / 2));
            const sy = Math.max(0, Math.round((vh - sh) / 2));
            const scale = Math.min(1, 960 / sw);
            const dw = Math.max(64, Math.round(sw * scale));
            const dh = Math.max(48, Math.round(sh * scale));

            if (!this._hdCanvas) {
              this._hdCanvas = global.document.createElement("canvas");
            }
            const canvas = this._hdCanvas;
            if (canvas.width !== dw) canvas.width = dw;
            if (canvas.height !== dh) canvas.height = dh;

            const ctx = canvas.getContext("2d", { willReadFrequently: true });
            if (!ctx) return;

            ctx.drawImage(video, sx, sy, sw, sh, 0, 0, dw, dh);

            // Alternar contraste mejorado para barras tenues o con reflejo en etiquetas veterinarias
            if (hdTick % 2 === 0) {
              try {
                const frame = ctx.getImageData(0, 0, dw, dh);
                const d = frame.data;
                const factor = 1.5;
                for (let i = 0; i < d.length; i += 4) {
                  const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
                  const boosted = Math.max(0, Math.min(255, (gray - 128) * factor + 128));
                  d[i] = boosted;
                  d[i + 1] = boosted;
                  d[i + 2] = boosted;
                }
                ctx.putImageData(frame, 0, 0);
              } catch (_) {
                // Continuar sin contraste si el contexto no permite getImageData
              }
            }

            const decoded = await this.instance.qrcode.decodeAsync(canvas);
            const code = decoded && decoded.text ? String(decoded.text).trim() : "";
            if (code && attemptId === this._attemptId && this.isRunning && !this.isHandlingScan) {
              this._stopParallelLiveDetection();
              await onSuccess(code);
            }
          } catch (_) {
            // Sin código legible en este cuadro
          } finally {
            hdBusy = false;
          }
        }, HD_ASSIST_INTERVAL_MS);
      }
    }

    async _startSingleStrategy(cameraArg, config, onSuccess, attemptId) {
      await this._stopInternal();
      if (attemptId !== this._attemptId) return false;

      const mount = global.document && global.document.getElementById(this.elementId);
      if (mount) mount.innerHTML = "";

      const formatsToSupport = this._getSupportedFormats();
      this.instance = new global.Html5Qrcode(this.elementId, {
        formatsToSupport,
        experimentalFeatures: {
          useBarCodeDetectorIfSupported: true,
        },
        useBarCodeDetectorIfSupported: true,
        verbose: false,
      });

      await withTimeout(
        this.instance.start(cameraArg, config, onSuccess, () => {}),
        CAMERA_START_TIMEOUT_MS,
        "html5-qrcode no recibió respuesta de la cámara."
      );

      if (attemptId !== this._attemptId) {
        await this._stopInternal();
        return false;
      }

      await this._ensureVideoRendering(attemptId);
      return attemptId === this._attemptId;
    }

    async start({ onDetected, onStatusChange, onTorchSupport, onCapabilitiesChange, preferredCameraId }) {
      const attemptId = ++this._attemptId;
      this.onDetected = onDetected;
      this.onStatusChange = onStatusChange;
      this.onTorchSupport = onTorchSupport;
      this.onCapabilitiesChange = onCapabilitiesChange;
      this.isHandlingScan = false;
      this.torchEnabled = false;
      this.torchSupported = false;

      if (typeof this.onTorchSupport === "function") {
        this.onTorchSupport(false, false);
      }

      await this._stopInternal();
      if (attemptId !== this._attemptId) return;

      if (!global.Html5Qrcode) {
        this._emitStatus(
          "error",
          "No se cargó la librería de escaneo. Usa captura manual o recarga la app.",
          "ReferenceError: Html5Qrcode no disponible"
        );
        return;
      }

      if (global.isSecureContext === false) {
        this._emitStatus(
          "error",
          "La cámara en vivo requiere abrir la app en HTTPS. Abre la URL segura o usa «Capturar código con cámara nativa» abajo.",
          "SecurityError: Contexto no seguro (se requiere HTTPS)"
        );
        return;
      }

      if (
        !global.navigator ||
        !global.navigator.mediaDevices ||
        typeof global.navigator.mediaDevices.getUserMedia !== "function"
      ) {
        this._emitStatus(
          "error",
          "Este navegador no soporta streaming de cámara (mediaDevices.getUserMedia). Usa «Capturar código con cámara nativa» abajo.",
          "NotSupportedError: navigator.mediaDevices.getUserMedia no está disponible"
        );
        return;
      }

      this.isStarting = true;
      const savedCamera = !preferredCameraId ? loadPreferredCamera() : null;
      this._emitStatus(
        "starting",
        preferredCameraId
          ? "Cambiando de lente…"
          : savedCamera
          ? "Abriendo último lente usado…"
          : "Iniciando cámara trasera HD…"
      );

      try {
        const baseConfig = {
          fps: 15,
          qrbox: computeBarcodeQrbox,
          experimentalFeatures: {
            useBarCodeDetectorIfSupported: true,
          },
        };

        const onSuccess = async (decodedText) => {
          if (this.isHandlingScan) return;
          const cleanCode = String(decodedText || "").trim();
          if (!cleanCode) return;

          this.isHandlingScan = true;
          this._stopParallelLiveDetection();
          this._playBeep();
          await this.stop();
          if (typeof this.onDetected === "function") {
            this.onDetected(cleanCode);
          }
        };

        const startByCameraId = async (camId) => {
          let ok = false;
          try {
            ok = await this._startSingleStrategy(
              camId,
              {
                ...baseConfig,
                videoConstraints: {
                  deviceId: { exact: camId },
                  width: { ideal: 1920 },
                  height: { ideal: 1080 },
                },
              },
              onSuccess,
              attemptId
            );
          } catch (prefErr) {
            lastError = prefErr;
            if (isPermissionDeniedError(prefErr)) throw prefErr;
          }

          if (!ok && attemptId === this._attemptId) {
            try {
              ok = await this._startSingleStrategy(camId, baseConfig, onSuccess, attemptId);
            } catch (prefFallbackErr) {
              lastError = prefFallbackErr;
              if (isPermissionDeniedError(prefFallbackErr)) throw prefFallbackErr;
            }
          }
          return ok;
        };

        let lastError = null;
        let started = false;

        if (preferredCameraId) {
          // Cambio manual de lente: intentar primero en HD, luego sin restricciones de resolución
          started = await startByCameraId(preferredCameraId);

          if (started) {
            this.currentCameraId = preferredCameraId;
            const foundIdx = this.availableCameras.findIndex((c) => c.id === preferredCameraId);
            if (foundIdx >= 0) {
              this.currentCameraIndex = foundIdx;
              savePreferredCamera({
                id: preferredCameraId,
                label: this.availableCameras[foundIdx].label || "",
                index: foundIdx,
              });
            }
          }
        } else {
          // Paso 0: Intentar primero el último lente guardado en localStorage (ej. "Lente 3/8")
          if (savedCamera && attemptId === this._attemptId) {
            let targetCam = null;
            if (
              this.availableCameras.length === 0 &&
              global.Html5Qrcode &&
              typeof global.Html5Qrcode.getCameras === "function"
            ) {
              try {
                const listed = await withTimeout(
                  global.Html5Qrcode.getCameras(),
                  4500,
                  "Tiempo agotado al leer lentes guardados."
                );
                if (attemptId !== this._attemptId) return;
                if (Array.isArray(listed) && listed.length > 0) {
                  this.availableCameras = listed;
                }
              } catch (_) {
                // Continuar con savedCamera.id o estrategias estándar
              }
            }

            targetCam = resolvePreferredCamera(this.availableCameras, savedCamera);
            const rememberedId = targetCam ? targetCam.id : savedCamera.id;
            if (rememberedId) {
              started = await startByCameraId(rememberedId);
              if (started) {
                this.currentCameraId = rememberedId;
                const resolvedIdx = this.availableCameras.findIndex((c) => c.id === rememberedId);
                if (resolvedIdx >= 0) {
                  this.currentCameraIndex = resolvedIdx;
                  savePreferredCamera({
                    id: rememberedId,
                    label: this.availableCameras[resolvedIdx].label || savedCamera.label || "",
                    index: resolvedIdx,
                  });
                }
              }
            }
          }

          // Estrategia A: cámara trasera exacta en HD 1080p
          if (!started && attemptId === this._attemptId) {
            try {
              started = await this._startSingleStrategy(
                { facingMode: { exact: "environment" } },
                {
                  ...baseConfig,
                  videoConstraints: {
                    facingMode: { exact: "environment" },
                    width: { ideal: 1920 },
                    height: { ideal: 1080 },
                  },
                },
                onSuccess,
                attemptId
              );
            } catch (errA) {
              lastError = errA;
              if (isPermissionDeniedError(errA)) throw errA;
            }
          }

          // Estrategia B: facingMode ideal ("environment") en HD 1080p
          if (!started && attemptId === this._attemptId) {
            this._emitStatus("starting", "Probando cámara trasera compatible HD…");
            try {
              started = await this._startSingleStrategy(
                { facingMode: "environment" },
                {
                  ...baseConfig,
                  videoConstraints: {
                    facingMode: { ideal: "environment" },
                    width: { ideal: 1920 },
                    height: { ideal: 1080 },
                  },
                },
                onSuccess,
                attemptId
              );
            } catch (errB) {
              lastError = errB;
              if (isPermissionDeniedError(errB)) throw errB;
            }
          }

          // Estrategia C: facingMode ideal sin forzar 1080p (tablets Android antiguas)
          if (!started && attemptId === this._attemptId) {
            this._emitStatus("starting", "Probando resolución estándar…");
            try {
              started = await this._startSingleStrategy(
                { facingMode: "environment" },
                {
                  ...baseConfig,
                  videoConstraints: { facingMode: { ideal: "environment" } },
                },
                onSuccess,
                attemptId
              );
            } catch (errC) {
              lastError = errC;
              if (isPermissionDeniedError(errC)) throw errC;
            }
          }

          // Estrategia D: Enumerar cámaras con Html5Qrcode.getCameras() y probar trasera o primera disponible
          if (!started && attemptId === this._attemptId) {
            this._emitStatus("starting", "Buscando cámaras disponibles en el dispositivo…");
            let cameras = [];
            try {
              cameras = await withTimeout(
                global.Html5Qrcode.getCameras(),
                CAMERA_START_TIMEOUT_MS,
                "No se pudieron listar las cámaras del dispositivo."
              );
            } catch (enumErr) {
              lastError = enumErr;
            }

            if (cameras && cameras.length > 0 && attemptId === this._attemptId) {
              this.availableCameras = cameras;
              const rear = cameras.find((c) => /back|rear|traser|environment/i.test(c.label || ""));
              const ordered = rear
                ? [rear, ...cameras.filter((c) => c.id !== rear.id)]
                : cameras;

              for (const cam of ordered) {
                if (attemptId !== this._attemptId) return;
                try {
                  started = await this._startSingleStrategy(cam.id, baseConfig, onSuccess, attemptId);
                  if (started) {
                    this.currentCameraId = cam.id;
                    this.currentCameraIndex = cameras.findIndex((c) => c.id === cam.id);
                    break;
                  }
                } catch (camErr) {
                  lastError = camErr;
                  if (isPermissionDeniedError(camErr)) throw camErr;
                }
              }
            }
          }
        }

        if (attemptId !== this._attemptId) return;

        if (!started) {
          if (!isKnownDomCameraError(lastError)) {
            const diagErr = await this._diagnoseGetUserMediaError();
            if (diagErr) lastError = diagErr;
          }
          throw lastError || new Error("No se pudo iniciar ninguna cámara disponible.");
        }

        this.isRunning = true;
        this.isStarting = false;
        this._emitStatus("active", "", "");
        this._startParallelLiveDetection(onSuccess, attemptId);
        await this._inspectAndInitCapabilities(attemptId);
      } catch (err) {
        if (attemptId !== this._attemptId) return;
        this.isRunning = false;
        this.isStarting = false;
        await this._stopInternal();
        const display = this._formatErrorDisplay(err);
        this._emitStatus("error", display.message, display.errorDetail);
      }
    }

    async setFocusMode(mode) {
      if (!this.isRunning) return false;
      this._clearRefocusTimer();
      const target = mode === "manual" ? "manual" : "auto";
      const caps = this.focusCapabilities;

      if (target === "manual") {
        if (!caps || !caps.manualSupported) return false;
        const dist =
          this.currentFocusDistance !== null ? this.currentFocusDistance : caps.defaultValue;
        const ok = await this._applyTrackAdvanced({ focusMode: "manual", focusDistance: dist });
        if (ok) {
          this.focusMode = "manual";
          this.currentFocusDistance = dist;
          this._emitCapabilities();
        }
        return ok;
      }

      // Auto
      this.focusMode = "auto";
      const modes = caps && Array.isArray(caps.modes) ? caps.modes : [];
      if (modes.includes("continuous")) {
        await this._applyTrackAdvanced({ focusMode: "continuous" });
      } else if (modes.includes("single-shot")) {
        await this._applyTrackAdvanced({ focusMode: "single-shot" });
      }
      this._emitCapabilities();
      return true;
    }

    async setFocusDistance(distanceVal) {
      if (!this.isRunning) return false;
      const caps = this.focusCapabilities;
      if (!caps || !caps.manualSupported) return false;

      const parsed = Number(distanceVal);
      if (!Number.isFinite(parsed)) return false;
      const clamped = Math.min(caps.max, Math.max(caps.min, parsed));

      this._clearRefocusTimer();
      this.focusMode = "manual";
      this.currentFocusDistance = clamped;
      this._emitCapabilities();

      if (this._applyingConstraint) {
        this._pendingFocusDistance = clamped;
        return true;
      }

      this._applyingConstraint = true;
      let ok = false;
      try {
        ok = await this._applyTrackAdvanced({ focusMode: "manual", focusDistance: clamped });
        while (this._pendingFocusDistance !== null && this.isRunning) {
          const nextDist = this._pendingFocusDistance;
          this._pendingFocusDistance = null;
          ok = await this._applyTrackAdvanced({ focusMode: "manual", focusDistance: nextDist });
        }
      } finally {
        this._applyingConstraint = false;
      }
      return ok;
    }

    async triggerTapFocus(nx = 0.5, ny = 0.5) {
      if (!this.isRunning) {
        return { supported: false, mode: "inactive", note: "" };
      }

      const x = Math.min(0.95, Math.max(0.05, Number.isFinite(nx) ? nx : 0.5));
      const y = Math.min(0.95, Math.max(0.05, Number.isFinite(ny) ? ny : 0.5));

      try {
        if (global.navigator && typeof global.navigator.vibrate === "function") {
          global.navigator.vibrate(20);
        }
      } catch (_) {
        // Ignorar
      }

      if (this.focusMode === "manual") {
        return {
          supported: true,
          mode: "manual",
          note: "Enfoque manual activo (usa el deslizador o vuelve a Auto)",
        };
      }

      const caps = this.focusCapabilities;
      const modes = caps && Array.isArray(caps.modes) ? caps.modes : [];
      this._clearRefocusTimer();

      const scheduleContinuousRestore = () => {
        if (!modes.includes("continuous")) return;
        this._refocusTimer = setTimeout(() => {
          this._refocusTimer = null;
          if (this.isRunning && this.focusMode === "auto") {
            this._applyTrackAdvanced({ focusMode: "continuous" });
          }
        }, 1200);
      };

      if (caps && caps.pointsOfInterestSupported && modes.includes("single-shot")) {
        const ok = await this._applyTrackAdvanced({
          pointsOfInterest: [{ x, y }],
          focusMode: "single-shot",
        });
        if (ok) {
          scheduleContinuousRestore();
          return { supported: true, mode: "poi", note: "Enfocando en ese punto…" };
        }
      }

      if (modes.includes("single-shot")) {
        const ok = await this._applyTrackAdvanced({ focusMode: "single-shot" });
        if (ok) {
          scheduleContinuousRestore();
          return { supported: true, mode: "single-shot", note: "Reenfocando lente…" };
        }
      }

      if (modes.includes("continuous")) {
        const ok = await this._applyTrackAdvanced({ focusMode: "continuous" });
        if (ok) {
          return { supported: true, mode: "continuous", note: "Enfoque automático activo" };
        }
      }

      return {
        supported: false,
        mode: "os-auto",
        note: "Enfoque del sistema · Mantén a 15–20 cm o usa Zoom",
      };
    }

    async setZoom(zoomVal) {
      if (!this.isRunning || !this.zoomCapabilities) return false;
      const parsed = Number(zoomVal);
      if (!Number.isFinite(parsed)) return false;
      const { min, max } = this.zoomCapabilities;
      const clamped = Math.min(max, Math.max(min, Math.round(parsed * 10) / 10));
      const ok = await this._applyTrackAdvanced({ zoom: clamped });
      if (ok) {
        this.currentZoom = clamped;
        this._emitCapabilities();
      }
      return ok;
    }

    async switchCamera() {
      if (this.availableCameras.length < 2 && global.Html5Qrcode && typeof global.Html5Qrcode.getCameras === "function") {
        try {
          const cams = await global.Html5Qrcode.getCameras();
          if (Array.isArray(cams) && cams.length > 0) {
            this.availableCameras = cams;
          }
        } catch (_) {
          return false;
        }
      }
      if (this.availableCameras.length < 2) return false;

      const nextIndex = (this.currentCameraIndex + 1) % this.availableCameras.length;
      const nextCam = this.availableCameras[nextIndex];
      this.currentCameraIndex = nextIndex;
      savePreferredCamera({
        id: nextCam.id,
        label: nextCam.label || "",
        index: nextIndex,
      });
      await this.start({
        onDetected: this.onDetected,
        onStatusChange: this.onStatusChange,
        onTorchSupport: this.onTorchSupport,
        onCapabilitiesChange: this.onCapabilitiesChange,
        preferredCameraId: nextCam.id,
      });
      return true;
    }

    async _tryBarcodeDetector(source) {
      if (!source) return "";
      try {
        const detector = await this._createNativeBarcodeDetector();
        if (!detector) return "";
        const found = await detector.detect(source);
        if (found && found.length > 0 && found[0] && found[0].rawValue) {
          return String(found[0].rawValue).trim();
        }
      } catch (_) {
        // Fallback a ZXing
      }
      return "";
    }

    async _tryHtml5ScanFile(file) {
      if (!global.Html5Qrcode || !file) return { text: "", error: null };
      const mount = global.document && global.document.getElementById(this.elementId);
      if (mount) mount.innerHTML = "";
      const fileScanner = new global.Html5Qrcode(this.elementId, {
        formatsToSupport: this._getSupportedFormats(),
        experimentalFeatures: {
          useBarCodeDetectorIfSupported: true,
        },
        useBarCodeDetectorIfSupported: true,
        verbose: false,
      });
      try {
        const text = await fileScanner.scanFile(file, false);
        return { text: String(text || "").trim(), error: null };
      } catch (err) {
        return { text: "", error: err };
      } finally {
        try {
          fileScanner.clear();
        } catch (_) {
          // Ignorar
        }
      }
    }

    async scanImageFile(file, { onDetected, onStatusChange }) {
      if (!file) return;
      const attemptId = ++this._attemptId;
      this.onDetected = onDetected;
      this.onStatusChange = onStatusChange;
      this.isHandlingScan = false;

      await this._stopInternal();
      if (attemptId !== this._attemptId) return;

      this._emitStatus("starting", "Analizando foto del código…", "");

      let decodedText = "";
      let lastErr = null;
      let imgData = null;

      try {
        imgData = await loadImageSource(file);

        // Paso 1: BarcodeDetector nativo (instantáneo en Chrome/Android)
        if (imgData && imgData.source) {
          decodedText = await this._tryBarcodeDetector(imgData.source);
        }

        // Paso 2: Variantes optimizadas para fotos de alta resolución (12MP–48MP de iPhone/Android)
        if (!decodedText && imgData && global.document && typeof global.document.createElement === "function") {
          const variants = [
            { label: "full-1280.jpg", maxDim: 1280, cropW: 1, cropH: 1, rotate90: false, highContrast: false },
            { label: "band-1280.jpg", maxDim: 1280, cropW: 0.94, cropH: 0.38, rotate90: false, highContrast: true },
            { label: "center-1100.jpg", maxDim: 1100, cropW: 0.8, cropH: 0.58, rotate90: false, highContrast: false },
            { label: "center-contrast.jpg", maxDim: 1100, cropW: 0.82, cropH: 0.62, rotate90: false, highContrast: true },
            { label: "rot90-1280.jpg", maxDim: 1280, cropW: 1, cropH: 1, rotate90: true, highContrast: false },
            { label: "rot90-contrast.jpg", maxDim: 1100, cropW: 0.8, cropH: 0.62, rotate90: true, highContrast: true },
            { label: "full-800.jpg", maxDim: 800, cropW: 1, cropH: 1, rotate90: false, highContrast: true },
          ];

          for (const v of variants) {
            if (attemptId !== this._attemptId) return;
            const canvas = renderCandidateCanvas(imgData, v);
            if (!canvas) continue;

            if (!decodedText) {
              decodedText = await this._tryBarcodeDetector(canvas);
            }
            if (!decodedText) {
              const candidateFile = await canvasToFile(canvas, v.label);
              if (candidateFile) {
                const res = await this._tryHtml5ScanFile(candidateFile);
                if (res.text) decodedText = res.text;
                else if (res.error) lastErr = res.error;
              }
            }
            if (decodedText) break;
          }
        }

        // Paso 3: Fallback directo sobre el archivo original (ej. entornos sin Canvas)
        if (!decodedText && attemptId === this._attemptId) {
          const res = await this._tryHtml5ScanFile(file);
          if (res.text) decodedText = res.text;
          else if (res.error) lastErr = res.error;
        }
      } catch (err) {
        lastErr = err;
      } finally {
        if (imgData && typeof imgData.cleanup === "function") {
          imgData.cleanup();
        }
      }

      if (attemptId !== this._attemptId) return;

      const cleanCode = String(decodedText || "").trim();
      if (cleanCode) {
        this._playBeep();
        if (typeof this.onDetected === "function") {
          this.onDetected(cleanCode);
        }
        return;
      }

      const info = extractErrorInfo(
        lastErr || new Error("No se encontró un código de barras o QR legible en la imagen.")
      );
      this._emitStatus(
        "error",
        "No se detectó ningún código en la foto. Toma la foto más cerca, con el código bien enfocado y sin reflejos de luz, o escríbelo abajo.",
        `${info.name}: ${info.message}`
      );
    }

    _detectTorchSupport() {
      try {
        if (!this.instance || !this.isRunning) return;
        const capabilities =
          typeof this.instance.getRunningTrackCameraCapabilities === "function"
            ? this.instance.getRunningTrackCameraCapabilities()
            : null;
        const torchFeature =
          capabilities && typeof capabilities.torchFeature === "function"
            ? capabilities.torchFeature()
            : null;
        const supported = Boolean(this.torchSupported || (torchFeature && torchFeature.isSupported()));
        this.torchSupported = supported;
        if (typeof this.onTorchSupport === "function") {
          this.onTorchSupport(supported, this.torchEnabled);
        }
      } catch (_) {
        // Conservar lo detectado desde getCapabilities()
      }
    }

    async toggleTorch() {
      if (!this.isRunning || !this.torchSupported) return false;
      const next = !this.torchEnabled;
      const ok = await this._applyTrackAdvanced({ torch: next });
      if (ok) {
        this.torchEnabled = next;
        if (typeof this.onTorchSupport === "function") {
          this.onTorchSupport(true, this.torchEnabled);
        }
        this._emitCapabilities();
      }
      return this.torchEnabled;
    }

    async _stopInternal() {
      this._clearRefocusTimer();
      this._stopParallelLiveDetection();
      const inst = this.instance;
      this.instance = null;
      this.isRunning = false;
      this.isStarting = false;
      this.torchEnabled = false;
      this.torchSupported = false;
      this.focusMode = "auto";
      this.focusCapabilities = null;
      this.zoomCapabilities = null;
      this.currentZoom = 1;
      this.currentFocusDistance = null;
      this.resolution = "";
      this._pendingFocusDistance = null;
      this._applyingConstraint = false;

      if (inst) {
        try {
          const state = typeof inst.getState === "function" ? inst.getState() : 0;
          if (state === 2 || state === 3) {
            await inst.stop();
          }
        } catch (_) {
          // Ignorar errores benignos si ya estaba detenida
        }
        try {
          inst.clear();
        } catch (_) {
          // Ignorar
        }
      }

      try {
        const mount = global.document && global.document.getElementById(this.elementId);
        const vid = mount && mount.querySelector("video");
        if (vid && vid.srcObject && typeof vid.srcObject.getTracks === "function") {
          vid.srcObject.getTracks().forEach((t) => t.stop());
          vid.srcObject = null;
        }
      } catch (_) {
        // Ignorar
      }

      this._emitCapabilities();
    }

    async stop() {
      this._attemptId += 1;
      await this._stopInternal();
    }
  }

  const exported = {
    BarcodeScannerController,
    extractErrorInfo,
    isPermissionDeniedError,
    computeBarcodeQrbox,
    loadPreferredCamera,
    savePreferredCamera,
    clearPreferredCamera,
    resolvePreferredCamera,
    PREFERRED_CAMERA_STORAGE_KEY,
    NATIVE_BARCODE_FORMATS,
  };

  global.AmalahScanner = exported;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }
})(typeof window !== "undefined" ? window : globalThis);
