/**
 * Lógica principal de la aplicación de inventario — Clínica Veterinaria Amalah.
 * - Fuente única de verdad: tabla "inventory" en Supabase con Realtime (postgres_changes).
 * - Escáner de cámara trasera + captura directa en formulario.
 * - Modal de producto mobile-first sin ceros estorbosos, modo pieza/caja y semáforo financiero.
 */
(function (global) {
  "use strict";

  /* ========================================================================
     Funciones puras de cálculo y formato (exportables para pruebas unitarias)
     ======================================================================== */

  function sanitizeDecimalInput(raw) {
    const str = String(raw || "").replace(/,/g, ".").replace(/[^0-9.]/g, "");
    const firstDot = str.indexOf(".");
    if (firstDot === -1) return str;
    return str.slice(0, firstDot + 1) + str.slice(firstDot + 1).replace(/\./g, "");
  }

  function sanitizeIntegerInput(raw) {
    return String(raw || "").replace(/[^0-9]/g, "");
  }

  function parseDecimal(raw) {
    const clean = sanitizeDecimalInput(raw);
    if (!clean || clean === ".") return null;
    const num = Number(clean);
    return Number.isFinite(num) ? num : null;
  }

  function parseInteger(raw) {
    const clean = sanitizeIntegerInput(raw);
    if (!clean) return null;
    const num = parseInt(clean, 10);
    return Number.isFinite(num) ? num : null;
  }

  function computeFinancials({ purchaseMode, unitsPerBox, boxCost, unitPrice }) {
    const safeUnits = purchaseMode === "box" ? Math.max(1, Number(unitsPerBox) || 0) : 1;
    const hasCost = boxCost !== null && boxCost !== undefined && Number.isFinite(boxCost);
    const hasPrice = unitPrice !== null && unitPrice !== undefined && Number.isFinite(unitPrice);
    const numericBoxCost = hasCost ? Math.max(0, boxCost) : 0;
    const numericPrice = hasPrice ? Math.max(0, unitPrice) : 0;

    const unitCost =
      purchaseMode === "box"
        ? safeUnits > 0
          ? numericBoxCost / safeUnits
          : 0
        : numericBoxCost;

    // Si aún no se ingresa ni costo ni precio, o falta precio de venta, estado gris neutro
    if (!hasPrice && !hasCost) {
      return {
        unitCost: 0,
        unitPrice: 0,
        profit: 0,
        marginPct: 0,
        status: "gray",
        label: "Margen 0%",
      };
    }

    if (!hasPrice) {
      return {
        unitCost,
        unitPrice: 0,
        profit: 0,
        marginPct: 0,
        status: "gray",
        label: "Ingresa precio de venta",
      };
    }

    const profit = numericPrice - unitCost;
    let marginPct = 0;
    if (unitCost > 0) {
      marginPct = (profit / unitCost) * 100;
    } else if (numericPrice > 0) {
      marginPct = 100;
    }

    if (profit < -0.004) {
      return {
        unitCost,
        unitPrice: numericPrice,
        profit,
        marginPct,
        status: "red",
        label: "Margen negativo (pérdida)",
      };
    }

    if (profit > 0.004) {
      return {
        unitCost,
        unitPrice: numericPrice,
        profit,
        marginPct,
        status: "green",
        label: "Margen positivo",
      };
    }

    return {
      unitCost,
      unitPrice: numericPrice,
      profit: 0,
      marginPct: 0,
      status: "gray",
      label: "Sin ganancia (0%)",
    };
  }

  function computeSuggestedPrice(unitCost, marginPercent) {
    if (!Number.isFinite(unitCost) || unitCost <= 0) return null;
    const raw = unitCost * (1 + marginPercent / 100);
    return Math.round(raw * 100) / 100;
  }

  function computeTotalUnitsFromBoxes(boxes, unitsPerBox) {
    const b = Math.max(0, Number(boxes) || 0);
    const u = Math.max(1, Number(unitsPerBox) || 1);
    return Math.round(b * u);
  }

  function formatBoxBreakdown(stockUnits, unitsPerBox) {
    const u = Math.max(1, parseInt(unitsPerBox, 10) || 1);
    const s = Math.max(0, parseInt(stockUnits, 10) || 0);
    if (u <= 1) return "";
    const fullBoxes = Math.floor(s / u);
    const remUnits = s % u;
    if (fullBoxes === 0) return `${remUnits} ${remUnits === 1 ? "unidad suelta" : "unidades sueltas"} (caja × ${u})`;
    if (remUnits === 0) return `${fullBoxes} ${fullBoxes === 1 ? "caja completa" : "cajas completas"} (× ${u} u)`;
    return `${fullBoxes} ${fullBoxes === 1 ? "caja" : "cajas"} y ${remUnits} u (× ${u}/caja)`;
  }

  function getExpirationStatus(expirationDateStr, nowDate) {
    if (!expirationDateStr) return null;
    const parts = String(expirationDateStr).slice(0, 10).split("-").map(Number);
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
    const exp = new Date(parts[0], parts[1] - 1, parts[2]);
    const ref = nowDate ? new Date(nowDate) : new Date();
    const today = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
    const diffDays = Math.round((exp.getTime() - today.getTime()) / 86400000);
    if (diffDays < 0) return { level: "expired", days: diffDays, label: "Caducado" };
    if (diffDays === 0) return { level: "soon", days: 0, label: "Caduca hoy" };
    if (diffDays <= 30) return { level: "soon", days: diffDays, label: `Caduca en ${diffDays} d` };
    return { level: "ok", days: diffDays, label: expirationDateStr.slice(0, 10) };
  }

  function isLowStock(item) {
    if (!item) return false;
    return Number(item.stock_units) <= Number(item.min_stock_alert);
  }

  function formatMoney(val) {
    const num = Number.isFinite(Number(val)) ? Number(val) : 0;
    return "$" + num.toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function formatSignedMoney(val) {
    const num = Number.isFinite(Number(val)) ? Number(val) : 0;
    const abs = Math.abs(num).toLocaleString("es-MX", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    if (num > 0.004) return `+$${abs}`;
    if (num < -0.004) return `-$${abs}`;
    return `$0.00`;
  }

  function formatPercent(pct) {
    const num = Number.isFinite(Number(pct)) ? Number(pct) : 0;
    const rounded = Math.round(num * 10) / 10;
    const str = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
    if (rounded > 0) return `+${str}%`;
    return `${str}%`;
  }

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  const helpers = {
    sanitizeDecimalInput,
    sanitizeIntegerInput,
    parseDecimal,
    parseInteger,
    computeFinancials,
    computeSuggestedPrice,
    computeTotalUnitsFromBoxes,
    formatBoxBreakdown,
    getExpirationStatus,
    isLowStock,
    formatMoney,
    formatSignedMoney,
    formatPercent,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = helpers;
  }

  if (typeof document === "undefined") {
    return;
  }

  /* ========================================================================
     SQL de referencia para copiar desde el modal de configuración
     ======================================================================== */
  const SCHEMA_SQL_SNIPPET = `create table if not exists public.inventory (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  barcode text,
  units_per_box integer not null default 1 check (units_per_box >= 1),
  min_stock_alert integer not null default 0 check (min_stock_alert >= 0),
  box_cost numeric(12, 2) not null default 0 check (box_cost >= 0),
  unit_price numeric(12, 2) not null default 0 check (unit_price >= 0),
  stock_units integer not null default 0 check (stock_units >= 0),
  lot text,
  expiration_date date,
  updated_at timestamptz not null default now()
);
alter table public.inventory replica identity full;
alter publication supabase_realtime add table public.inventory;
alter table public.inventory enable row level security;
create policy "Amalah full access" on public.inventory for all to anon, authenticated using (true) with check (true);`;

  /* ========================================================================
     Estado en memoria de la app (sincronizado con Supabase)
     ======================================================================== */
  const service = new global.AmalahSupabase.InventoryService();
  const scanner = new global.AmalahScanner.BarcodeScannerController("qr-reader");

  const state = {
    items: [],
    filter: "all", // 'all' | 'low' | 'expiring'
    search: "",
    loading: false,
    error: null,
    realtimeStatus: "unconfigured", // 'live' | 'connecting' | 'unconfigured' | 'error' | 'offline'
    selectedProductId: null,
    deleteConfirmArmed: false,
    scannerPurpose: "lookup", // 'lookup' | 'form'
    form: {
      editingId: null,
      purchaseMode: "unit", // 'unit' | 'box'
      editStockInputMode: "units", // 'units' | 'boxes'
      lotExpanded: false,
      saving: false,
    },
    stockQueues: new Map(), // id -> Promise chain (evita carreras en toques rápidos +1/-1)
    flashTimers: new Map(),
  };

  /* ========================================================================
     Referencias DOM
     ======================================================================== */
  const els = {
    realtimeStatusBtn: document.getElementById("realtime-status-btn"),
    realtimeStatusLabel: document.getElementById("realtime-status-label"),
    btnOpenSettings: document.getElementById("btn-open-settings"),
    searchInput: document.getElementById("search-input"),
    btnClearSearch: document.getElementById("btn-clear-search"),
    filterChips: Array.from(document.querySelectorAll(".filter-chip")),
    countAll: document.getElementById("count-all"),
    countLow: document.getElementById("count-low"),
    countExpiring: document.getElementById("count-expiring"),
    btnRefresh: document.getElementById("btn-refresh"),

    setupState: document.getElementById("setup-state"),
    btnSetupConnect: document.getElementById("btn-setup-connect"),
    errorState: document.getElementById("error-state"),
    errorStateMessage: document.getElementById("error-state-message"),
    btnRetryLoad: document.getElementById("btn-retry-load"),
    btnErrorSettings: document.getElementById("btn-error-settings"),
    loadingState: document.getElementById("loading-state"),
    emptyState: document.getElementById("empty-state"),
    emptyStateTitle: document.getElementById("empty-state-title"),
    emptyStateDesc: document.getElementById("empty-state-desc"),
    btnEmptyScan: document.getElementById("btn-empty-scan"),
    btnEmptyAdd: document.getElementById("btn-empty-add"),
    inventoryList: document.getElementById("inventory-list"),

    btnScanMain: document.getElementById("btn-scan-main"),
    btnNewProduct: document.getElementById("btn-new-product"),

    // Scanner modal
    scannerModal: document.getElementById("scanner-modal"),
    scannerModeSubtitle: document.getElementById("scanner-mode-subtitle"),
    btnCloseScanner: document.getElementById("btn-close-scanner"),
    scannerOverlay: document.getElementById("scanner-overlay"),
    scannerStatusBox: document.getElementById("scanner-status-box"),
    scannerStatusText: document.getElementById("scanner-status-text"),
    btnToggleTorch: document.getElementById("btn-toggle-torch"),
    torchLabel: document.getElementById("torch-label"),
    btnRestartCamera: document.getElementById("btn-restart-camera"),
    manualBarcodeForm: document.getElementById("manual-barcode-form"),
    manualBarcodeInput: document.getElementById("manual-barcode-input"),
    btnManualBarcodeSubmit: document.getElementById("btn-manual-barcode-submit"),

    // Detail modal
    detailModal: document.getElementById("detail-modal"),
    detailProductName: document.getElementById("detail-product-name"),
    detailBadges: document.getElementById("detail-badges"),
    btnCloseDetail: document.getElementById("btn-close-detail"),
    detailStockHero: document.getElementById("detail-stock-hero"),
    detailMinAlertLabel: document.getElementById("detail-min-alert-label"),
    detailStockCount: document.getElementById("detail-stock-count"),
    detailStockBoxes: document.getElementById("detail-stock-boxes"),
    btnOutBox: document.getElementById("btn-out-box"),
    btnInBox: document.getElementById("btn-in-box"),
    detailCustomQty: document.getElementById("detail-custom-qty"),
    btnCustomOut: document.getElementById("btn-custom-out"),
    btnCustomIn: document.getElementById("btn-custom-in"),
    detailUnitPrice: document.getElementById("detail-unit-price"),
    detailUnitCost: document.getElementById("detail-unit-cost"),
    detailMargin: document.getElementById("detail-margin"),
    detailPackInfo: document.getElementById("detail-pack-info"),
    detailBarcode: document.getElementById("detail-barcode"),
    detailLotExp: document.getElementById("detail-lot-exp"),
    detailUpdatedAt: document.getElementById("detail-updated-at"),
    btnDetailDelete: document.getElementById("btn-detail-delete"),
    btnDetailEdit: document.getElementById("btn-detail-edit"),

    // Product form modal
    productModal: document.getElementById("product-modal"),
    productModalTitle: document.getElementById("product-modal-title"),
    btnCloseProduct: document.getElementById("btn-close-product"),
    btnCancelProduct: document.getElementById("btn-cancel-product"),
    btnSaveProduct: document.getElementById("btn-save-product"),
    productForm: document.getElementById("product-form"),
    fieldId: document.getElementById("field-id"),
    fieldName: document.getElementById("field-name"),
    fieldBarcode: document.getElementById("field-barcode"),
    btnScanBarcodeField: document.getElementById("btn-scan-barcode-field"),
    modeUnitBtn: document.getElementById("mode-unit-btn"),
    modeBoxBtn: document.getElementById("mode-box-btn"),
    unitsPerBoxGroup: document.getElementById("units-per-box-group"),
    fieldUnitsPerBox: document.getElementById("field-units-per-box"),
    labelBoxCost: document.getElementById("label-box-cost"),
    fieldBoxCost: document.getElementById("field-box-cost"),
    unitCostHint: document.getElementById("unit-cost-hint"),
    fieldUnitPrice: document.getElementById("field-unit-price"),
    marginChips: Array.from(document.querySelectorAll(".margin-chip")),
    financialSummary: document.getElementById("financial-summary"),
    financialStatusText: document.getElementById("financial-status-text"),
    financialPercentBadge: document.getElementById("financial-percent-badge"),
    finUnitCost: document.getElementById("fin-unit-cost"),
    finUnitPrice: document.getElementById("fin-unit-price"),
    finProfit: document.getElementById("fin-profit"),
    labelStock: document.getElementById("label-stock"),
    editStockUnitToggle: document.getElementById("edit-stock-unit-toggle"),
    editStockToggleBtns: Array.from(document.querySelectorAll(".mini-toggle-btn")),
    fieldStock: document.getElementById("field-stock"),
    fieldMinAlert: document.getElementById("field-min-alert"),
    boxConversionBanner: document.getElementById("box-conversion-banner"),
    boxConversionText: document.getElementById("box-conversion-text"),
    btnToggleLotSection: document.getElementById("btn-toggle-lot-section"),
    lotExpiryPanel: document.getElementById("lot-expiry-panel"),
    fieldLot: document.getElementById("field-lot"),
    fieldExpiration: document.getElementById("field-expiration"),
    formErrorMsg: document.getElementById("form-error-msg"),

    // Settings modal
    settingsModal: document.getElementById("settings-modal"),
    btnCloseSettings: document.getElementById("btn-close-settings"),
    settingsForm: document.getElementById("settings-form"),
    settingsUrl: document.getElementById("settings-url"),
    settingsKey: document.getElementById("settings-key"),
    btnCopySql: document.getElementById("btn-copy-sql"),
    settingsErrorMsg: document.getElementById("settings-error-msg"),
    btnClearSettings: document.getElementById("btn-clear-settings"),
    btnSaveSettings: document.getElementById("btn-save-settings"),

    toastContainer: document.getElementById("toast-container"),
  };

  /* ========================================================================
     Toasts y utilidades de UI
     ======================================================================== */

  function showToast(message, type = "info", durationMs = 2800) {
    const toast = document.createElement("div");
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    els.toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transform = "translateY(-8px)";
      toast.style.transition = "opacity 0.2s ease, transform 0.2s ease";
      setTimeout(() => toast.remove(), 220);
    }, durationMs);
  }

  function updateBodyModalLock() {
    const anyOpen =
      !els.scannerModal.classList.contains("hidden") ||
      !els.detailModal.classList.contains("hidden") ||
      !els.productModal.classList.contains("hidden") ||
      !els.settingsModal.classList.contains("hidden");
    document.body.classList.toggle("modal-open", anyOpen);
  }

  function selectAllOnFocus(inputEl) {
    if (!inputEl) return;
    inputEl.addEventListener("focus", () => {
      if (!inputEl.value) return;
      try {
        inputEl.select();
        setTimeout(() => {
          try {
            inputEl.select();
          } catch (_) {
            // Ignorar
          }
        }, 0);
      } catch (_) {
        // Ignorar
      }
    });
  }

  function setRealtimeBadge(status) {
    state.realtimeStatus = status;
    const btn = els.realtimeStatusBtn;
    btn.classList.remove(
      "status-live",
      "status-connecting",
      "status-unconfigured",
      "status-error",
      "status-offline"
    );

    const map = {
      live: { cls: "status-live", text: "En vivo" },
      connecting: { cls: "status-connecting", text: "Conectando…" },
      unconfigured: { cls: "status-unconfigured", text: "Sin configurar" },
      error: { cls: "status-error", text: "Sin conexión" },
      offline: { cls: "status-offline", text: "Desconectado" },
    };

    const chosen = map[status] || map.offline;
    btn.classList.add(chosen.cls);
    els.realtimeStatusLabel.textContent = chosen.text;
  }

  /* ========================================================================
     Gestión de inventario en memoria + Realtime
     ======================================================================== */

  function sortItems(items) {
    return items.sort((a, b) => a.name.localeCompare(b.name, "es", { sensitivity: "base" }));
  }

  function upsertItemLocal(row, flash = false) {
    if (!row || !row.id) return;
    const idx = state.items.findIndex((it) => it.id === row.id);
    if (idx >= 0) {
      state.items[idx] = row;
    } else {
      state.items.push(row);
    }
    sortItems(state.items);
    renderInventory(flash ? row.id : null);
    if (state.selectedProductId === row.id && !els.detailModal.classList.contains("hidden")) {
      renderProductDetail(row);
    }
  }

  function removeItemLocal(id) {
    if (!id) return;
    state.items = state.items.filter((it) => it.id !== id);
    renderInventory();
    if (state.selectedProductId === id && !els.detailModal.classList.contains("hidden")) {
      closeDetailModal();
      showToast("Este producto fue eliminado desde otro dispositivo.", "warning");
    }
  }

  function getItemById(id) {
    return state.items.find((it) => it.id === id) || null;
  }

  function getFilteredItems() {
    const q = state.search.trim().toLowerCase();
    return state.items.filter((item) => {
      if (state.filter === "low" && !isLowStock(item)) return false;
      if (state.filter === "expiring") {
        const exp = getExpirationStatus(item.expiration_date);
        if (!exp || (exp.level !== "expired" && exp.level !== "soon")) return false;
      }
      if (!q) return true;
      const haystack = `${item.name} ${item.barcode || ""} ${item.lot || ""}`.toLowerCase();
      return haystack.includes(q);
    });
  }

  function updateFilterCounts() {
    const total = state.items.length;
    const lowCount = state.items.filter(isLowStock).length;
    const expCount = state.items.filter((it) => {
      const exp = getExpirationStatus(it.expiration_date);
      return exp && (exp.level === "expired" || exp.level === "soon");
    }).length;

    els.countAll.textContent = String(total);
    els.countLow.textContent = String(lowCount);
    els.countExpiring.textContent = String(expCount);

    const lowBtn = document.getElementById("filter-low");
    const expBtn = document.getElementById("filter-expiring");
    lowBtn && lowBtn.classList.toggle("has-alert", lowCount > 0);
    expBtn && expBtn.classList.toggle("has-alert", expCount > 0);
  }

  function renderInventory(flashId = null) {
    updateFilterCounts();

    if (!service.isConfigured()) {
      els.setupState.classList.remove("hidden");
      els.errorState.classList.add("hidden");
      els.loadingState.classList.add("hidden");
      els.emptyState.classList.add("hidden");
      els.inventoryList.classList.add("hidden");
      return;
    }

    els.setupState.classList.add("hidden");

    if (state.loading && state.items.length === 0) {
      els.loadingState.classList.remove("hidden");
      els.errorState.classList.add("hidden");
      els.emptyState.classList.add("hidden");
      els.inventoryList.classList.add("hidden");
      return;
    }

    els.loadingState.classList.add("hidden");

    if (state.error && state.items.length === 0) {
      els.errorState.classList.remove("hidden");
      els.errorStateMessage.textContent = state.error;
      els.emptyState.classList.add("hidden");
      els.inventoryList.classList.add("hidden");
      return;
    }

    els.errorState.classList.add("hidden");

    const filtered = getFilteredItems();

    if (filtered.length === 0) {
      els.inventoryList.classList.add("hidden");
      els.emptyState.classList.remove("hidden");

      if (state.items.length === 0) {
        els.emptyStateTitle.textContent = "Tu inventario está vacío";
        els.emptyStateDesc.textContent =
          "Escanea un código de barras o agrega tu primer producto veterinario para comenzar.";
        els.btnEmptyScan.classList.remove("hidden");
        els.btnEmptyAdd.classList.remove("hidden");
      } else {
        els.emptyStateTitle.textContent = "Sin coincidencias";
        els.emptyStateDesc.textContent =
          "No hay productos que coincidan con el filtro o búsqueda actual.";
        els.btnEmptyScan.classList.add("hidden");
        els.btnEmptyAdd.classList.add("hidden");
      }
      return;
    }

    els.emptyState.classList.add("hidden");
    els.inventoryList.classList.remove("hidden");

    const html = filtered
      .map((item) => {
        const low = isLowStock(item);
        const out = item.stock_units <= 0;
        const cardClasses = [
          "product-card",
          out ? "is-out-of-stock" : low ? "is-low-stock" : "",
          flashId === item.id ? "realtime-flash" : "",
        ]
          .filter(Boolean)
          .join(" ");

        const fin = computeFinancials({
          purchaseMode: item.units_per_box > 1 ? "box" : "unit",
          unitsPerBox: item.units_per_box,
          boxCost: item.box_cost,
          unitPrice: item.unit_price,
        });

        const marginClass =
          fin.status === "green"
            ? "margin-pos"
            : fin.status === "red"
            ? "margin-neg"
            : "margin-zero";

        const badges = [];
        if (out) {
          badges.push(`<span class="badge badge-danger">Agotado</span>`);
        } else if (low) {
          badges.push(`<span class="badge badge-warning">Stock bajo</span>`);
        }

        const exp = getExpirationStatus(item.expiration_date);
        if (exp && exp.level === "expired") {
          badges.push(`<span class="badge badge-danger">${escapeHtml(exp.label)}</span>`);
        } else if (exp && exp.level === "soon") {
          badges.push(`<span class="badge badge-warning">${escapeHtml(exp.label)}</span>`);
        }

        const metaParts = [];
        if (item.barcode) {
          metaParts.push(`<span class="meta-chip mono-text">${escapeHtml(item.barcode)}</span>`);
        }
        if (item.units_per_box > 1) {
          metaParts.push(`<span class="meta-chip">Caja × ${item.units_per_box} u</span>`);
        }
        if (item.lot) {
          metaParts.push(`<span class="meta-chip">Lote ${escapeHtml(item.lot)}</span>`);
        }
        if (exp && exp.level === "ok") {
          metaParts.push(`<span class="meta-chip">Cad. ${escapeHtml(exp.label)}</span>`);
        }

        return `
          <article class="${cardClasses}" data-product-id="${escapeHtml(item.id)}">
            <div class="card-main-tap" data-action="open-detail" role="button" tabindex="0" aria-label="Abrir ficha de ${escapeHtml(item.name)}">
              <div class="card-top-row">
                <h3 class="card-title">${escapeHtml(item.name)}</h3>
              </div>
              ${badges.length ? `<div class="badge-row">${badges.join("")}</div>` : ""}
              ${metaParts.length ? `<div class="card-meta-line">${metaParts.join("")}</div>` : ""}
            </div>

            <div class="card-footer-row">
              <div class="card-price-block">
                <div class="card-price">${formatMoney(item.unit_price)} <span class="card-price-unit">/ u</span></div>
                <div class="card-margin-line">
                  <span>Costo ${formatMoney(fin.unitCost)}</span>
                  <span class="${marginClass}">· ${formatPercent(fin.marginPct)}</span>
                </div>
              </div>

              <div class="stock-stepper" aria-label="Ajustar stock rápido de ${escapeHtml(item.name)}">
                <button
                  type="button"
                  class="stepper-btn stepper-minus"
                  data-action="step-stock"
                  data-delta="-1"
                  aria-label="Descontar 1 unidad de ${escapeHtml(item.name)}"
                  ${item.stock_units <= 0 ? "disabled" : ""}
                >−1</button>

                <div class="stepper-readout" data-action="open-detail" title="Tocar para ver detalles">
                  <span class="stepper-count">${item.stock_units}</span>
                  <span class="stepper-sub">mín. ${item.min_stock_alert}</span>
                </div>

                <button
                  type="button"
                  class="stepper-btn stepper-plus"
                  data-action="step-stock"
                  data-delta="1"
                  aria-label="Sumar 1 unidad a ${escapeHtml(item.name)}"
                >+1</button>
              </div>
            </div>
          </article>
        `;
      })
      .join("");

    els.inventoryList.innerHTML = html;
  }

  /* ========================================================================
     Conexión y sincronización con Supabase
     ======================================================================== */

  async function connectAndSync() {
    if (!service.isConfigured()) {
      setRealtimeBadge("unconfigured");
      renderInventory();
      return;
    }

    state.loading = true;
    state.error = null;
    setRealtimeBadge("connecting");
    renderInventory();

    try {
      service.init(service.getConfig());
      const rows = await service.fetchAll();
      state.items = sortItems(rows);
      state.loading = false;
      state.error = null;
      renderInventory();

      service.subscribeRealtime(
        (evt) => {
          if (evt.eventType === "DELETE" && evt.oldRow && evt.oldRow.id) {
            removeItemLocal(evt.oldRow.id);
          } else if (evt.newRow) {
            upsertItemLocal(evt.newRow, true);
          }
        },
        (status) => {
          if (status === "SUBSCRIBED") {
            setRealtimeBadge("live");
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
            setRealtimeBadge("error");
          } else if (status === "CLOSED") {
            setRealtimeBadge("offline");
          }
        }
      );
    } catch (err) {
      state.loading = false;
      state.error = err && err.message ? err.message : "Error de conexión con Supabase.";
      setRealtimeBadge("error");
      renderInventory();
    }
  }

  async function refreshInventoryQuietly() {
    if (!service.isConfigured()) return;
    els.btnRefresh.classList.add("spinning");
    try {
      const rows = await service.fetchAll();
      state.items = sortItems(rows);
      state.error = null;
      renderInventory();
      if (state.selectedProductId && !els.detailModal.classList.contains("hidden")) {
        const fresh = getItemById(state.selectedProductId);
        if (fresh) renderProductDetail(fresh);
      }
    } catch (err) {
      showToast(err.message || "No se pudo sincronizar con Supabase.", "error");
    } finally {
      setTimeout(() => els.btnRefresh.classList.remove("spinning"), 350);
    }
  }

  /**
   * Ajusta stock de forma optimista y encola escrituras por producto para
   * que toques rápidos (+1, +1, -1) nunca se pisen entre sí.
   */
  function adjustProductStock(productId, delta) {
    const item = getItemById(productId);
    if (!item || !Number.isFinite(delta) || delta === 0) return;

    const prevStock = item.stock_units;
    const nextStock = Math.max(0, prevStock + delta);
    if (nextStock === prevStock) return;

    // Feedback inmediato en UI
    item.stock_units = nextStock;
    item.updated_at = new Date().toISOString();
    renderInventory(productId);
    if (state.selectedProductId === productId && !els.detailModal.classList.contains("hidden")) {
      renderProductDetail(item);
    }

    const prevChain = state.stockQueues.get(productId) || Promise.resolve();
    const nextChain = prevChain
      .then(async () => {
        const current = getItemById(productId);
        const targetStock = current ? current.stock_units : nextStock;
        const updated = await service.updateStock(productId, targetStock);
        if (updated) {
          upsertItemLocal(updated, false);
        }
      })
      .catch((err) => {
        const current = getItemById(productId);
        if (current) {
          current.stock_units = prevStock;
          renderInventory();
          if (state.selectedProductId === productId && !els.detailModal.classList.contains("hidden")) {
            renderProductDetail(current);
          }
        }
        showToast(err.message || "Error al actualizar stock en Supabase.", "error");
      });

    state.stockQueues.set(productId, nextChain);
  }

  /* ========================================================================
     Escáner de códigos de barras y QR
     ======================================================================== */

  function openScannerModal(purpose = "lookup") {
    if (purpose === "lookup" && !service.isConfigured()) {
      openSettingsModal();
      showToast("Conecta tu proyecto de Supabase antes de escanear.", "warning");
      return;
    }

    state.scannerPurpose = purpose;
    els.scannerModeSubtitle.textContent =
      purpose === "form"
        ? "Escanea el código para llenarlo en el formulario"
        : "Si existe abre su ficha; si es nuevo abre el registro";
    els.manualBarcodeInput.value = "";
    els.scannerModal.classList.remove("hidden");
    updateBodyModalLock();

    startScannerCamera();
  }

  function startScannerCamera() {
    els.scannerOverlay.classList.add("hidden");
    els.scannerStatusBox.classList.remove("hidden");
    els.scannerStatusText.textContent = "Iniciando cámara trasera…";
    els.btnToggleTorch.classList.add("hidden");

    scanner.start({
      onDetected: (code) => handleBarcodeScanned(code),
      onStatusChange: ({ state: camState, message }) => {
        if (camState === "active") {
          els.scannerStatusBox.classList.add("hidden");
          els.scannerOverlay.classList.remove("hidden");
        } else {
          els.scannerOverlay.classList.add("hidden");
          els.scannerStatusBox.classList.remove("hidden");
          els.scannerStatusText.textContent = message || "Preparando cámara…";
        }
      },
      onTorchSupport: (supported, enabled) => {
        els.btnToggleTorch.classList.toggle("hidden", !supported);
        els.torchLabel.textContent = enabled ? "Apagar luz" : "Linterna";
      },
    });
  }

  async function closeScannerModal() {
    await scanner.stop();
    els.scannerModal.classList.add("hidden");
    updateBodyModalLock();
  }

  async function handleBarcodeScanned(rawCode) {
    const code = String(rawCode || "").trim();
    if (!code) return;

    await closeScannerModal();

    if (state.scannerPurpose === "form") {
      els.fieldBarcode.value = code;
      showToast(`Código capturado: ${code}`, "success");
      return;
    }

    // Modo principal ("lookup"): buscar en Supabase
    try {
      let product = await service.findByBarcode(code);
      if (!product) {
        product = state.items.find((it) => it.barcode && it.barcode.trim() === code) || null;
      } else {
        upsertItemLocal(product, false);
      }

      if (product) {
        openDetailModal(product.id);
        showToast(`Producto encontrado: ${product.name}`, "success");
      } else {
        openProductModal({ prefillBarcode: code });
        showToast(`Código nuevo (${code}). Completa los datos.`, "info");
      }
    } catch (err) {
      // Si falla consulta directa, intentar en lista sincronizada; si no, avisar error
      const fallback = state.items.find((it) => it.barcode && it.barcode.trim() === code);
      if (fallback) {
        openDetailModal(fallback.id);
      } else {
        showToast(err.message || "Error al consultar el código en Supabase.", "error");
      }
    }
  }

  /* ========================================================================
     Ficha del Producto (Modal Detalle + Entrada/Salida rápida)
     ======================================================================== */

  function openDetailModal(productId) {
    const item = getItemById(productId);
    if (!item) return;
    state.selectedProductId = productId;
    state.deleteConfirmArmed = false;
    els.btnDetailDelete.textContent = "Eliminar";
    els.detailCustomQty.value = "";
    renderProductDetail(item);
    els.detailModal.classList.remove("hidden");
    updateBodyModalLock();
  }

  function closeDetailModal() {
    state.selectedProductId = null;
    state.deleteConfirmArmed = false;
    els.detailModal.classList.add("hidden");
    updateBodyModalLock();
  }

  function renderProductDetail(item) {
    els.detailProductName.textContent = item.name;
    els.detailStockCount.textContent = String(item.stock_units);
    els.detailMinAlertLabel.textContent = `Mínimo: ${item.min_stock_alert}`;

    const low = isLowStock(item);
    const out = item.stock_units <= 0;
    els.detailStockHero.classList.toggle("is-low-stock", low && !out);
    els.detailStockHero.classList.toggle("is-out-of-stock", out);

    // Badges
    const badges = [];
    if (out) badges.push(`<span class="badge badge-danger">Agotado</span>`);
    else if (low) badges.push(`<span class="badge badge-warning">Stock bajo</span>`);
    else badges.push(`<span class="badge badge-success">Stock saludable</span>`);

    const exp = getExpirationStatus(item.expiration_date);
    if (exp && exp.level === "expired") {
      badges.push(`<span class="badge badge-danger">${escapeHtml(exp.label)}</span>`);
    } else if (exp && exp.level === "soon") {
      badges.push(`<span class="badge badge-warning">${escapeHtml(exp.label)}</span>`);
    }
    els.detailBadges.innerHTML = badges.join("");

    // Box breakdown and ±1 caja buttons
    if (item.units_per_box > 1) {
      els.detailStockBoxes.textContent = formatBoxBreakdown(item.stock_units, item.units_per_box);
      els.detailStockBoxes.classList.remove("hidden");

      els.btnOutBox.classList.remove("hidden");
      els.btnOutBox.dataset.delta = String(-item.units_per_box);
      els.btnOutBox.textContent = `−1 caja (−${item.units_per_box})`;

      els.btnInBox.classList.remove("hidden");
      els.btnInBox.dataset.delta = String(item.units_per_box);
      els.btnInBox.textContent = `+1 caja (+${item.units_per_box})`;
    } else {
      els.detailStockBoxes.classList.add("hidden");
      els.btnOutBox.classList.add("hidden");
      els.btnInBox.classList.add("hidden");
    }

    // Disable subtract buttons when stock is 0
    els.detailModal.querySelectorAll(".move-out").forEach((btn) => {
      btn.disabled = item.stock_units <= 0;
    });
    els.btnCustomOut.disabled = item.stock_units <= 0;

    // Financials
    const fin = computeFinancials({
      purchaseMode: item.units_per_box > 1 ? "box" : "unit",
      unitsPerBox: item.units_per_box,
      boxCost: item.box_cost,
      unitPrice: item.unit_price,
    });

    els.detailUnitPrice.textContent = formatMoney(item.unit_price);
    els.detailUnitCost.textContent = formatMoney(fin.unitCost);
    els.detailMargin.textContent = `${formatPercent(fin.marginPct)} (${formatSignedMoney(fin.profit)})`;
    els.detailMargin.className = `tabular ${
      fin.status === "green" ? "margin-pos" : fin.status === "red" ? "margin-neg" : "margin-zero"
    }`;

    els.detailPackInfo.textContent =
      item.units_per_box > 1
        ? `Por caja (${item.units_per_box} u · ${formatMoney(item.box_cost)}/caja)`
        : "Por pieza / unidad";

    els.detailBarcode.textContent = item.barcode || "Sin código";

    const lotParts = [];
    if (item.lot) lotParts.push(`Lote: ${item.lot}`);
    if (item.expiration_date) lotParts.push(`Cad: ${item.expiration_date}`);
    els.detailLotExp.textContent = lotParts.length ? lotParts.join(" · ") : "No registrado";

    try {
      const dt = new Date(item.updated_at);
      els.detailUpdatedAt.textContent = Number.isNaN(dt.getTime())
        ? ""
        : `Última actualización: ${dt.toLocaleString("es-MX", {
            dateStyle: "short",
            timeStyle: "short",
          })}`;
    } catch (_) {
      els.detailUpdatedAt.textContent = "";
    }
  }

  /* ========================================================================
     Modal "Nuevo producto" / "Editar producto"
     ======================================================================== */

  function setLotSectionExpanded(expanded) {
    state.form.lotExpanded = Boolean(expanded);
    els.btnToggleLotSection.setAttribute("aria-expanded", String(state.form.lotExpanded));
    els.lotExpiryPanel.classList.toggle("hidden", !state.form.lotExpanded);
  }

  function setPurchaseMode(mode) {
    state.form.purchaseMode = mode === "box" ? "box" : "unit";
    const isBox = state.form.purchaseMode === "box";

    els.modeUnitBtn.classList.toggle("active", !isBox);
    els.modeUnitBtn.setAttribute("aria-checked", String(!isBox));
    els.modeBoxBtn.classList.toggle("active", isBox);
    els.modeBoxBtn.setAttribute("aria-checked", String(isBox));

    els.unitsPerBoxGroup.classList.toggle("hidden", !isBox);
    els.labelBoxCost.textContent = isBox
      ? "Costo de la caja completa ($)"
      : "Costo de compra ($)";

    const isEditing = Boolean(state.form.editingId);
    if (isBox && isEditing) {
      els.editStockUnitToggle.classList.remove("hidden");
    } else {
      els.editStockUnitToggle.classList.add("hidden");
      state.form.editStockInputMode = isBox ? "boxes" : "units";
    }

    syncStockFieldLabelAndConversion();
    updateFinancialSummaryUI();
  }

  function setEditStockInputMode(stockMode) {
    state.form.editStockInputMode = stockMode === "boxes" ? "boxes" : "units";
    els.editStockToggleBtns.forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.stockMode === state.form.editStockInputMode);
    });
    syncStockFieldLabelAndConversion();
  }

  function syncStockFieldLabelAndConversion() {
    const isBox = state.form.purchaseMode === "box";
    const isEditing = Boolean(state.form.editingId);
    const unitsPerBox = parseInteger(els.fieldUnitsPerBox.value) || 0;
    const stockInputVal = parseInteger(els.fieldStock.value);

    if (!isBox) {
      els.labelStock.textContent = isEditing ? "Stock actual (unidades)" : "Stock inicial (unidades)";
      els.fieldStock.placeholder = "0";
      els.boxConversionBanner.classList.add("hidden");
      return;
    }

    const capturingInBoxes = !isEditing || state.form.editStockInputMode === "boxes";

    if (capturingInBoxes) {
      els.labelStock.textContent = isEditing ? "Stock actual (cajas)" : "Stock inicial (cajas)";
      els.fieldStock.placeholder = "Ej. 3";
      const boxes = stockInputVal || 0;
      const totalUnits = unitsPerBox > 0 ? computeTotalUnitsFromBoxes(boxes, unitsPerBox) : 0;
      els.boxConversionBanner.classList.remove("hidden");
      if (unitsPerBox > 0) {
        els.boxConversionText.textContent = `Equivale a ${totalUnits} unidades totales`;
      } else {
        els.boxConversionText.textContent = "Ingresa «Unidades por caja» para calcular el total";
      }
    } else {
      els.labelStock.textContent = "Stock actual (unidades)";
      els.fieldStock.placeholder = "0";
      if (unitsPerBox > 1 && stockInputVal !== null) {
        els.boxConversionBanner.classList.remove("hidden");
        els.boxConversionText.textContent = formatBoxBreakdown(stockInputVal, unitsPerBox);
      } else {
        els.boxConversionBanner.classList.add("hidden");
      }
    }
  }

  function updateFinancialSummaryUI() {
    const purchaseMode = state.form.purchaseMode;
    const unitsPerBox = purchaseMode === "box" ? parseInteger(els.fieldUnitsPerBox.value) || 0 : 1;
    const boxCost = parseDecimal(els.fieldBoxCost.value);
    const unitPrice = parseDecimal(els.fieldUnitPrice.value);

    if (purchaseMode === "box" && boxCost !== null && unitsPerBox > 0) {
      els.unitCostHint.textContent = `Costo unitario: ${formatMoney(boxCost / unitsPerBox)}`;
      els.unitCostHint.classList.remove("hidden");
    } else {
      els.unitCostHint.classList.add("hidden");
    }

    const fin = computeFinancials({
      purchaseMode,
      unitsPerBox,
      boxCost,
      unitPrice,
    });

    els.financialSummary.classList.remove("traffic-red", "traffic-gray", "traffic-green");
    els.financialSummary.classList.add(`traffic-${fin.status}`);

    els.financialStatusText.textContent = fin.label;
    els.financialPercentBadge.textContent = formatPercent(fin.marginPct);
    els.finUnitCost.textContent = formatMoney(fin.unitCost);
    els.finUnitPrice.textContent = formatMoney(fin.unitPrice);
    els.finProfit.textContent = formatSignedMoney(fin.profit);

    // Resaltar chip de margen si coincide con el precio actual
    els.marginChips.forEach((chip) => {
      const pct = Number(chip.dataset.margin);
      const suggested = computeSuggestedPrice(fin.unitCost, pct);
      const matches =
        suggested !== null && unitPrice !== null && Math.abs(unitPrice - suggested) < 0.015;
      chip.classList.toggle("active", matches);
    });
  }

  function openProductModal({ editItem = null, prefillBarcode = "" } = {}) {
    if (!service.isConfigured()) {
      openSettingsModal();
      showToast("Conecta tu proyecto de Supabase para agregar productos.", "warning");
      return;
    }

    els.formErrorMsg.classList.add("hidden");
    els.formErrorMsg.textContent = "";
    state.form.saving = false;
    els.btnSaveProduct.disabled = false;

    if (editItem) {
      state.form.editingId = editItem.id;
      els.productModalTitle.textContent = "Editar producto";
      els.btnSaveProduct.textContent = "Guardar cambios";
      els.fieldId.value = editItem.id;
      els.fieldName.value = editItem.name || "";
      els.fieldBarcode.value = editItem.barcode || "";

      const isBox = editItem.units_per_box > 1;
      els.fieldUnitsPerBox.value = isBox ? String(editItem.units_per_box) : "";
      els.fieldBoxCost.value = editItem.box_cost ? String(editItem.box_cost) : "";
      els.fieldUnitPrice.value = editItem.unit_price ? String(editItem.unit_price) : "";
      els.fieldStock.value = String(editItem.stock_units);
      els.fieldMinAlert.value = String(editItem.min_stock_alert);
      els.fieldLot.value = editItem.lot || "";
      els.fieldExpiration.value = editItem.expiration_date || "";

      state.form.editStockInputMode = "units";
      setPurchaseMode(isBox ? "box" : "unit");
      setEditStockInputMode("units");
      setLotSectionExpanded(Boolean(editItem.lot || editItem.expiration_date));
    } else {
      state.form.editingId = null;
      els.productModalTitle.textContent = "Nuevo producto";
      els.btnSaveProduct.textContent = "Guardar producto";
      els.fieldId.value = "";
      els.fieldName.value = "";
      els.fieldBarcode.value = prefillBarcode || "";
      // Todos los numéricos inician vacíos (sin "0" fijo que estorbe)
      els.fieldUnitsPerBox.value = "";
      els.fieldBoxCost.value = "";
      els.fieldUnitPrice.value = "";
      els.fieldStock.value = "";
      els.fieldMinAlert.value = "";
      els.fieldLot.value = "";
      els.fieldExpiration.value = "";

      setPurchaseMode("unit");
      setLotSectionExpanded(false);
    }

    els.productModal.classList.remove("hidden");
    updateBodyModalLock();
    setTimeout(() => els.fieldName.focus(), 60);
  }

  function closeProductModal() {
    els.productModal.classList.add("hidden");
    updateBodyModalLock();
  }

  function showFormError(message) {
    els.formErrorMsg.textContent = message;
    els.formErrorMsg.classList.remove("hidden");
  }

  async function handleProductFormSubmit(e) {
    e.preventDefault();
    if (state.form.saving) return;

    els.formErrorMsg.classList.add("hidden");

    const name = els.fieldName.value.trim();
    if (!name) {
      showFormError("Ingresa el nombre del producto.");
      els.fieldName.focus();
      return;
    }

    const isBox = state.form.purchaseMode === "box";
    const unitsPerBox = isBox ? parseInteger(els.fieldUnitsPerBox.value) : 1;
    if (isBox && (!unitsPerBox || unitsPerBox < 2)) {
      showFormError("En modo «Por caja / paquete», indica al menos 2 unidades por caja.");
      els.fieldUnitsPerBox.focus();
      return;
    }

    const boxCost = parseDecimal(els.fieldBoxCost.value) || 0;
    const unitPrice = parseDecimal(els.fieldUnitPrice.value) || 0;
    const minAlert = parseInteger(els.fieldMinAlert.value) || 0;
    const rawStock = parseInteger(els.fieldStock.value) || 0;

    const isEditing = Boolean(state.form.editingId);
    const capturingInBoxes = isBox && (!isEditing || state.form.editStockInputMode === "boxes");
    const stockUnits = capturingInBoxes
      ? computeTotalUnitsFromBoxes(rawStock, unitsPerBox)
      : rawStock;

    const payload = {
      name,
      barcode: els.fieldBarcode.value.trim() || null,
      units_per_box: isBox ? unitsPerBox : 1,
      min_stock_alert: minAlert,
      box_cost: boxCost,
      unit_price: unitPrice,
      stock_units: stockUnits,
      lot: els.fieldLot.value.trim() || null,
      expiration_date: els.fieldExpiration.value.trim() || null,
    };

    state.form.saving = true;
    els.btnSaveProduct.disabled = true;
    els.btnSaveProduct.textContent = "Guardando…";

    try {
      let saved;
      if (isEditing) {
        saved = await service.updateProduct(state.form.editingId, payload);
        showToast("Producto actualizado en tiempo real.", "success");
      } else {
        saved = await service.createProduct(payload);
        showToast("Producto registrado en Supabase.", "success");
      }
      upsertItemLocal(saved, true);
      closeProductModal();
    } catch (err) {
      showFormError(err && err.message ? err.message : "No se pudo guardar el producto.");
    } finally {
      state.form.saving = false;
      els.btnSaveProduct.disabled = false;
      els.btnSaveProduct.textContent = isEditing ? "Guardar cambios" : "Guardar producto";
    }
  }

  /* ========================================================================
     Modal de Configuración de Supabase
     ======================================================================== */

  function openSettingsModal() {
    const cfg = service.getConfig();
    els.settingsUrl.value = cfg.configured ? cfg.url : "";
    els.settingsKey.value = cfg.configured ? cfg.anonKey : "";
    els.settingsErrorMsg.classList.add("hidden");
    els.settingsModal.classList.remove("hidden");
    updateBodyModalLock();
  }

  function closeSettingsModal() {
    els.settingsModal.classList.add("hidden");
    updateBodyModalLock();
  }

  async function handleSettingsSubmit(e) {
    e.preventDefault();
    els.settingsErrorMsg.classList.add("hidden");
    try {
      const saved = global.AmalahSupabase.saveStoredConnection(
        els.settingsUrl.value,
        els.settingsKey.value
      );
      service.init(saved);
      closeSettingsModal();
      showToast("Conectando con Supabase…", "info");
      await connectAndSync();
    } catch (err) {
      els.settingsErrorMsg.textContent = err.message || "Credenciales inválidas.";
      els.settingsErrorMsg.classList.remove("hidden");
    }
  }

  /* ========================================================================
     Event Listeners
     ======================================================================== */

  function bindEvents() {
    // Header & toolbar
    els.btnOpenSettings.addEventListener("click", openSettingsModal);
    els.realtimeStatusBtn.addEventListener("click", () => {
      if (!service.isConfigured()) {
        openSettingsModal();
      } else {
        refreshInventoryQuietly();
      }
    });

    els.searchInput.addEventListener("input", () => {
      state.search = els.searchInput.value;
      els.btnClearSearch.classList.toggle("hidden", !state.search);
      renderInventory();
    });

    els.btnClearSearch.addEventListener("click", () => {
      els.searchInput.value = "";
      state.search = "";
      els.btnClearSearch.classList.add("hidden");
      els.searchInput.focus();
      renderInventory();
    });

    els.filterChips.forEach((chip) => {
      chip.addEventListener("click", () => {
        state.filter = chip.dataset.filter || "all";
        els.filterChips.forEach((c) => {
          const active = c === chip;
          c.classList.toggle("active", active);
          c.setAttribute("aria-selected", String(active));
        });
        renderInventory();
      });
    });

    els.btnRefresh.addEventListener("click", refreshInventoryQuietly);

    // State CTAs
    els.btnSetupConnect.addEventListener("click", openSettingsModal);
    els.btnErrorSettings.addEventListener("click", openSettingsModal);
    els.btnRetryLoad.addEventListener("click", connectAndSync);
    els.btnEmptyScan.addEventListener("click", () => openScannerModal("lookup"));
    els.btnEmptyAdd.addEventListener("click", () => openProductModal());

    // Bottom bar CTAs
    els.btnScanMain.addEventListener("click", () => openScannerModal("lookup"));
    els.btnNewProduct.addEventListener("click", () => openProductModal());

    // Delegated inventory card interactions (+1, -1, open detail)
    els.inventoryList.addEventListener("click", (e) => {
      const card = e.target.closest(".product-card");
      if (!card) return;
      const productId = card.dataset.productId;
      const stepBtn = e.target.closest("[data-action='step-stock']");
      if (stepBtn) {
        e.stopPropagation();
        const delta = parseInt(stepBtn.dataset.delta, 10);
        adjustProductStock(productId, delta);
        return;
      }
      if (e.target.closest("[data-action='open-detail']")) {
        openDetailModal(productId);
      }
    });

    els.inventoryList.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const trigger = e.target.closest("[data-action='open-detail']");
      if (!trigger) return;
      const card = trigger.closest(".product-card");
      if (!card) return;
      e.preventDefault();
      openDetailModal(card.dataset.productId);
    });

    // Scanner modal
    els.btnCloseScanner.addEventListener("click", closeScannerModal);
    els.scannerModal.addEventListener("click", (e) => {
      if (e.target === els.scannerModal) closeScannerModal();
    });
    els.btnRestartCamera.addEventListener("click", startScannerCamera);
    els.btnToggleTorch.addEventListener("click", () => scanner.toggleTorch());
    els.manualBarcodeForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const val = els.manualBarcodeInput.value.trim();
      if (!val) {
        showToast("Escribe o escanea un código primero.", "warning");
        return;
      }
      handleBarcodeScanned(val);
    });

    // Detail modal
    els.btnCloseDetail.addEventListener("click", closeDetailModal);
    els.detailModal.addEventListener("click", (e) => {
      if (e.target === els.detailModal) closeDetailModal();
    });

    els.detailModal.querySelectorAll(".move-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!state.selectedProductId) return;
        const delta = parseInt(btn.dataset.delta, 10);
        adjustProductStock(state.selectedProductId, delta);
      });
    });

    els.detailCustomQty.addEventListener("input", () => {
      els.detailCustomQty.value = sanitizeIntegerInput(els.detailCustomQty.value);
    });
    selectAllOnFocus(els.detailCustomQty);

    const handleCustomMove = (sign) => {
      if (!state.selectedProductId) return;
      const qty = parseInteger(els.detailCustomQty.value);
      if (!qty || qty <= 0) {
        showToast("Ingresa una cantidad mayor a 0.", "warning");
        els.detailCustomQty.focus();
        return;
      }
      adjustProductStock(state.selectedProductId, sign * qty);
      els.detailCustomQty.value = "";
    };
    els.btnCustomOut.addEventListener("click", () => handleCustomMove(-1));
    els.btnCustomIn.addEventListener("click", () => handleCustomMove(1));

    els.btnDetailEdit.addEventListener("click", () => {
      const item = getItemById(state.selectedProductId);
      if (!item) return;
      closeDetailModal();
      openProductModal({ editItem: item });
    });

    els.btnDetailDelete.addEventListener("click", async () => {
      const id = state.selectedProductId;
      if (!id) return;
      if (!state.deleteConfirmArmed) {
        state.deleteConfirmArmed = true;
        els.btnDetailDelete.textContent = "¿Confirmar eliminar?";
        return;
      }
      els.btnDetailDelete.disabled = true;
      try {
        await service.deleteProduct(id);
        closeDetailModal();
        removeItemLocal(id);
        showToast("Producto eliminado.", "info");
      } catch (err) {
        showToast(err.message || "No se pudo eliminar el producto.", "error");
      } finally {
        els.btnDetailDelete.disabled = false;
        els.btnDetailDelete.textContent = "Eliminar";
        state.deleteConfirmArmed = false;
      }
    });

    // Product form modal
    els.btnCloseProduct.addEventListener("click", closeProductModal);
    els.btnCancelProduct.addEventListener("click", closeProductModal);
    els.productModal.addEventListener("click", (e) => {
      if (e.target === els.productModal) closeProductModal();
    });
    els.productForm.addEventListener("submit", handleProductFormSubmit);

    // Inline camera button inside form
    els.btnScanBarcodeField.addEventListener("click", () => openScannerModal("form"));

    // Purchase mode selector
    els.modeUnitBtn.addEventListener("click", () => setPurchaseMode("unit"));
    els.modeBoxBtn.addEventListener("click", () => setPurchaseMode("box"));

    // Edit stock mode mini toggle
    els.editStockToggleBtns.forEach((btn) => {
      btn.addEventListener("click", () => setEditStockInputMode(btn.dataset.stockMode));
    });

    // Numeric input sanitization & select-on-focus (NO sticky zero!)
    const decimalFields = [els.fieldBoxCost, els.fieldUnitPrice];
    const integerFields = [els.fieldUnitsPerBox, els.fieldStock, els.fieldMinAlert];

    decimalFields.forEach((input) => {
      selectAllOnFocus(input);
      input.addEventListener("input", () => {
        const clean = sanitizeDecimalInput(input.value);
        if (input.value !== clean) input.value = clean;
        updateFinancialSummaryUI();
      });
    });

    integerFields.forEach((input) => {
      selectAllOnFocus(input);
      input.addEventListener("input", () => {
        const clean = sanitizeIntegerInput(input.value);
        if (input.value !== clean) input.value = clean;
        syncStockFieldLabelAndConversion();
        updateFinancialSummaryUI();
      });
    });

    // Suggested margin chips (+30%, +50%, +100%)
    els.marginChips.forEach((chip) => {
      chip.addEventListener("click", () => {
        const pct = Number(chip.dataset.margin);
        const purchaseMode = state.form.purchaseMode;
        const unitsPerBox = purchaseMode === "box" ? parseInteger(els.fieldUnitsPerBox.value) || 0 : 1;
        const boxCost = parseDecimal(els.fieldBoxCost.value) || 0;

        if (purchaseMode === "box" && unitsPerBox < 1) {
          showToast("Indica primero «Unidades por caja».", "warning");
          els.fieldUnitsPerBox.focus();
          return;
        }
        const unitCost = purchaseMode === "box" ? boxCost / unitsPerBox : boxCost;
        if (unitCost <= 0) {
          showToast("Ingresa primero el costo de compra.", "warning");
          els.fieldBoxCost.focus();
          return;
        }

        const suggested = computeSuggestedPrice(unitCost, pct);
        if (suggested !== null) {
          els.fieldUnitPrice.value = suggested.toFixed(2);
          updateFinancialSummaryUI();
        }
      });
    });

    // Collapsible Lote y Caducidad
    els.btnToggleLotSection.addEventListener("click", () => {
      const next = !state.form.lotExpanded;
      setLotSectionExpanded(next);
      if (next) {
        const scrollBox = els.lotExpiryPanel.closest(".modal-body");
        if (scrollBox) {
          setTimeout(() => {
            scrollBox.scrollTo({ top: scrollBox.scrollHeight, behavior: "smooth" });
          }, 40);
        }
      }
    });

    // Settings modal
    els.btnCloseSettings.addEventListener("click", closeSettingsModal);
    els.settingsModal.addEventListener("click", (e) => {
      if (e.target === els.settingsModal) closeSettingsModal();
    });
    els.settingsForm.addEventListener("submit", handleSettingsSubmit);
    els.btnClearSettings.addEventListener("click", () => {
      global.AmalahSupabase.clearStoredConnection();
      service.disconnect();
      service.init();
      state.items = [];
      closeSettingsModal();
      setRealtimeBadge(service.isConfigured() ? "connecting" : "unconfigured");
      if (service.isConfigured()) {
        connectAndSync();
      } else {
        renderInventory();
      }
      showToast("Credenciales locales limpiadas.", "info");
    });

    els.btnCopySql.addEventListener("click", async () => {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(SCHEMA_SQL_SNIPPET);
          showToast("Script SQL copiado al portapapeles.", "success");
        } else {
          showToast("Consulta el archivo supabase_schema.sql del proyecto.", "info");
        }
      } catch (_) {
        showToast("Consulta el archivo supabase_schema.sql del proyecto.", "info");
      }
    });

    // Escape key closes topmost modal
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (!els.scannerModal.classList.contains("hidden")) {
        closeScannerModal();
      } else if (!els.settingsModal.classList.contains("hidden")) {
        closeSettingsModal();
      } else if (!els.productModal.classList.contains("hidden")) {
        closeProductModal();
      } else if (!els.detailModal.classList.contains("hidden")) {
        closeDetailModal();
      }
    });

    // Mobile wake-up sync (when staff unlock their phone and return to the tab)
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && service.isConfigured()) {
        refreshInventoryQuietly();
      }
    });

    global.addEventListener("online", () => {
      if (service.isConfigured()) {
        connectAndSync();
      }
    });
  }

  /* ========================================================================
     Bootstrap
     ======================================================================== */
  bindEvents();
  connectAndSync();
})(typeof window !== "undefined" ? window : globalThis);
