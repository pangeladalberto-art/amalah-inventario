/**
 * Lógica principal de la aplicación de inventario — Clínica Veterinaria Amalah.
 * - Fuente única de verdad: tablas "inventory" e "inventory_movements" en Supabase Realtime.
 * - 4 presentaciones veterinarias intuitivas (Pieza/Frasco/Shampoo, Caja con tabletas, Blíster/Sobre, Dosis/Frasco ml).
 * - Formato inteligente de precios/costos (enteros sin .00 innecesario, decimales respetados).
 * - Feedback "¡Pum!" con toast animado, rebote numérico y vibración háptica.
 */
(function (global) {
  "use strict";

  /* ========================================================================
     Presentaciones veterinarias y helpers puros (exportables para tests)
     ======================================================================== */

  const PRESENTATION_META = {
    piece: {
      key: "piece",
      label: "Pieza / Frasco / Shampoo",
      hasPackField: false,
      packLabel: "",
      packPlaceholder: "",
      packRequired: false,
      costLabel: "Costo de compra ($)",
      priceLabel: "Precio venta / pieza ($)",
      finCostLabel: "Costo / pza",
      finPriceLabel: "Venta / pza",
      finProfitLabel: "Ganancia / pza",
      unitToggleLabel: "Unid.",
      packToggleLabel: "Cajas",
    },
    box_tablets: {
      key: "box_tablets",
      label: "Caja con tabletas / cápsulas",
      hasPackField: true,
      packLabel: "¿Cuántas tabletas trae la caja?",
      packPlaceholder: "Ej. 30",
      packRequired: true,
      costLabel: "Costo de la caja completa ($)",
      priceLabel: "Precio venta / tableta ($)",
      finCostLabel: "Costo / tab",
      finPriceLabel: "Venta / tab",
      finProfitLabel: "Ganancia / tab",
      unitToggleLabel: "Tab.",
      packToggleLabel: "Cajas",
    },
    blister: {
      key: "blister",
      label: "Blíster / Sobre",
      hasPackField: true,
      packLabel: "¿Cuántas piezas trae el blíster?",
      packPlaceholder: "Ej. 10",
      packRequired: true,
      costLabel: "Costo del blíster completo ($)",
      priceLabel: "Precio venta / pieza ($)",
      finCostLabel: "Costo / pza",
      finPriceLabel: "Venta / pza",
      finProfitLabel: "Ganancia / pza",
      unitToggleLabel: "Piezas",
      packToggleLabel: "Blísters",
    },
    dose_ml: {
      key: "dose_ml",
      label: "Dosis / Frasco ml",
      hasPackField: true,
      packLabel: "¿Cuántas dosis o ml trae el frasco? (opcional)",
      packPlaceholder: "Ej. 10",
      packRequired: false,
      costLabel: "Costo del frasco completo ($)",
      priceLabel: "Precio venta / dosis o ml ($)",
      finCostLabel: "Costo / dosis",
      finPriceLabel: "Venta / dosis",
      finProfitLabel: "Ganancia / u",
      unitToggleLabel: "Dosis/ml",
      packToggleLabel: "Frascos",
    },
  };

  function inferPresentation(item) {
    if (!item) return "piece";
    if (item.presentation && PRESENTATION_META[item.presentation]) {
      return item.presentation;
    }
    return Number(item.units_per_box) > 1 ? "box_tablets" : "piece";
  }

  function getUnitTerms(presentation, productName = "") {
    const pres = PRESENTATION_META[presentation] ? presentation : "piece";
    const name = String(productName || "");

    if (pres === "box_tablets") {
      return {
        singular: "tableta",
        plural: "tabletas",
        short: "tab",
        packSingular: "caja",
        packPlural: "cajas",
      };
    }

    if (pres === "blister") {
      return {
        singular: "pieza",
        plural: "piezas",
        short: "pza",
        packSingular: "blíster",
        packPlural: "blísters",
      };
    }

    if (pres === "dose_ml") {
      const isMl = /\bml\b|jarabe|gotas|suspensi[oó]n|soluci[oó]n|mililitro/i.test(name);
      if (isMl) {
        return {
          singular: "ml",
          plural: "ml",
          short: "ml",
          packSingular: "frasco",
          packPlural: "frascos",
        };
      }
      return {
        singular: "dosis",
        plural: "dosis",
        short: "dosis",
        packSingular: "frasco",
        packPlural: "frascos",
      };
    }

    // piece: diferenciar frasco/shampoo vs pieza genérica según el nombre
    const isBottle =
      /shampoo|champ[uú]|jarabe|frasco|botella|gotas|suero|soluci[oó]n|spray|loci[oó]n|aceite|jab[oó]n|enjuague/i.test(
        name
      );
    if (isBottle) {
      return {
        singular: "frasco",
        plural: "frascos",
        short: "frasco",
        packSingular: "",
        packPlural: "",
      };
    }

    return {
      singular: "pieza",
      plural: "piezas",
      short: "pza",
      packSingular: "",
      packPlural: "",
    };
  }

  function formatQuantity(count, singular, plural) {
    const n = Math.abs(parseInt(count, 10) || 0);
    return `${n} ${n === 1 ? singular : plural}`;
  }

  function formatPresentationSummary(item) {
    if (!item) return "Por pieza";
    const pres = inferPresentation(item);
    const u = Math.max(1, parseInt(item.units_per_box, 10) || 1);
    const terms = getUnitTerms(pres, item.name);

    if (pres === "box_tablets") {
      return `Caja con ${u} ${u === 1 ? "tableta" : "tabletas"}`;
    }
    if (pres === "blister") {
      return `Blíster con ${u} ${u === 1 ? "pieza" : "piezas"}`;
    }
    if (pres === "dose_ml") {
      return u > 1
        ? `Frasco con ${u} ${terms.plural}`
        : `Por ${terms.singular} / frasco`;
    }
    return `Por ${terms.singular}`;
  }

  function formatBoxBreakdown(stockUnitsOrItem, maybeUnitsPerBox, maybePresentation, maybeName) {
    let stockUnits = 0;
    let unitsPerBox = 1;
    let presentation = "piece";
    let productName = "";

    if (stockUnitsOrItem && typeof stockUnitsOrItem === "object") {
      stockUnits = Math.max(0, parseInt(stockUnitsOrItem.stock_units, 10) || 0);
      unitsPerBox = Math.max(1, parseInt(stockUnitsOrItem.units_per_box, 10) || 1);
      presentation = inferPresentation(stockUnitsOrItem);
      productName = stockUnitsOrItem.name || "";
    } else {
      stockUnits = Math.max(0, parseInt(stockUnitsOrItem, 10) || 0);
      unitsPerBox = Math.max(1, parseInt(maybeUnitsPerBox, 10) || 1);
      presentation = maybePresentation || (unitsPerBox > 1 ? "box_tablets" : "piece");
      productName = maybeName || "";
    }

    const terms = getUnitTerms(presentation, productName);

    if (unitsPerBox <= 1) {
      return `Quedan ${formatQuantity(stockUnits, terms.singular, terms.plural)}`;
    }

    const packSing = terms.packSingular || "caja";
    const packPlur = terms.packPlural || "cajas";
    const fullPacks = Math.floor(stockUnits / unitsPerBox);
    const remUnits = stockUnits % unitsPerBox;

    if (fullPacks === 0) {
      return `Quedan ${formatQuantity(remUnits, terms.singular, terms.plural)} sueltas (${packSing} × ${unitsPerBox})`;
    }
    if (remUnits === 0) {
      const packWord = fullPacks === 1 ? packSing : packPlur;
      const adj = fullPacks === 1 ? (packSing === "caja" ? "completa" : "completo") : packSing === "caja" ? "completas" : "completos";
      return `${fullPacks} ${packWord} ${adj} (${packSing} con ${unitsPerBox} ${terms.plural})`;
    }
    return `${fullPacks} ${fullPacks === 1 ? packSing : packPlur} y ${formatQuantity(
      remUnits,
      terms.singular,
      terms.plural
    )} (× ${unitsPerBox})`;
  }

  /* ========================================================================
     Sanitización y formato inteligente de precios y costos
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

  function formatMoney(val) {
    const num = Number.isFinite(Number(val)) ? Number(val) : 0;
    const rounded = Math.round(num * 100) / 100;
    const isInt = Math.abs(rounded - Math.round(rounded)) < 0.0001;
    if (isInt) {
      return "$" + Math.round(rounded).toLocaleString("es-MX");
    }
    return (
      "$" +
      rounded.toLocaleString("es-MX", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
    );
  }

  function formatSignedMoney(val) {
    const num = Number.isFinite(Number(val)) ? Number(val) : 0;
    const rounded = Math.round(num * 100) / 100;
    if (Math.abs(rounded) < 0.004) return "$0";
    const absStr = formatMoney(Math.abs(rounded));
    return rounded > 0 ? `+${absStr}` : `−${absStr}`;
  }

  function formatEditableNumber(val) {
    const num = Number(val);
    if (!Number.isFinite(num) || num === 0) return "";
    const rounded = Math.round(num * 100) / 100;
    if (Math.abs(rounded - Math.round(rounded)) < 0.0001) {
      return String(Math.round(rounded));
    }
    return rounded.toFixed(2);
  }

  function formatPercent(pct) {
    const num = Number.isFinite(Number(pct)) ? Number(pct) : 0;
    const rounded = Math.round(num * 10) / 10;
    const str = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
    if (rounded > 0) return `+${str}%`;
    return `${str}%`;
  }

  function isPackPresentation(presentation, purchaseMode, unitsPerBox) {
    if (presentation) {
      if (presentation === "box_tablets" || presentation === "blister") return true;
      if (presentation === "dose_ml") return Number(unitsPerBox) > 1;
      return false;
    }
    return purchaseMode === "box";
  }

  function computeFinancials({ presentation, purchaseMode, unitsPerBox, boxCost, unitPrice }) {
    const usesPack = isPackPresentation(presentation, purchaseMode, unitsPerBox);
    const safeUnits = usesPack ? Math.max(1, Number(unitsPerBox) || 0) : 1;
    const hasCost = boxCost !== null && boxCost !== undefined && Number.isFinite(boxCost);
    const hasPrice = unitPrice !== null && unitPrice !== undefined && Number.isFinite(unitPrice);
    const numericBoxCost = hasCost ? Math.max(0, boxCost) : 0;
    const numericPrice = hasPrice ? Math.max(0, unitPrice) : 0;

    const unitCost = usesPack
      ? safeUnits > 0
        ? numericBoxCost / safeUnits
        : 0
      : numericBoxCost;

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

  function formatRelativeTime(isoStr, nowMs = Date.now()) {
    const ts = new Date(isoStr).getTime();
    if (!Number.isFinite(ts)) return "hace un momento";
    const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
    if (diffSec < 45) return "hace un momento";
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `hace ${mins} min`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `hace ${hrs} h`;
    try {
      return new Date(ts).toLocaleString("es-MX", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch (_) {
      return isoStr.slice(0, 10);
    }
  }

  function buildStockChangeCopy(item, actualDelta, nextStock, { isPackStep = false } = {}) {
    const pres = inferPresentation(item);
    const terms = getUnitTerms(pres, item.name);
    const u = Math.max(1, parseInt(item.units_per_box, 10) || 1);
    const absDelta = Math.abs(actualDelta);
    const isPositive = actualDelta > 0;
    const sign = isPositive ? "+" : "−";

    let detail = "";
    const treatedAsPack = isPackStep && u > 1 && absDelta % u === 0 && terms.packSingular;

    if (treatedAsPack) {
      const packs = absDelta / u;
      const packLabel = packs === 1 ? terms.packSingular : terms.packPlural;
      const unitLabel = formatQuantity(absDelta, terms.singular, terms.plural);
      detail = `${sign}${packs} ${packLabel} (${sign}${unitLabel})`;
    } else {
      detail = `${sign}${formatQuantity(absDelta, terms.singular, terms.plural)}`;
    }

    let tail = "";
    if (!isPositive) {
      tail = nextStock === 0 ? "Quedan 0 (¡Agotado!)" : `Quedan ${nextStock}`;
    } else {
      tail = `Ahora tienes ${nextStock}`;
    }

    return {
      type: isPositive ? "entrada" : "salida",
      detail,
      toastMessage: `${detail} de ${item.name} · ${tail}`,
    };
  }

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function normalizeSearchText(str) {
    return String(str || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
  }

  const helpers = {
    PRESENTATION_META,
    inferPresentation,
    getUnitTerms,
    formatQuantity,
    formatPresentationSummary,
    formatBoxBreakdown,
    sanitizeDecimalInput,
    sanitizeIntegerInput,
    parseDecimal,
    parseInteger,
    formatMoney,
    formatSignedMoney,
    formatEditableNumber,
    formatPercent,
    computeFinancials,
    computeSuggestedPrice,
    computeTotalUnitsFromBoxes,
    getExpirationStatus,
    isLowStock,
    formatRelativeTime,
    buildStockChangeCopy,
    normalizeSearchText,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = helpers;
  }

  if (typeof document === "undefined") {
    return;
  }

  /* ========================================================================
     SQL completo de referencia (idempotente) para copiar desde la app
     ======================================================================== */
  const SCHEMA_SQL_SNIPPET = `create table if not exists public.inventory (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  active_ingredient text,
  barcode text,
  presentation text not null default 'piece',
  units_per_box integer not null default 1 check (units_per_box >= 1),
  min_stock_alert integer not null default 0 check (min_stock_alert >= 0),
  box_cost numeric(12, 2) not null default 0 check (box_cost >= 0),
  unit_price numeric(12, 2) not null default 0 check (unit_price >= 0),
  stock_units integer not null default 0 check (stock_units >= 0),
  lot text,
  expiration_date date,
  updated_at timestamptz not null default now()
);
alter table public.inventory add column if not exists presentation text;
update public.inventory set presentation = case when units_per_box > 1 then 'box_tablets' else 'piece' end where presentation is null;
alter table public.inventory alter column presentation set default 'piece';
alter table public.inventory alter column presentation set not null;
alter table public.inventory drop constraint if exists inventory_presentation_check;
alter table public.inventory add constraint inventory_presentation_check check (presentation in ('piece', 'box_tablets', 'blister', 'dose_ml'));
alter table public.inventory add column if not exists active_ingredient text;
create index if not exists inventory_active_ingredient_idx on public.inventory (lower(active_ingredient)) where active_ingredient is not null and btrim(active_ingredient) <> '';

create table if not exists public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  inventory_id uuid references public.inventory(id) on delete set null,
  product_name text not null,
  type text not null check (type in ('entrada', 'salida', 'alta', 'edicion')),
  delta_units integer not null default 0,
  detail text not null,
  created_at timestamptz not null default now()
);
create index if not exists inventory_movements_created_at_idx on public.inventory_movements (created_at desc);

alter table public.inventory replica identity full;
alter table public.inventory_movements replica identity full;
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='inventory') then
    alter publication supabase_realtime add table public.inventory;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='inventory_movements') then
    alter publication supabase_realtime add table public.inventory_movements;
  end if;
end $$;

alter table public.inventory enable row level security;
drop policy if exists "Amalah full access" on public.inventory;
create policy "Amalah full access" on public.inventory for all to anon, authenticated using (true) with check (true);
alter table public.inventory_movements enable row level security;
drop policy if exists "Amalah movimientos lectura" on public.inventory_movements;
create policy "Amalah movimientos lectura" on public.inventory_movements for select to anon, authenticated using (true);
drop policy if exists "Amalah movimientos insercion" on public.inventory_movements;
create policy "Amalah movimientos insercion" on public.inventory_movements for insert to anon, authenticated with check (true);
drop policy if exists "Amalah movimientos eliminacion" on public.inventory_movements;
create policy "Amalah movimientos eliminacion" on public.inventory_movements for delete to anon, authenticated using (true);`;

  /* ========================================================================
     Estado en memoria de la app (sincronizado con Supabase)
     ======================================================================== */
  const service = new global.AmalahSupabase.InventoryService();
  const scanner = new global.AmalahScanner.BarcodeScannerController("qr-reader");

  const state = {
    activeView: "inventory", // 'inventory' | 'movements'
    items: [],
    movements: [],
    movementsFilter: "all", // 'all' | 'entrada' | 'salida' | 'cambios'
    movementsTableMissing: false,
    unseenMovements: 0,
    filter: "all", // 'all' | 'low' | 'expiring'
    search: "",
    loading: false,
    error: null,
    realtimeStatus: "unconfigured",
    selectedProductId: null,
    deleteConfirmArmed: false,
    scannerPurpose: "lookup", // 'lookup' | 'form'
    form: {
      editingId: null,
      presentation: "piece", // 'piece' | 'box_tablets' | 'blister' | 'dose_ml'
      editStockInputMode: "units", // 'units' | 'boxes'
      saving: false,
    },
    stockQueues: new Map(), // id -> Promise chain
  };

  /* ========================================================================
     Referencias DOM
     ======================================================================== */
  const els = {
    realtimeStatusBtn: document.getElementById("realtime-status-btn"),
    realtimeStatusLabel: document.getElementById("realtime-status-label"),
    btnOpenSettings: document.getElementById("btn-open-settings"),
    btnRefresh: document.getElementById("btn-refresh"),

    // Main view tabs
    tabInventory: document.getElementById("tab-view-inventory"),
    tabMovements: document.getElementById("tab-view-movements"),
    navCountInventory: document.getElementById("nav-count-inventory"),
    navCountMovements: document.getElementById("nav-count-movements"),
    movementsNewDot: document.getElementById("movements-new-dot"),
    inventoryToolbar: document.getElementById("inventory-toolbar"),

    searchInput: document.getElementById("search-input"),
    btnClearSearch: document.getElementById("btn-clear-search"),
    filterChips: Array.from(document.querySelectorAll(".filter-chip")),
    countAll: document.getElementById("count-all"),
    countLow: document.getElementById("count-low"),
    countExpiring: document.getElementById("count-expiring"),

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

    // Movements view
    movementsView: document.getElementById("movements-view"),
    movFilterChips: Array.from(document.querySelectorAll(".mov-filter-chip")),
    movementsSetupCard: document.getElementById("movements-setup-card"),
    btnCopyMovementsSql: document.getElementById("btn-copy-movements-sql"),
    btnRetryMovements: document.getElementById("btn-retry-movements"),
    movementsEmptyState: document.getElementById("movements-empty-state"),
    movementsList: document.getElementById("movements-list"),

    btnScanMain: document.getElementById("btn-scan-main"),
    btnNewProduct: document.getElementById("btn-new-product"),

    // Scanner modal
    scannerModal: document.getElementById("scanner-modal"),
    scannerModeSubtitle: document.getElementById("scanner-mode-subtitle"),
    btnCloseScanner: document.getElementById("btn-close-scanner"),
    scannerViewport: document.getElementById("scanner-viewport"),
    scannerLiveHud: document.getElementById("scanner-live-hud"),
    scannerFocusRing: document.getElementById("scanner-focus-ring"),
    scannerOverlay: document.getElementById("scanner-overlay"),
    scannerStatusBox: document.getElementById("scanner-status-box"),
    scannerStatusText: document.getElementById("scanner-status-text"),
    scannerErrorDetail: document.getElementById("scanner-error-detail"),
    scannerCameraTools: document.getElementById("scanner-camera-tools"),
    btnRefocusNow: document.getElementById("btn-refocus-now"),
    btnSwitchCamera: document.getElementById("btn-switch-camera"),
    switchCameraLabel: document.getElementById("switch-camera-label"),
    scannerZoomRow: document.getElementById("scanner-zoom-row"),
    zoomChips: Array.from(document.querySelectorAll(".zoom-chip")),
    zoomValueLabel: document.getElementById("zoom-value-label"),
    scannerZoomSlider: document.getElementById("scanner-zoom-slider"),
    scannerFocusRow: document.getElementById("scanner-focus-row"),
    btnFocusAuto: document.getElementById("btn-focus-auto"),
    btnFocusManual: document.getElementById("btn-focus-manual"),
    focusValueLabel: document.getElementById("focus-value-label"),
    focusSliderWrap: document.getElementById("focus-slider-wrap"),
    scannerFocusSlider: document.getElementById("scanner-focus-slider"),
    scannerFocusTip: document.getElementById("scanner-focus-tip"),
    nativeCameraInput: document.getElementById("native-camera-input"),
    btnNativeCamera: document.getElementById("btn-native-camera"),
    btnToggleTorch: document.getElementById("btn-toggle-torch"),
    torchLabel: document.getElementById("torch-label"),
    btnRestartCamera: document.getElementById("btn-restart-camera"),
    manualBarcodeForm: document.getElementById("manual-barcode-form"),
    manualBarcodeInput: document.getElementById("manual-barcode-input"),
    btnManualBarcodeSubmit: document.getElementById("btn-manual-barcode-submit"),

    // Detail modal
    detailModal: document.getElementById("detail-modal"),
    detailProductName: document.getElementById("detail-product-name"),
    detailActiveIngredient: document.getElementById("detail-active-ingredient"),
    detailBadges: document.getElementById("detail-badges"),
    btnCloseDetail: document.getElementById("btn-close-detail"),
    detailStockHero: document.getElementById("detail-stock-hero"),
    detailMinAlertLabel: document.getElementById("detail-min-alert-label"),
    detailStockCount: document.getElementById("detail-stock-count"),
    detailStockUnit: document.getElementById("detail-stock-unit"),
    detailStockBoxes: document.getElementById("detail-stock-boxes"),
    btnOutBox: document.getElementById("btn-out-box"),
    btnInBox: document.getElementById("btn-in-box"),
    detailCustomQty: document.getElementById("detail-custom-qty"),
    btnCustomOut: document.getElementById("btn-custom-out"),
    btnCustomIn: document.getElementById("btn-custom-in"),
    detailUnitPriceLabel: document.getElementById("detail-unit-price-label"),
    detailUnitCostLabel: document.getElementById("detail-unit-cost-label"),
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
    fieldActiveIngredient: document.getElementById("field-active-ingredient"),
    fieldBarcode: document.getElementById("field-barcode"),
    btnScanBarcodeField: document.getElementById("btn-scan-barcode-field"),
    presentationBtns: Array.from(document.querySelectorAll(".presentation-btn")),
    unitsPerBoxGroup: document.getElementById("units-per-box-group"),
    labelUnitsPerBox: document.getElementById("label-units-per-box"),
    fieldUnitsPerBox: document.getElementById("field-units-per-box"),
    labelBoxCost: document.getElementById("label-box-cost"),
    fieldBoxCost: document.getElementById("field-box-cost"),
    labelUnitPrice: document.getElementById("label-unit-price"),
    unitCostHint: document.getElementById("unit-cost-hint"),
    fieldUnitPrice: document.getElementById("field-unit-price"),
    marginChips: Array.from(document.querySelectorAll(".margin-chip")),
    financialSummary: document.getElementById("financial-summary"),
    financialStatusText: document.getElementById("financial-status-text"),
    financialPercentBadge: document.getElementById("financial-percent-badge"),
    finLabelCost: document.getElementById("fin-label-cost"),
    finLabelPrice: document.getElementById("fin-label-price"),
    finLabelProfit: document.getElementById("fin-label-profit"),
    finUnitCost: document.getElementById("fin-unit-cost"),
    finUnitPrice: document.getElementById("fin-unit-price"),
    finProfit: document.getElementById("fin-profit"),
    labelStock: document.getElementById("label-stock"),
    labelMinAlert: document.getElementById("label-min-alert"),
    editStockUnitToggle: document.getElementById("edit-stock-unit-toggle"),
    editStockUnitsBtn: document.getElementById("edit-stock-units-btn"),
    editStockPacksBtn: document.getElementById("edit-stock-packs-btn"),
    editStockToggleBtns: Array.from(document.querySelectorAll(".mini-toggle-btn")),
    fieldStock: document.getElementById("field-stock"),
    fieldMinAlert: document.getElementById("field-min-alert"),
    boxConversionBanner: document.getElementById("box-conversion-banner"),
    boxConversionText: document.getElementById("box-conversion-text"),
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
     Feedback "¡Pum!", vibración háptica y toasts
     ======================================================================== */

  function triggerHaptic(ms = 40) {
    try {
      if (global.navigator && typeof global.navigator.vibrate === "function") {
        global.navigator.vibrate(ms);
      }
    } catch (_) {
      // Ignorar en navegadores sin vibración
    }
  }

  function showToast(message, type = "info", durationMs = 2800) {
    while (els.toastContainer.children.length >= 2) {
      els.toastContainer.firstElementChild.remove();
    }
    const toast = document.createElement("div");
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    els.toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.classList.add("toast-exit");
      setTimeout(() => toast.remove(), 220);
    }, durationMs);
  }

  function showPumToast(message, direction = "in", durationMs = 3400) {
    triggerHaptic(40);
    while (els.toastContainer.children.length >= 2) {
      els.toastContainer.firstElementChild.remove();
    }
    const toast = document.createElement("div");
    const variant =
      direction === "out"
        ? "toast-pum-out"
        : direction === "alta"
        ? "toast-pum-alta"
        : "toast-pum-in";
    toast.className = `toast toast-pum ${variant}`;
    const tag = direction === "out" ? "SALIDA" : direction === "alta" ? "ALTA" : "ENTRADA";
    toast.innerHTML = `
      <span class="pum-tag">${tag}</span>
      <span class="pum-text">${escapeHtml(message)}</span>
    `;
    els.toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.classList.add("toast-exit");
      setTimeout(() => toast.remove(), 220);
    }, durationMs);
  }

  function triggerNumberBounce(el) {
    if (!el) return;
    el.classList.remove("num-bounce");
    void el.offsetWidth;
    el.classList.add("num-bounce");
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
     Cambio de vista principal: Inventario / Movimientos
     ======================================================================== */

  function setActiveView(view) {
    state.activeView = view === "movements" ? "movements" : "inventory";
    const isMov = state.activeView === "movements";

    els.tabInventory.classList.toggle("active", !isMov);
    els.tabInventory.setAttribute("aria-selected", String(!isMov));
    els.tabMovements.classList.toggle("active", isMov);
    els.tabMovements.setAttribute("aria-selected", String(isMov));

    els.inventoryToolbar.classList.toggle("hidden", isMov);

    if (isMov) {
      state.unseenMovements = 0;
      els.movementsNewDot.classList.add("hidden");
      els.setupState.classList.add("hidden");
      els.errorState.classList.add("hidden");
      els.loadingState.classList.add("hidden");
      els.emptyState.classList.add("hidden");
      els.inventoryList.classList.add("hidden");
      els.movementsView.classList.remove("hidden");
      renderMovements();
    } else {
      els.movementsView.classList.add("hidden");
      renderInventory();
    }
  }

  /* ========================================================================
     Gestión de inventario en memoria + Realtime
     ======================================================================== */

  function sortItems(items) {
    return items.sort((a, b) => a.name.localeCompare(b.name, "es", { sensitivity: "base" }));
  }

  function upsertItemLocal(row, flashMeta = null) {
    if (!row || !row.id) return;
    const prev = getItemById(row.id);
    const idx = state.items.findIndex((it) => it.id === row.id);
    if (idx >= 0) {
      state.items[idx] = row;
    } else {
      state.items.push(row);
    }
    sortItems(state.items);

    let flashDir = null;
    if (flashMeta === true) {
      if (prev && row.stock_units > prev.stock_units) flashDir = "in";
      else if (prev && row.stock_units < prev.stock_units) flashDir = "out";
      else flashDir = "neutral";
    } else if (typeof flashMeta === "string") {
      flashDir = flashMeta;
    }

    updateFilterCounts();
    if (state.activeView === "inventory") {
      renderInventory(flashDir ? row.id : null, flashDir);
    }
    if (state.selectedProductId === row.id && !els.detailModal.classList.contains("hidden")) {
      renderProductDetail(row, Boolean(flashDir));
    }
  }

  function removeItemLocal(id) {
    if (!id) return;
    state.items = state.items.filter((it) => it.id !== id);
    updateFilterCounts();
    if (state.activeView === "inventory") {
      renderInventory();
    }
    if (state.selectedProductId === id && !els.detailModal.classList.contains("hidden")) {
      closeDetailModal();
      showToast("Este producto fue eliminado desde otro dispositivo.", "warning");
    }
  }

  function getItemById(id) {
    return state.items.find((it) => it.id === id) || null;
  }

  function getFilteredItems() {
    const q = normalizeSearchText(state.search.trim());
    return state.items.filter((item) => {
      if (state.filter === "low" && !isLowStock(item)) return false;
      if (state.filter === "expiring") {
        const exp = getExpirationStatus(item.expiration_date);
        if (!exp || (exp.level !== "expired" && exp.level !== "soon")) return false;
      }
      if (!q) return true;
      const presLabel = formatPresentationSummary(item);
      const haystack = normalizeSearchText(
        `${item.name} ${item.active_ingredient || ""} ${item.barcode || ""} ${item.lot || ""} ${presLabel}`
      );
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
    els.navCountInventory.textContent = String(total);
    els.navCountMovements.textContent = String(state.movements.length);

    const lowBtn = document.getElementById("filter-low");
    const expBtn = document.getElementById("filter-expiring");
    lowBtn && lowBtn.classList.toggle("has-alert", lowCount > 0);
    expBtn && expBtn.classList.toggle("has-alert", expCount > 0);
  }

  function renderInventory(flashId = null, flashDir = "neutral") {
    updateFilterCounts();

    if (state.activeView !== "inventory") {
      els.setupState.classList.add("hidden");
      els.errorState.classList.add("hidden");
      els.loadingState.classList.add("hidden");
      els.emptyState.classList.add("hidden");
      els.inventoryList.classList.add("hidden");
      return;
    }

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
        const pres = inferPresentation(item);
        const terms = getUnitTerms(pres, item.name);
        const isFlashing = flashId === item.id;
        const flashCls = isFlashing
          ? flashDir === "in"
            ? "realtime-flash flash-in"
            : flashDir === "out"
            ? "realtime-flash flash-out"
            : "realtime-flash"
          : "";

        const cardClasses = [
          "product-card",
          out ? "is-out-of-stock" : low ? "is-low-stock" : "",
          flashCls,
        ]
          .filter(Boolean)
          .join(" ");

        const fin = computeFinancials({
          presentation: pres,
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

        const presSummary = formatPresentationSummary(item);
        badges.push(`<span class="badge badge-pres">${escapeHtml(presSummary)}</span>`);

        const metaParts = [];
        if (item.barcode) {
          metaParts.push(`<span class="meta-chip mono-text">${escapeHtml(item.barcode)}</span>`);
        }
        if (item.units_per_box > 1 && terms.packSingular) {
          const packCap = terms.packSingular.charAt(0).toUpperCase() + terms.packSingular.slice(1);
          metaParts.push(
            `<span class="meta-chip meta-chip-strong">${packCap} ${formatMoney(item.box_cost)}</span>`
          );
        }
        if (item.lot) {
          metaParts.push(`<span class="meta-chip">Lote ${escapeHtml(item.lot)}</span>`);
        }
        if (exp && exp.level === "ok") {
          metaParts.push(`<span class="meta-chip">Cad. ${escapeHtml(exp.label)}</span>`);
        }

        const countUnitLabel = item.stock_units === 1 ? terms.singular : terms.plural;

        return `
          <article class="${cardClasses}" data-product-id="${escapeHtml(item.id)}">
            <div class="card-main-tap" data-action="open-detail" role="button" tabindex="0" aria-label="Abrir ficha de ${escapeHtml(item.name)}">
              <div class="card-top-row">
                <h3 class="card-title">${escapeHtml(item.name)}</h3>
              </div>
              ${
                item.active_ingredient
                  ? `<p class="card-ingredient"><span class="card-ingredient-label">Principio activo:</span> ${escapeHtml(item.active_ingredient)}</p>`
                  : ""
              }
              <div class="badge-row">${badges.join("")}</div>
              ${metaParts.length ? `<div class="card-meta-line">${metaParts.join("")}</div>` : ""}
            </div>

            <div class="card-footer-row">
              <div class="card-price-block">
                <div class="card-price">${formatMoney(item.unit_price)} <span class="card-price-unit">/ ${escapeHtml(terms.short)}</span></div>
                <div class="card-margin-line">
                  <span>Costo ${formatMoney(fin.unitCost)}/${escapeHtml(terms.short)}</span>
                  <span class="${marginClass}">${formatPercent(fin.marginPct)}</span>
                </div>
              </div>

              <div class="stock-stepper" aria-label="Ajustar stock rápido de ${escapeHtml(item.name)}">
                <button
                  type="button"
                  class="stepper-btn stepper-minus"
                  data-action="step-stock"
                  data-delta="-1"
                  aria-label="Descontar 1 ${escapeHtml(terms.singular)} de ${escapeHtml(item.name)}"
                  ${item.stock_units <= 0 ? "disabled" : ""}
                >−1</button>

                <div class="stepper-readout" data-action="open-detail" title="Tocar para ver detalles">
                  <span class="stepper-count${isFlashing ? " num-bounce" : ""}">${item.stock_units}</span>
                  <span class="stepper-sub">${escapeHtml(countUnitLabel)} · mín. ${item.min_stock_alert}</span>
                </div>

                <button
                  type="button"
                  class="stepper-btn stepper-plus"
                  data-action="step-stock"
                  data-delta="1"
                  aria-label="Sumar 1 ${escapeHtml(terms.singular)} a ${escapeHtml(item.name)}"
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
     Historial de Movimientos en tiempo real
     ======================================================================== */

  function upsertMovementLocal(row, isRemote = false) {
    if (!row || !row.id) return;
    const exists = state.movements.some((m) => m.id === row.id);
    if (exists) return;

    state.movements.unshift(row);
    state.movements.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    if (state.movements.length > 80) state.movements.length = 80;

    if (isRemote && state.activeView !== "movements") {
      state.unseenMovements += 1;
      els.movementsNewDot.classList.remove("hidden");
    }

    updateFilterCounts();
    if (state.activeView === "movements") {
      renderMovements(row.id);
    }
  }

  function renderMovements(flashId = null) {
    updateFilterCounts();

    if (!service.isConfigured()) {
      els.movementsSetupCard.classList.add("hidden");
      els.movementsEmptyState.classList.add("hidden");
      els.movementsList.classList.add("hidden");
      els.setupState.classList.remove("hidden");
      return;
    }

    if (state.movementsTableMissing) {
      els.movementsSetupCard.classList.remove("hidden");
      els.movementsEmptyState.classList.add("hidden");
      els.movementsList.classList.add("hidden");
      return;
    }

    els.movementsSetupCard.classList.add("hidden");

    const filtered = state.movements.filter((m) => {
      if (state.movementsFilter === "entrada") return m.type === "entrada";
      if (state.movementsFilter === "salida") return m.type === "salida";
      if (state.movementsFilter === "cambios") return m.type === "alta" || m.type === "edicion";
      return true;
    });

    if (filtered.length === 0) {
      els.movementsList.classList.add("hidden");
      els.movementsEmptyState.classList.remove("hidden");
      return;
    }

    els.movementsEmptyState.classList.add("hidden");
    els.movementsList.classList.remove("hidden");

    const typeMeta = {
      entrada: { label: "Entrada", cls: "mov-entrada", symbol: "+" },
      salida: { label: "Salida", cls: "mov-salida", symbol: "−" },
      alta: { label: "Alta", cls: "mov-alta", symbol: "★" },
      edicion: { label: "Edición", cls: "mov-edicion", symbol: "✎" },
    };

    const html = filtered
      .map((m) => {
        const meta = typeMeta[m.type] || typeMeta.edicion;
        const flashCls = flashId === m.id ? " realtime-flash" : "";
        const timeStr = formatRelativeTime(m.created_at);
        return `
          <article class="movement-card ${meta.cls}${flashCls}" data-movement-id="${escapeHtml(m.id)}">
            <div class="mov-icon" aria-hidden="true">${meta.symbol}</div>
            <div class="mov-content">
              <div class="mov-top-line">
                <strong class="mov-detail">${escapeHtml(m.detail)}</strong>
                <span class="mov-badge">${meta.label}</span>
              </div>
              <div class="mov-bottom-line">
                <span class="mov-product">${escapeHtml(m.product_name)}</span>
                <span class="mov-sep">·</span>
                <time class="mov-time" datetime="${escapeHtml(m.created_at)}">${escapeHtml(timeStr)}</time>
              </div>
            </div>
          </article>
        `;
      })
      .join("");

    els.movementsList.innerHTML = html;
  }

  async function logMovementSafe({ inventory_id, product_name, type, delta_units, detail }) {
    if (!service.isConfigured() || state.movementsTableMissing) return;
    try {
      const res = await service.recordMovement({
        inventory_id,
        product_name,
        type,
        delta_units,
        detail,
      });
      if (res.missingTable) {
        state.movementsTableMissing = true;
        if (state.activeView === "movements") renderMovements();
        return;
      }
      if (res.row) {
        upsertMovementLocal(res.row, false);
      }
    } catch (_) {
      // No bloquear la operación principal si falla la bitácora secundaria
    }
  }

  /* ========================================================================
     Conexión y sincronización con Supabase
     ======================================================================== */

  async function loadMovements() {
    if (!service.isConfigured()) return;
    try {
      const res = await service.fetchMovements(60);
      state.movementsTableMissing = Boolean(res.missingTable);
      state.movements = res.rows || [];
      updateFilterCounts();
      if (state.activeView === "movements") {
        renderMovements();
      }
    } catch (_) {
      // Mantener el inventario funcionando incluso si movimientos falla
    }
  }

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
      const [rows, movRes] = await Promise.all([
        service.fetchAll(),
        service.fetchMovements(60).catch(() => ({ missingTable: true, rows: [] })),
      ]);

      state.items = sortItems(rows);
      state.movementsTableMissing = Boolean(movRes.missingTable);
      state.movements = movRes.rows || [];
      state.loading = false;
      state.error = null;

      updateFilterCounts();
      if (state.activeView === "movements") {
        renderMovements();
      } else {
        renderInventory();
      }

      service.subscribeRealtime({
        includeMovements: !state.movementsTableMissing,
        onInventoryEvent: (evt) => {
          if (evt.eventType === "DELETE" && evt.oldRow && evt.oldRow.id) {
            removeItemLocal(evt.oldRow.id);
          } else if (evt.newRow) {
            upsertItemLocal(evt.newRow, true);
          }
        },
        onMovementEvent: (evt) => {
          if (evt.eventType === "INSERT" && evt.newRow) {
            upsertMovementLocal(evt.newRow, true);
          } else if (evt.eventType === "DELETE" && evt.oldRow && evt.oldRow.id) {
            state.movements = state.movements.filter((m) => m.id !== evt.oldRow.id);
            updateFilterCounts();
            if (state.activeView === "movements") renderMovements();
          }
        },
        onStatus: (status) => {
          if (status === "SUBSCRIBED") {
            setRealtimeBadge("live");
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
            setRealtimeBadge("error");
          } else if (status === "CLOSED") {
            setRealtimeBadge("offline");
          }
        },
      });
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
      const [rows, movRes] = await Promise.all([
        service.fetchAll(),
        service.fetchMovements(60).catch(() => ({ missingTable: state.movementsTableMissing, rows: state.movements })),
      ]);
      state.items = sortItems(rows);
      state.movementsTableMissing = Boolean(movRes.missingTable);
      state.movements = movRes.rows || [];
      state.error = null;
      updateFilterCounts();

      if (state.activeView === "movements") {
        renderMovements();
      } else {
        renderInventory();
      }

      if (state.selectedProductId && !els.detailModal.classList.contains("hidden")) {
        const fresh = getItemById(state.selectedProductId);
        if (fresh) renderProductDetail(fresh, false);
      }
    } catch (err) {
      showToast(err.message || "No se pudo sincronizar con Supabase.", "error");
    } finally {
      setTimeout(() => els.btnRefresh.classList.remove("spinning"), 350);
    }
  }

  /**
   * Ajusta stock de forma optimista, dispara "¡Pum!" feedback (toast + vibración + rebote)
   * y encola escrituras secuenciales por producto para evitar carreras.
   */
  function adjustProductStock(productId, delta, options = {}) {
    const item = getItemById(productId);
    if (!item || !Number.isFinite(delta) || delta === 0) return;

    const prevStock = item.stock_units;
    const nextStock = Math.max(0, prevStock + delta);
    const actualDelta = nextStock - prevStock;
    if (actualDelta === 0) return;

    const copy = buildStockChangeCopy(item, actualDelta, nextStock, {
      isPackStep: Boolean(options.isPackStep),
    });

    // Feedback inmediato en UI: ¡Pum! toast + vibración + rebote numérico
    item.stock_units = nextStock;
    item.updated_at = new Date().toISOString();
    showPumToast(copy.toastMessage, actualDelta > 0 ? "in" : "out");

    const flashDir = actualDelta > 0 ? "in" : "out";
    if (state.activeView === "inventory") {
      renderInventory(productId, flashDir);
    }
    if (state.selectedProductId === productId && !els.detailModal.classList.contains("hidden")) {
      renderProductDetail(item, true);
    }

    const snapshotName = item.name;
    const prevChain = state.stockQueues.get(productId) || Promise.resolve();
    const nextChain = prevChain
      .then(async () => {
        const current = getItemById(productId);
        const targetStock = current ? current.stock_units : nextStock;
        const updated = await service.updateStock(productId, targetStock);
        if (updated) {
          upsertItemLocal(updated, false);
        }
        await logMovementSafe({
          inventory_id: productId,
          product_name: snapshotName,
          type: copy.type,
          delta_units: actualDelta,
          detail: copy.detail,
        });
      })
      .catch((err) => {
        const current = getItemById(productId);
        if (current) {
          current.stock_units = prevStock;
          if (state.activeView === "inventory") renderInventory();
          if (state.selectedProductId === productId && !els.detailModal.classList.contains("hidden")) {
            renderProductDetail(current, false);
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

  let scannerHudTimer = null;
  let scannerDefaultHud = "Toca para enfocar";

  function flashScannerHud(text, durationMs = 1800) {
    if (!els.scannerLiveHud || !scanner.isRunning) return;
    if (scannerHudTimer) {
      clearTimeout(scannerHudTimer);
      scannerHudTimer = null;
    }
    els.scannerLiveHud.textContent = text;
    els.scannerLiveHud.classList.remove("hidden");
    if (durationMs > 0) {
      scannerHudTimer = setTimeout(() => {
        scannerHudTimer = null;
        if (scanner.isRunning) {
          els.scannerLiveHud.textContent = scannerDefaultHud;
        }
      }, durationMs);
    }
  }

  function showFocusRingAt(clientX, clientY) {
    if (!els.scannerViewport || !els.scannerFocusRing) return { nx: 0.5, ny: 0.5 };
    const rect = els.scannerViewport.getBoundingClientRect();
    if (!rect.width || !rect.height) return { nx: 0.5, ny: 0.5 };

    const relX = Number.isFinite(clientX) ? clientX - rect.left : rect.width / 2;
    const relY = Number.isFinite(clientY) ? clientY - rect.top : rect.height / 2;
    const clampedX = Math.max(24, Math.min(rect.width - 24, relX));
    const clampedY = Math.max(24, Math.min(rect.height - 24, relY));

    els.scannerFocusRing.style.left = `${clampedX}px`;
    els.scannerFocusRing.style.top = `${clampedY}px`;
    els.scannerFocusRing.classList.remove("hidden");
    els.scannerFocusRing.style.animation = "none";
    void els.scannerFocusRing.offsetWidth;
    els.scannerFocusRing.style.animation = "";

    return {
      nx: clampedX / rect.width,
      ny: clampedY / rect.height,
    };
  }

  async function handleViewportTapFocus(clientX, clientY) {
    if (!scanner.isRunning) return;
    const { nx, ny } = showFocusRingAt(clientX, clientY);
    flashScannerHud("Enfocando…", 0);
    const res = await scanner.triggerTapFocus(nx, ny);
    flashScannerHud((res && res.note) || scannerDefaultHud, 2000);
  }

  function applyScannerCapabilities(caps) {
    const running = Boolean(caps && caps.isRunning);
    els.scannerCameraTools.classList.toggle("hidden", !running);
    if (!running) {
      if (scannerHudTimer) {
        clearTimeout(scannerHudTimer);
        scannerHudTimer = null;
      }
      els.scannerLiveHud.classList.add("hidden");
      els.scannerFocusRing.classList.add("hidden");
      els.btnSwitchCamera.classList.add("hidden");
      els.scannerZoomRow.classList.add("hidden");
      els.scannerFocusRow.classList.add("hidden");
      return;
    }

    // Torch
    els.btnToggleTorch.classList.toggle("hidden", !caps.torchSupported);
    els.torchLabel.textContent = caps.torchEnabled ? "Apagar luz" : "Linterna";

    // Lens switcher
    const multiCam = caps.camerasCount > 1;
    els.btnSwitchCamera.classList.toggle("hidden", !multiCam);
    if (multiCam) {
      const idx = caps.currentCameraIndex >= 0 ? caps.currentCameraIndex + 1 : 1;
      els.switchCameraLabel.textContent = `Lente ${idx}/${caps.camerasCount}`;
    }

    // Zoom
    if (caps.zoomSupported && caps.zoom) {
      els.scannerZoomRow.classList.remove("hidden");
      els.scannerZoomSlider.min = String(caps.zoom.min);
      els.scannerZoomSlider.max = String(caps.zoom.max);
      els.scannerZoomSlider.step = String(caps.zoom.step);
      els.scannerZoomSlider.value = String(caps.zoom.value);
      els.zoomValueLabel.textContent = `${Number(caps.zoom.value).toFixed(1)}×`;

      els.zoomChips.forEach((chip) => {
        const z = parseFloat(chip.dataset.zoom);
        const disabled = z > caps.zoom.max + 0.01 || z < caps.zoom.min - 0.01;
        chip.disabled = disabled;
        chip.classList.toggle("active", !disabled && Math.abs(caps.zoom.value - z) < 0.08);
      });
    } else {
      els.scannerZoomRow.classList.add("hidden");
    }

    // Enfoque manual / auto
    if (caps.focusManualSupported && caps.focusDistance) {
      els.scannerFocusRow.classList.remove("hidden");
      const isManual = caps.focusMode === "manual";
      els.btnFocusAuto.classList.toggle("active", !isManual);
      els.btnFocusManual.classList.toggle("active", isManual);
      els.focusSliderWrap.classList.toggle("hidden", !isManual);

      els.scannerFocusSlider.min = String(caps.focusDistance.min);
      els.scannerFocusSlider.max = String(caps.focusDistance.max);
      els.scannerFocusSlider.step = String(caps.focusDistance.step);
      els.scannerFocusSlider.value = String(caps.focusDistance.value);

      if (isManual) {
        const span = Math.max(0.0001, caps.focusDistance.max - caps.focusDistance.min);
        const pct = Math.round(((caps.focusDistance.value - caps.focusDistance.min) / span) * 100);
        els.focusValueLabel.textContent = pct <= 35 ? `Cerca ${pct}%` : pct >= 70 ? `Lejos ${pct}%` : `${pct}%`;
        els.scannerFocusTip.textContent =
          "Modo manual: desliza hacia Cerca (Macro) para enfocar códigos pequeños.";
      } else {
        els.focusValueLabel.textContent = "Auto";
        els.scannerFocusTip.textContent =
          "Toca el visor para enfocar · O cambia a Manual si el código está borroso.";
      }
    } else {
      els.scannerFocusRow.classList.add("hidden");
      els.scannerFocusTip.textContent = caps.focusAutoSupported
        ? "Toca el visor para reenfocar · Si el código es pequeño, aleja ~15 cm y usa Zoom 2×."
        : "Enfoque automático del sistema · Aleja ~15 cm para que la cámara enfoque nítido.";
    }

    // Live HUD text
    const modePrefix = caps.focusMode === "manual" ? "Enfoque manual" : "Toca para enfocar";
    scannerDefaultHud = caps.resolution ? `${modePrefix} · ${caps.resolution}` : modePrefix;
    if (!scannerHudTimer) {
      els.scannerLiveHud.textContent = scannerDefaultHud;
      els.scannerLiveHud.classList.remove("hidden");
    }
  }

  function applyScannerStatus({ state: camState, message, errorDetail = "" }) {
    if (camState === "active") {
      els.scannerStatusBox.classList.add("hidden");
      els.scannerStatusBox.classList.remove("is-error");
      els.scannerErrorDetail.classList.add("hidden");
      els.scannerErrorDetail.textContent = "";
      els.scannerOverlay.classList.remove("hidden");
      els.scannerLiveHud.classList.remove("hidden");
      els.scannerCameraTools.classList.remove("hidden");
      return;
    }

    els.scannerOverlay.classList.add("hidden");
    els.scannerLiveHud.classList.add("hidden");
    els.scannerFocusRing.classList.add("hidden");
    els.scannerCameraTools.classList.add("hidden");
    els.scannerStatusBox.classList.remove("hidden");
    els.scannerStatusBox.classList.toggle("is-error", camState === "error");
    els.scannerStatusText.textContent = message || "Preparando cámara…";

    if (errorDetail) {
      els.scannerErrorDetail.textContent = errorDetail;
      els.scannerErrorDetail.classList.remove("hidden");
    } else {
      els.scannerErrorDetail.textContent = "";
      els.scannerErrorDetail.classList.add("hidden");
    }
  }

  function startScannerCamera() {
    applyScannerStatus({ state: "starting", message: "Iniciando cámara trasera HD…", errorDetail: "" });
    els.btnToggleTorch.classList.add("hidden");

    scanner.start({
      onDetected: (code) => handleBarcodeScanned(code),
      onStatusChange: (statusObj) => applyScannerStatus(statusObj),
      onTorchSupport: (supported, enabled) => {
        els.btnToggleTorch.classList.toggle("hidden", !supported);
        els.torchLabel.textContent = enabled ? "Apagar luz" : "Linterna";
      },
      onCapabilitiesChange: (caps) => applyScannerCapabilities(caps),
    });
  }

  function handleNativeCameraCapture(file) {
    if (!file) return;
    els.btnToggleTorch.classList.add("hidden");
    scanner.scanImageFile(file, {
      onDetected: (code) => handleBarcodeScanned(code),
      onStatusChange: (statusObj) => applyScannerStatus(statusObj),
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
    renderProductDetail(item, false);
    els.detailModal.classList.remove("hidden");
    updateBodyModalLock();
  }

  function closeDetailModal() {
    state.selectedProductId = null;
    state.deleteConfirmArmed = false;
    els.detailModal.classList.add("hidden");
    updateBodyModalLock();
  }

  function renderProductDetail(item, bounce = false) {
    const pres = inferPresentation(item);
    const terms = getUnitTerms(pres, item.name);

    els.detailProductName.textContent = item.name;
    if (item.active_ingredient) {
      els.detailActiveIngredient.innerHTML = `<span class="detail-ingredient-label">Principio activo:</span> ${escapeHtml(item.active_ingredient)}`;
      els.detailActiveIngredient.classList.remove("hidden");
    } else {
      els.detailActiveIngredient.textContent = "";
      els.detailActiveIngredient.classList.add("hidden");
    }
    els.detailStockCount.textContent = String(item.stock_units);
    els.detailStockUnit.textContent = item.stock_units === 1 ? terms.singular : terms.plural;
    els.detailMinAlertLabel.textContent = `Mínimo: ${item.min_stock_alert}`;

    if (bounce) {
      triggerNumberBounce(els.detailStockCount);
    }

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

    // Breakdown & pack buttons (±1 caja / blíster / frasco)
    if (item.units_per_box > 1 && terms.packSingular) {
      els.detailStockBoxes.textContent = formatBoxBreakdown(item);
      els.detailStockBoxes.classList.remove("hidden");

      els.btnOutBox.classList.remove("hidden");
      els.btnOutBox.dataset.delta = String(-item.units_per_box);
      els.btnOutBox.dataset.packStep = "true";
      els.btnOutBox.textContent = `−1 ${terms.packSingular} (−${item.units_per_box})`;

      els.btnInBox.classList.remove("hidden");
      els.btnInBox.dataset.delta = String(item.units_per_box);
      els.btnInBox.dataset.packStep = "true";
      els.btnInBox.textContent = `+1 ${terms.packSingular} (+${item.units_per_box})`;
    } else {
      els.detailStockBoxes.textContent = formatBoxBreakdown(item);
      els.detailStockBoxes.classList.remove("hidden");
      els.btnOutBox.classList.add("hidden");
      els.btnInBox.classList.add("hidden");
    }

    els.detailModal.querySelectorAll(".move-out").forEach((btn) => {
      btn.disabled = item.stock_units <= 0;
    });
    els.btnCustomOut.disabled = item.stock_units <= 0;

    // Financials with explicit unit wording
    const fin = computeFinancials({
      presentation: pres,
      unitsPerBox: item.units_per_box,
      boxCost: item.box_cost,
      unitPrice: item.unit_price,
    });

    els.detailUnitPriceLabel.textContent = `Precio por ${terms.singular}`;
    els.detailUnitCostLabel.textContent = `Costo por ${terms.singular}`;
    els.detailUnitPrice.textContent = formatMoney(item.unit_price);
    els.detailUnitCost.textContent = formatMoney(fin.unitCost);
    els.detailMargin.textContent = `${formatPercent(fin.marginPct)} (${formatSignedMoney(fin.profit)})`;
    els.detailMargin.className = `tabular ${
      fin.status === "green" ? "margin-pos" : fin.status === "red" ? "margin-neg" : "margin-zero"
    }`;

    const presSummary = formatPresentationSummary(item);
    els.detailPackInfo.textContent =
      item.units_per_box > 1 && terms.packSingular
        ? `${presSummary} · Costo ${terms.packSingular}: ${formatMoney(item.box_cost)}`
        : `${presSummary} · Costo: ${formatMoney(item.box_cost)}`;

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

  function setPresentation(presKey) {
    const validKey = PRESENTATION_META[presKey] ? presKey : "piece";
    state.form.presentation = validKey;
    const meta = PRESENTATION_META[validKey];

    els.presentationBtns.forEach((btn) => {
      const active = btn.dataset.presentation === validKey;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-checked", String(active));
    });

    els.unitsPerBoxGroup.classList.toggle("hidden", !meta.hasPackField);
    if (meta.hasPackField) {
      const reqMark = meta.packRequired ? ' <span class="req">*</span>' : "";
      els.labelUnitsPerBox.innerHTML = `${escapeHtml(meta.packLabel)}${reqMark}`;
      els.fieldUnitsPerBox.placeholder = meta.packPlaceholder;
    }

    els.labelBoxCost.textContent = meta.costLabel;
    els.labelUnitPrice.textContent = meta.priceLabel;
    els.finLabelCost.textContent = meta.finCostLabel;
    els.finLabelPrice.textContent = meta.finPriceLabel;
    els.finLabelProfit.textContent = meta.finProfitLabel;

    els.editStockUnitsBtn.textContent = meta.unitToggleLabel;
    els.editStockPacksBtn.textContent = meta.packToggleLabel;

    const isEditing = Boolean(state.form.editingId);
    if (meta.hasPackField && isEditing) {
      els.editStockUnitToggle.classList.remove("hidden");
    } else {
      els.editStockUnitToggle.classList.add("hidden");
      state.form.editStockInputMode = meta.hasPackField ? "boxes" : "units";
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
    const pres = state.form.presentation;
    const meta = PRESENTATION_META[pres] || PRESENTATION_META.piece;
    const terms = getUnitTerms(pres, els.fieldName.value);
    const isEditing = Boolean(state.form.editingId);
    const unitsPerBox = parseInteger(els.fieldUnitsPerBox.value) || 0;
    const stockInputVal = parseInteger(els.fieldStock.value);

    els.labelMinAlert.textContent = `Alerta mínimo (${terms.short})`;

    if (!meta.hasPackField) {
      els.labelStock.textContent = isEditing
        ? `Stock actual (${terms.plural})`
        : `Stock inicial (${terms.plural})`;
      els.fieldStock.placeholder = "0";
      els.boxConversionBanner.classList.add("hidden");
      return;
    }

    const packWord = terms.packPlural || "cajas";
    const capturingInBoxes = !isEditing || state.form.editStockInputMode === "boxes";

    if (capturingInBoxes) {
      els.labelStock.textContent = isEditing
        ? `Stock actual (${packWord})`
        : `Stock inicial (${packWord})`;
      els.fieldStock.placeholder = "Ej. 3";
      const packs = stockInputVal || 0;
      const effectiveUnits = pres === "dose_ml" && unitsPerBox <= 0 ? 1 : unitsPerBox;
      const totalUnits = effectiveUnits > 0 ? computeTotalUnitsFromBoxes(packs, effectiveUnits) : 0;

      els.boxConversionBanner.classList.remove("hidden");
      if (effectiveUnits > 0) {
        els.boxConversionText.textContent = `Equivale a ${formatQuantity(
          totalUnits,
          terms.singular,
          terms.plural
        )} totales`;
      } else {
        els.boxConversionText.textContent = `Indica cuántas ${terms.plural} trae para calcular el total`;
      }
    } else {
      els.labelStock.textContent = `Stock actual (${terms.plural})`;
      els.fieldStock.placeholder = "0";
      if (unitsPerBox > 1 && stockInputVal !== null) {
        els.boxConversionBanner.classList.remove("hidden");
        els.boxConversionText.textContent = formatBoxBreakdown(
          stockInputVal,
          unitsPerBox,
          pres,
          els.fieldName.value
        );
      } else {
        els.boxConversionBanner.classList.add("hidden");
      }
    }
  }

  function updateFinancialSummaryUI() {
    const pres = state.form.presentation;
    const meta = PRESENTATION_META[pres] || PRESENTATION_META.piece;
    const terms = getUnitTerms(pres, els.fieldName.value);
    const unitsPerBox = meta.hasPackField ? parseInteger(els.fieldUnitsPerBox.value) || 0 : 1;
    const boxCost = parseDecimal(els.fieldBoxCost.value);
    const unitPrice = parseDecimal(els.fieldUnitPrice.value);

    const divisorActive =
      (pres === "box_tablets" || pres === "blister" || pres === "dose_ml") && unitsPerBox > 1;

    if (divisorActive && boxCost !== null) {
      els.unitCostHint.textContent = `Costo por ${terms.singular}: ${formatMoney(boxCost / unitsPerBox)}`;
      els.unitCostHint.classList.remove("hidden");
    } else {
      els.unitCostHint.classList.add("hidden");
    }

    const fin = computeFinancials({
      presentation: pres,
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
      const pres = inferPresentation(editItem);
      state.form.editingId = editItem.id;
      els.productModalTitle.textContent = "Editar producto";
      els.btnSaveProduct.textContent = "Guardar cambios";
      els.fieldId.value = editItem.id;
      els.fieldName.value = editItem.name || "";
      els.fieldActiveIngredient.value = editItem.active_ingredient || "";
      els.fieldBarcode.value = editItem.barcode || "";
      els.fieldUnitsPerBox.value = editItem.units_per_box > 1 ? String(editItem.units_per_box) : "";
      els.fieldBoxCost.value = formatEditableNumber(editItem.box_cost);
      els.fieldUnitPrice.value = formatEditableNumber(editItem.unit_price);
      els.fieldStock.value = String(editItem.stock_units);
      els.fieldMinAlert.value = String(editItem.min_stock_alert);
      els.fieldLot.value = editItem.lot || "";
      els.fieldExpiration.value = editItem.expiration_date || "";

      state.form.editStockInputMode = "units";
      setPresentation(pres);
      setEditStockInputMode("units");
    } else {
      state.form.editingId = null;
      els.productModalTitle.textContent = "Nuevo producto";
      els.btnSaveProduct.textContent = "Guardar producto";
      els.fieldId.value = "";
      els.fieldName.value = "";
      els.fieldActiveIngredient.value = "";
      els.fieldBarcode.value = prefillBarcode || "";
      // Todos los campos numéricos vacíos (sin "0" fijo que estorbe)
      els.fieldUnitsPerBox.value = "";
      els.fieldBoxCost.value = "";
      els.fieldUnitPrice.value = "";
      els.fieldStock.value = "";
      els.fieldMinAlert.value = "";
      els.fieldLot.value = "";
      els.fieldExpiration.value = "";

      setPresentation("piece");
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

    const pres = state.form.presentation;
    const meta = PRESENTATION_META[pres] || PRESENTATION_META.piece;
    const terms = getUnitTerms(pres, name);
    let unitsPerBox = 1;

    if (meta.hasPackField) {
      const parsedPack = parseInteger(els.fieldUnitsPerBox.value);
      if (meta.packRequired && (!parsedPack || parsedPack < 2)) {
        showFormError(`Indica al menos 2 ${terms.plural} por ${terms.packSingular || "paquete"}.`);
        els.fieldUnitsPerBox.focus();
        return;
      }
      unitsPerBox = parsedPack && parsedPack >= 1 ? parsedPack : 1;
    }

    const boxCost = parseDecimal(els.fieldBoxCost.value) || 0;
    const unitPrice = parseDecimal(els.fieldUnitPrice.value) || 0;
    const minAlert = parseInteger(els.fieldMinAlert.value) || 0;
    const rawStock = parseInteger(els.fieldStock.value) || 0;

    const isEditing = Boolean(state.form.editingId);
    const prevItem = isEditing ? getItemById(state.form.editingId) : null;
    const capturingInBoxes = meta.hasPackField && (!isEditing || state.form.editStockInputMode === "boxes");
    const stockUnits = capturingInBoxes
      ? computeTotalUnitsFromBoxes(rawStock, unitsPerBox)
      : rawStock;

    const payload = {
      name,
      active_ingredient: els.fieldActiveIngredient.value.trim() || null,
      barcode: els.fieldBarcode.value.trim() || null,
      presentation: pres,
      units_per_box: unitsPerBox,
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
        const delta = prevItem ? saved.stock_units - prevItem.stock_units : 0;
        showPumToast(`Producto actualizado: ${saved.name}`, delta < 0 ? "out" : "in");
        if (payload.active_ingredient && !service.supportsActiveIngredient) {
          showToast(
            "Producto guardado. Ejecuta supabase_schema.sql en Supabase para guardar Principio activo.",
            "warning",
            4800
          );
        }
        upsertItemLocal(saved, delta < 0 ? "out" : "in");
        closeProductModal();

        const editDetail =
          delta !== 0
            ? `Edición (${delta > 0 ? "+" : "−"}${formatQuantity(Math.abs(delta), terms.singular, terms.plural)} · Total ${saved.stock_units})`
            : `Edición · ${formatPresentationSummary(saved)}`;
        await logMovementSafe({
          inventory_id: saved.id,
          product_name: saved.name,
          type: "edicion",
          delta_units: delta,
          detail: editDetail,
        });
      } else {
        saved = await service.createProduct(payload);
        const qtyLabel = formatQuantity(saved.stock_units, terms.singular, terms.plural);
        showPumToast(`¡Listo! Alta de ${saved.name} (${qtyLabel})`, "alta");
        if (payload.active_ingredient && !service.supportsActiveIngredient) {
          showToast(
            "Producto guardado. Ejecuta supabase_schema.sql en Supabase para guardar Principio activo.",
            "warning",
            4800
          );
        }
        upsertItemLocal(saved, "in");
        closeProductModal();

        await logMovementSafe({
          inventory_id: saved.id,
          product_name: saved.name,
          type: "alta",
          delta_units: saved.stock_units,
          detail: `Alta inicial · ${qtyLabel}`,
        });
      }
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

  async function copySqlToClipboard() {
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
  }

  /* ========================================================================
     Event Listeners
     ======================================================================== */

  function bindEvents() {
    // Header & view switcher
    els.btnOpenSettings.addEventListener("click", openSettingsModal);
    els.realtimeStatusBtn.addEventListener("click", () => {
      if (!service.isConfigured()) openSettingsModal();
      else refreshInventoryQuietly();
    });

    els.tabInventory.addEventListener("click", () => setActiveView("inventory"));
    els.tabMovements.addEventListener("click", () => setActiveView("movements"));

    els.movFilterChips.forEach((chip) => {
      chip.addEventListener("click", () => {
        state.movementsFilter = chip.dataset.movFilter || "all";
        els.movFilterChips.forEach((c) => {
          const active = c === chip;
          c.classList.toggle("active", active);
          c.setAttribute("aria-selected", String(active));
        });
        renderMovements();
      });
    });

    els.btnCopyMovementsSql.addEventListener("click", copySqlToClipboard);
    els.btnRetryMovements.addEventListener("click", connectAndSync);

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
        adjustProductStock(productId, delta, { isPackStep: false });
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
    els.scannerViewport.addEventListener("click", (e) => {
      if (!scanner.isRunning) return;
      if (e.target.closest("#scanner-status-box")) return;
      handleViewportTapFocus(e.clientX, e.clientY);
    });
    els.btnRefocusNow.addEventListener("click", () => {
      if (!scanner.isRunning) return;
      const rect = els.scannerViewport.getBoundingClientRect();
      handleViewportTapFocus(rect.left + rect.width / 2, rect.top + rect.height / 2);
    });
    els.btnSwitchCamera.addEventListener("click", async () => {
      flashScannerHud("Cambiando lente…", 0);
      await scanner.switchCamera();
    });
    els.zoomChips.forEach((chip) => {
      chip.addEventListener("click", () => {
        const z = parseFloat(chip.dataset.zoom);
        if (Number.isFinite(z)) scanner.setZoom(z);
      });
    });
    els.scannerZoomSlider.addEventListener("input", () => {
      const z = parseFloat(els.scannerZoomSlider.value);
      if (Number.isFinite(z)) scanner.setZoom(z);
    });
    els.btnFocusAuto.addEventListener("click", () => {
      scanner.setFocusMode("auto");
      flashScannerHud("Enfoque automático", 1400);
    });
    els.btnFocusManual.addEventListener("click", () => {
      scanner.setFocusMode("manual");
      flashScannerHud("Enfoque manual activo", 1600);
    });
    els.scannerFocusSlider.addEventListener("input", () => {
      const d = parseFloat(els.scannerFocusSlider.value);
      if (Number.isFinite(d)) scanner.setFocusDistance(d);
    });
    els.btnNativeCamera.addEventListener("click", () => {
      els.nativeCameraInput.value = "";
      els.nativeCameraInput.click();
    });
    els.nativeCameraInput.addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (file) handleNativeCameraCapture(file);
    });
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
        const isPackStep = btn.dataset.packStep === "true";
        adjustProductStock(state.selectedProductId, delta, { isPackStep });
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
      adjustProductStock(state.selectedProductId, sign * qty, { isPackStep: false });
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
      const deletedItem = getItemById(id);
      els.btnDetailDelete.disabled = true;
      try {
        await service.deleteProduct(id);
        closeDetailModal();
        removeItemLocal(id);
        showToast("Producto eliminado.", "info");
        if (deletedItem) {
          await logMovementSafe({
            inventory_id: null,
            product_name: deletedItem.name,
            type: "edicion",
            delta_units: -deletedItem.stock_units,
            detail: "Producto eliminado",
          });
        }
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

    // Veterinary presentation selector (4 options)
    els.presentationBtns.forEach((btn) => {
      btn.addEventListener("click", () => setPresentation(btn.dataset.presentation));
    });

    // Re-sync unit terms (e.g. "shampoo" -> "frasco" or "jarabe ml" -> "ml") while typing name
    els.fieldName.addEventListener("input", () => {
      syncStockFieldLabelAndConversion();
      updateFinancialSummaryUI();
    });

    // Edit stock mode mini toggle
    els.editStockToggleBtns.forEach((btn) => {
      btn.addEventListener("click", () => setEditStockInputMode(btn.dataset.stockMode));
    });

    // Numeric input sanitization (NEVER turns "120" into "1.20"!)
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
        const pres = state.form.presentation;
        const meta = PRESENTATION_META[pres] || PRESENTATION_META.piece;
        const unitsPerBox = meta.hasPackField ? parseInteger(els.fieldUnitsPerBox.value) || 0 : 1;
        const boxCost = parseDecimal(els.fieldBoxCost.value) || 0;

        if (meta.packRequired && unitsPerBox < 1) {
          showToast("Indica primero la cantidad por presentación.", "warning");
          els.fieldUnitsPerBox.focus();
          return;
        }
        const divisor = meta.hasPackField && unitsPerBox > 1 ? unitsPerBox : 1;
        const unitCost = boxCost / divisor;
        if (unitCost <= 0) {
          showToast("Ingresa primero el costo de compra.", "warning");
          els.fieldBoxCost.focus();
          return;
        }

        const suggested = computeSuggestedPrice(unitCost, pct);
        if (suggested !== null) {
          els.fieldUnitPrice.value = formatEditableNumber(suggested);
          updateFinancialSummaryUI();
        }
      });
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
      state.movements = [];
      state.movementsTableMissing = false;
      closeSettingsModal();
      setRealtimeBadge(service.isConfigured() ? "connecting" : "unconfigured");
      if (service.isConfigured()) {
        connectAndSync();
      } else {
        setActiveView("inventory");
      }
      showToast("Credenciales locales limpiadas.", "info");
    });

    els.btnCopySql.addEventListener("click", copySqlToClipboard);

    // Escape closes topmost modal
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (!els.scannerModal.classList.contains("hidden")) closeScannerModal();
      else if (!els.settingsModal.classList.contains("hidden")) closeSettingsModal();
      else if (!els.productModal.classList.contains("hidden")) closeProductModal();
      else if (!els.detailModal.classList.contains("hidden")) closeDetailModal();
    });

    // Mobile wake-up sync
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

    // Refresh relative time labels ("hace un momento" -> "hace 1 min") every 30s
    setInterval(() => {
      if (state.activeView === "movements" && state.movements.length > 0) {
        renderMovements();
      }
    }, 30000);
  }

  /* ========================================================================
     Bootstrap
     ======================================================================== */
  bindEvents();
  connectAndSync();
})(typeof window !== "undefined" ? window : globalThis);
