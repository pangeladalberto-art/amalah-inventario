/**
 * Módulo de escáner de códigos de barras y QR con cámara trasera (html5-qrcode).
 * Formatos soportados: EAN-13, EAN-8, UPC-A, Code 128 y QR.
 *
 * Mejoras de compatibilidad para tablets y celulares Android:
 * - Verificación explícita de navigator.mediaDevices?.getUserMedia con error real en pantalla.
 * - Fallback automático: facingMode exact -> facingMode ideal -> Html5Qrcode.getCameras() (primera cámara).
 * - Detección de visor en negro (timeout + verificación de videoWidth > 0 + playsinline/muted).
 * - Respaldo mediante captura de foto con cámara nativa (scanImageFile).
 */
(function (global) {
  "use strict";

  const CAMERA_START_TIMEOUT_MS = 9000;
  const VIDEO_READY_TIMEOUT_MS = 3800;

  function extractErrorInfo(err) {
    if (!err) {
      return { name: "CameraError", message: "Error desconocido al acceder a la cámara." };
    }
    if (typeof err === "string") {
      const cleaned = err.replace(/^Error getting userMedia,\s*error\s*=\s*/i, "").trim();
      const match = cleaned.match(/^([A-Za-z0-9_]+Error|DOMException)\s*[:\-]\s*(.*)$/i);
      if (match) {
        return {
          name: match[1],
          message: (match[2] || cleaned).trim(),
        };
      }
      return { name: "CameraError", message: cleaned || "Error desconocido." };
    }
    const name = err.name ? String(err.name) : "CameraError";
    const message = err.message ? String(err.message) : String(err);
    return { name, message };
  }

  function isPermissionDeniedError(err) {
    const info = extractErrorInfo(err);
    return /NotAllowedError|PermissionDeniedError|Permission dismissed|Permission denied/i.test(
      `${info.name} ${info.message}`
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

  class BarcodeScannerController {
    constructor(elementId) {
      this.elementId = elementId;
      this.instance = null;
      this.isRunning = false;
      this.isStarting = false;
      this.isHandlingScan = false;
      this.torchEnabled = false;
      this.torchSupported = false;
      this._attemptId = 0;
      this.onDetected = null;
      this.onStatusChange = null;
      this.onTorchSupport = null;
    }

    _getSupportedFormats() {
      const F = global.Html5QrcodeSupportedFormats;
      if (!F) return undefined;
      return [F.EAN_13, F.EAN_8, F.UPC_A, F.CODE_128, F.QR_CODE].filter(
        (v) => v !== undefined
      );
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

    async _preflightGetUserMedia(attemptId) {
      const md = global.navigator && global.navigator.mediaDevices;
      let stream = null;
      let firstErr = null;

      try {
        stream = await withTimeout(
          md.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false }),
          CAMERA_START_TIMEOUT_MS,
          "Tiempo de espera agotado al pedir acceso a la cámara."
        );
      } catch (err) {
        firstErr = err;
        if (isPermissionDeniedError(err)) {
          throw err;
        }
        // Segundo intento genérico (cualquier cámara disponible en la tablet)
        stream = await withTimeout(
          md.getUserMedia({ video: true, audio: false }),
          CAMERA_START_TIMEOUT_MS,
          "Tiempo de espera agotado al abrir cualquier cámara disponible."
        );
      }

      if (stream) {
        try {
          stream.getTracks().forEach((track) => track.stop());
        } catch (_) {
          // Ignorar al liberar
        }
        // Breve pausa para que el sensor Android libere el stream antes de html5-qrcode
        await delay(180);
      }

      if (attemptId !== this._attemptId) return false;
      return true;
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

    async _startSingleStrategy(cameraArg, config, onSuccess, attemptId) {
      await this._stopInternal();
      if (attemptId !== this._attemptId) return false;

      const mount = global.document && global.document.getElementById(this.elementId);
      if (mount) mount.innerHTML = "";

      const formatsToSupport = this._getSupportedFormats();
      this.instance = new global.Html5Qrcode(this.elementId, {
        formatsToSupport,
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

    async start({ onDetected, onStatusChange, onTorchSupport }) {
      const attemptId = ++this._attemptId;
      this.onDetected = onDetected;
      this.onStatusChange = onStatusChange;
      this.onTorchSupport = onTorchSupport;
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
      this._emitStatus("starting", "Solicitando acceso a la cámara…");

      try {
        // 1. Verificación explícita con getUserMedia para capturar el error real del dispositivo
        const okToContinue = await this._preflightGetUserMedia(attemptId);
        if (!okToContinue || attemptId !== this._attemptId) return;

        const baseConfig = {
          fps: 10,
          qrbox: (viewfinderWidth, viewfinderHeight) => {
            const width = Math.min(280, Math.floor(viewfinderWidth * 0.8));
            const height = Math.min(160, Math.floor(viewfinderHeight * 0.55));
            return {
              width: Math.max(150, width),
              height: Math.max(96, height),
            };
          },
          experimentalFeatures: {
            useBarCodeDetectorIfSupported: true,
          },
        };

        const onSuccess = async (decodedText) => {
          if (this.isHandlingScan) return;
          const cleanCode = String(decodedText || "").trim();
          if (!cleanCode) return;

          this.isHandlingScan = true;
          this._playBeep();
          await this.stop();
          if (typeof this.onDetected === "function") {
            this.onDetected(cleanCode);
          }
        };

        let lastError = null;
        let started = false;

        // Estrategia A: cámara trasera exacta ({ facingMode: { exact: "environment" } })
        this._emitStatus("starting", "Iniciando cámara trasera…");
        try {
          started = await this._startSingleStrategy(
            { facingMode: { exact: "environment" } },
            baseConfig,
            onSuccess,
            attemptId
          );
        } catch (errA) {
          lastError = errA;
          if (isPermissionDeniedError(errA)) throw errA;
        }

        // Estrategia B: facingMode ideal ("environment") via videoConstraints
        if (!started && attemptId === this._attemptId) {
          this._emitStatus("starting", "Probando cámara trasera compatible…");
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
          } catch (errB) {
            lastError = errB;
            if (isPermissionDeniedError(errB)) throw errB;
          }
        }

        // Estrategia C: Enumerar cámaras con Html5Qrcode.getCameras() y probar trasera o primera disponible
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
            const rear = cameras.find((c) => /back|rear|traser|environment/i.test(c.label || ""));
            const ordered = rear
              ? [rear, ...cameras.filter((c) => c.id !== rear.id)]
              : cameras;

            for (const cam of ordered) {
              if (attemptId !== this._attemptId) return;
              try {
                started = await this._startSingleStrategy(cam.id, baseConfig, onSuccess, attemptId);
                if (started) break;
              } catch (camErr) {
                lastError = camErr;
                if (isPermissionDeniedError(camErr)) throw camErr;
              }
            }
          }
        }

        if (attemptId !== this._attemptId) return;

        if (!started) {
          throw lastError || new Error("No se pudo iniciar ninguna cámara disponible.");
        }

        this.isRunning = true;
        this.isStarting = false;
        this._emitStatus("active", "", "");
        this._detectTorchSupport();
      } catch (err) {
        if (attemptId !== this._attemptId) return;
        this.isRunning = false;
        this.isStarting = false;
        await this._stopInternal();
        const display = this._formatErrorDisplay(err);
        this._emitStatus("error", display.message, display.errorDetail);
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
      let parseErr = null;

      // Intento 1: html5-qrcode scanFile
      if (global.Html5Qrcode) {
        const mount = global.document && global.document.getElementById(this.elementId);
        if (mount) mount.innerHTML = "";
        const fileScanner = new global.Html5Qrcode(this.elementId, {
          formatsToSupport: this._getSupportedFormats(),
          verbose: false,
        });
        try {
          decodedText = await fileScanner.scanFile(file, false);
        } catch (err) {
          parseErr = err;
        } finally {
          try {
            fileScanner.clear();
          } catch (_) {
            // Ignorar
          }
        }
      }

      // Intento 2: BarcodeDetector nativo (excelente en fotos de alta resolución de Android/Chrome)
      if (!decodedText && typeof global.BarcodeDetector === "function" && typeof global.createImageBitmap === "function") {
        try {
          const detector = new global.BarcodeDetector({
            formats: ["ean_13", "ean_8", "upc_a", "code_128", "qr_code"],
          });
          const bitmap = await global.createImageBitmap(file);
          try {
            const found = await detector.detect(bitmap);
            if (found && found.length > 0 && found[0].rawValue) {
              decodedText = String(found[0].rawValue).trim();
            }
          } finally {
            if (typeof bitmap.close === "function") bitmap.close();
          }
        } catch (bdErr) {
          if (!parseErr) parseErr = bdErr;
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
        parseErr || new Error("No se encontró un código de barras o QR legible en la imagen.")
      );
      this._emitStatus(
        "error",
        "No se detectó ningún código en la foto. Acerca la cámara, enfoca bien el código de barras y vuelve a intentarlo.",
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
        const supported = Boolean(torchFeature && torchFeature.isSupported());
        this.torchSupported = supported;
        if (typeof this.onTorchSupport === "function") {
          this.onTorchSupport(supported, this.torchEnabled);
        }
      } catch (_) {
        this.torchSupported = false;
      }
    }

    async toggleTorch() {
      if (!this.instance || !this.isRunning || !this.torchSupported) return false;
      try {
        const next = !this.torchEnabled;
        await this.instance.applyVideoConstraints({
          advanced: [{ torch: next }],
        });
        this.torchEnabled = next;
        if (typeof this.onTorchSupport === "function") {
          this.onTorchSupport(true, this.torchEnabled);
        }
        return this.torchEnabled;
      } catch (_) {
        return this.torchEnabled;
      }
    }

    async _stopInternal() {
      const inst = this.instance;
      this.instance = null;
      this.isRunning = false;
      this.isStarting = false;
      this.torchEnabled = false;
      this.torchSupported = false;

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

      // Liberar cualquier <video> srcObject huérfano dentro del visor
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
  };

  global.AmalahScanner = exported;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }
})(typeof window !== "undefined" ? window : globalThis);
