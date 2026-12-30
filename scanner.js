/**
 * Módulo de escáner de códigos de barras y QR con cámara trasera (html5-qrcode).
 * Formatos soportados: EAN-13, EAN-8, UPC-A, Code 128 y QR.
 */
(function (global) {
  "use strict";

  class BarcodeScannerController {
    constructor(elementId) {
      this.elementId = elementId;
      this.instance = null;
      this.isRunning = false;
      this.isStarting = false;
      this.isHandlingScan = false;
      this.torchEnabled = false;
      this.torchSupported = false;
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

    _emitStatus(state, message) {
      if (typeof this.onStatusChange === "function") {
        this.onStatusChange({ state, message });
      }
    }

    async start({ onDetected, onStatusChange, onTorchSupport }) {
      if (this.isStarting) return;
      this.onDetected = onDetected;
      this.onStatusChange = onStatusChange;
      this.onTorchSupport = onTorchSupport;
      this.isHandlingScan = false;
      this.torchEnabled = false;
      this.torchSupported = false;

      if (typeof this.onTorchSupport === "function") {
        this.onTorchSupport(false, false);
      }

      if (!global.Html5Qrcode) {
        this._emitStatus(
          "error",
          "No se cargó el motor de escaneo. Puedes escribir el código manualmente abajo."
        );
        return;
      }

      if (global.isSecureContext === false) {
        this._emitStatus(
          "warning",
          "La cámara requiere abrir la app en HTTPS. Abre la URL segura o usa captura manual / lector USB abajo."
        );
        return;
      }

      if (!global.navigator || !global.navigator.mediaDevices || !global.navigator.mediaDevices.getUserMedia) {
        this._emitStatus(
          "warning",
          "Este navegador no permite acceso a la cámara. Usa captura manual o lector USB abajo."
        );
        return;
      }

      await this.stop();
      this.isStarting = true;
      this._emitStatus("starting", "Iniciando cámara trasera…");

      try {
        const formatsToSupport = this._getSupportedFormats();
        this.instance = new global.Html5Qrcode(this.elementId, {
          formatsToSupport,
          verbose: false,
        });

        const config = {
          fps: 12,
          qrbox: (viewfinderWidth, viewfinderHeight) => {
            const width = Math.min(280, Math.floor(viewfinderWidth * 0.8));
            const height = Math.min(160, Math.floor(viewfinderHeight * 0.55));
            return {
              width: Math.max(160, width),
              height: Math.max(100, height),
            };
          },
          aspectRatio: 1.333,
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

        // Intentar cámara trasera ("environment")
        try {
          await this.instance.start(
            { facingMode: "environment" },
            config,
            onSuccess,
            () => {}
          );
        } catch (rearErr) {
          // Si no hay cámara trasera (ej. laptop/tablet), intentar cualquier cámara disponible
          const errName = rearErr && rearErr.name ? String(rearErr.name) : "";
          if (errName === "NotAllowedError" || errName === "PermissionDeniedError") {
            throw rearErr;
          }
          const cameras = await global.Html5Qrcode.getCameras();
          if (!cameras || cameras.length === 0) {
            throw rearErr;
          }
          const preferred =
            cameras.find((c) => /back|rear|traser|environment/i.test(c.label || "")) ||
            cameras[cameras.length - 1];
          await this.instance.start(preferred.id, config, onSuccess, () => {});
        }

        this.isRunning = true;
        this.isStarting = false;
        this._emitStatus("active", "");
        this._detectTorchSupport();
      } catch (err) {
        this.isRunning = false;
        this.isStarting = false;
        await this.stop();
        this._emitStatus("error", this._humanizeCameraError(err));
      }
    }

    _detectTorchSupport() {
      try {
        if (!this.instance || !this.isRunning) return;
        const capabilities =
          typeof this.instance.getRunningTrackCameraCapabilities === "function"
            ? this.instance.getRunningTrackCameraCapabilities()
            : null;
        const torchFeature = capabilities && typeof capabilities.torchFeature === "function"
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

    async stop() {
      const inst = this.instance;
      this.instance = null;
      this.isRunning = false;
      this.isStarting = false;
      this.torchEnabled = false;
      this.torchSupported = false;

      if (!inst) return;
      try {
        const state = typeof inst.getState === "function" ? inst.getState() : 0;
        // Html5QrcodeScannerState: 2 = SCANNING, 3 = PAUSED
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

    _humanizeCameraError(err) {
      const raw = err && (err.name || err.message || String(err)) ? String(err.name || err.message || err) : "";
      if (/NotAllowedError|PermissionDenied|permission/i.test(raw)) {
        return "Permiso de cámara denegado. Permite el acceso a la cámara en tu navegador o escribe el código abajo.";
      }
      if (/NotFoundError|DevicesNotFound|Requested device not found/i.test(raw)) {
        return "No se encontró una cámara disponible en este dispositivo. Usa captura manual o lector USB abajo.";
      }
      if (/NotReadableError|TrackStartError/i.test(raw)) {
        return "La cámara está en uso por otra aplicación. Ciérrala y toca «Reintentar cámara».";
      }
      return "No se pudo iniciar la cámara. Asegúrate de usar HTTPS y permisos activos, o captura el código abajo.";
    }
  }

  global.AmalahScanner = { BarcodeScannerController };
})(typeof window !== "undefined" ? window : globalThis);
