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
      this._attemptId = 0;
      this.onDetected = null;
      this.onStatusChange = null;
      this.onTorchSupport = null;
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
      this._emitStatus("starting", "Iniciando cámara trasera…");

      try {
        const baseConfig = {
          fps: 12,
          qrbox: (viewfinderWidth, viewfinderHeight) => {
            const width = Math.min(300, Math.floor(viewfinderWidth * 0.85));
            const height = Math.min(150, Math.floor(viewfinderHeight * 0.5));
            return {
              width: Math.max(160, width),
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
          if (!isKnownDomCameraError(lastError)) {
            const diagErr = await this._diagnoseGetUserMediaError();
            if (diagErr) lastError = diagErr;
          }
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

    async _tryBarcodeDetector(source) {
      if (typeof global.BarcodeDetector !== "function" || !source) return "";
      try {
        const detector = new global.BarcodeDetector({
          formats: [
            "ean_13",
            "ean_8",
            "upc_a",
            "upc_e",
            "code_128",
            "code_39",
            "itf",
            "qr_code",
            "data_matrix",
          ],
        });
        const found = await detector.detect(source);
        if (found && found.length > 0 && found[0].rawValue) {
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

        // Paso 2: Si tenemos Canvas + imagen cargada, probar variantes optimizadas para fotos
        // de alta resolución (12MP–48MP de iPhone/Android): redimensionado, recorte central,
        // alto contraste en escala de grises y rotación 90°.
        if (!decodedText && imgData && global.document && typeof global.document.createElement === "function") {
          const variants = [
            { label: "full-1280.jpg", maxDim: 1280, cropW: 1, cropH: 1, rotate90: false, highContrast: false },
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
