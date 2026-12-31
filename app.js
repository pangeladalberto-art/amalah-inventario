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

  function sortBatchesFefo(batches) {
    const list = Array.isArray(batches) ? [...batches] : [];
    return list.sort((a, b) => {
      const expA = a && a.expiration_date ? String(a.expiration_date).slice(0, 10) : "";
      const expB = b && b.expiration_date ? String(b.expiration_date).slice(0, 10) : "";
      if (expA && expB && expA !== expB) return expA.localeCompare(expB);
      if (expA && !expB) return -1;
      if (!expA && expB) return 1;
      const ca = a && a.created_at ? String(a.created_at) : "";
      const cb = b && b.created_at ? String(b.created_at) : "";
      if (ca !== cb) return ca.localeCompare(cb);
      return String((a && a.id) || "").localeCompare(String((b && b.id) || ""));
    });
  }

  function formatBatchLabel(batch) {
    if (!batch) return "Sin lote";
    return batch.lot ? `Lote ${batch.lot}` : "Sin lote";
  }

  function summarizeProductBatches(item, batches) {
    const list = Array.isArray(batches) ? sortBatchesFefo(batches) : [];
    if (list.length === 0) {
      return {
        hasBatches: false,
        batches: [],
        activeBatches: [],
        batchCount: 0,
        activeBatchCount: 0,
        totalStock: item ? Math.max(0, Number(item.stock_units) || 0) : 0,
        nearestExpiration: item && item.expiration_date ? item.expiration_date : null,
        nearestLot: item && item.lot ? item.lot : null,
        nextFefoBatch: null,
      };
    }

    const totalStock =
      Math.round(list.reduce((sum, b) => sum + Math.max(0, Number(b.stock) || 0), 0) * 1000) / 1000;
    const activeBatches = list.filter((b) => (Number(b.stock) || 0) > 0);
    const pool = activeBatches.length > 0 ? activeBatches : list;
    const withExp = pool.find((b) => Boolean(b.expiration_date));
    const primary = withExp || pool[0] || list[0];

    return {
      hasBatches: true,
      batches: list,
      activeBatches,
      batchCount: list.length,
      activeBatchCount: activeBatches.length,
      totalStock,
      nearestExpiration: withExp ? withExp.expiration_date : null,
      nearestLot: primary && primary.lot ? primary.lot : null,
      nextFefoBatch: activeBatches[0] || list[0] || null,
    };
  }

  function planFefoStockAdjustment(batches, delta, targetBatchId = null) {
    const sorted = sortBatchesFefo(batches);
    const amount = Number(delta);
    const currentTotal =
      Math.round(sorted.reduce((sum, b) => sum + Math.max(0, Number(b.stock) || 0), 0) * 1000) / 1000;

    if (sorted.length === 0 || !Number.isFinite(amount) || amount === 0) {
      return { updates: [], actualDelta: 0, totalNextStock: currentTotal, affectedLabels: [] };
    }

    const updates = [];
    const affectedLabels = [];

    if (amount < 0) {
      let remaining = Math.abs(amount);
      let candidates;
      if (targetBatchId && targetBatchId !== "auto") {
        const chosen = sorted.find((b) => b.id === targetBatchId);
        candidates = chosen ? [chosen] : [];
      } else {
        candidates = sorted.filter((b) => (Number(b.stock) || 0) > 0);
      }

      for (const batch of candidates) {
        if (remaining <= 0) break;
        const avail = Math.max(0, Number(batch.stock) || 0);
        if (avail <= 0) continue;
        const take = Math.min(avail, remaining);
        const nextStock = Math.max(0, Math.round((avail - take) * 1000) / 1000);
        updates.push({
          id: batch.id,
          prevStock: avail,
          nextStock,
          delta: -take,
          lot: batch.lot || null,
          expiration_date: batch.expiration_date || null,
        });
        affectedLabels.push(formatBatchLabel(batch));
        remaining = Math.max(0, Math.round((remaining - take) * 1000) / 1000);
      }

      const deducted = Math.round((Math.abs(amount) - remaining) * 1000) / 1000;
      return {
        updates,
        actualDelta: -deducted,
        totalNextStock: Math.max(0, Math.round((currentTotal - deducted) * 1000) / 1000),
        affectedLabels,
      };
    }

    // Addition (delta > 0): target chosen batch, or latest-expiring / newest batch
    let target = null;
    if (targetBatchId && targetBatchId !== "auto") {
      target = sorted.find((b) => b.id === targetBatchId) || null;
    }
    if (!target) {
      const dated = sorted.filter((b) => Boolean(b.expiration_date));
      target = dated.length > 0 ? dated[dated.length - 1] : sorted[sorted.length - 1];
    }

    const prevStock = Math.max(0, Number(target.stock) || 0);
    const nextStock = Math.round((prevStock + amount) * 1000) / 1000;
    updates.push({
      id: target.id,
      prevStock,
      nextStock,
      delta: amount,
      lot: target.lot || null,
      expiration_date: target.expiration_date || null,
    });
    affectedLabels.push(formatBatchLabel(target));

    return {
      updates,
      actualDelta: amount,
      totalNextStock: Math.round((currentTotal + amount) * 1000) / 1000,
      affectedLabels,
    };
  }

  function generateNextInternalCode(items, prefix = "AML") {
    const cleanPrefix = String(prefix || "AML")
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "") || "AML";
    const list = Array.isArray(items) ? items : [];
    const existingSet = new Set();
    const pattern = new RegExp(`^${cleanPrefix}-(\\d+)$`, "i");
    let maxNum = 0;

    for (const item of list) {
      const code = item && item.barcode ? String(item.barcode).trim() : "";
      if (!code) continue;
      existingSet.add(code.toUpperCase());
      const m = code.match(pattern);
      if (m) {
        const n = parseInt(m[1], 10);
        if (Number.isFinite(n) && n > maxNum) maxNum = n;
      }
    }

    let next = maxNum + 1;
    let candidate = `${cleanPrefix}-${String(next).padStart(4, "0")}`;
    while (existingSet.has(candidate.toUpperCase())) {
      next += 1;
      candidate = `${cleanPrefix}-${String(next).padStart(4, "0")}`;
    }
    return candidate;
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
    sortBatchesFefo,
    formatBatchLabel,
    summarizeProductBatches,
    planFefoStockAdjustment,
    generateNextInternalCode,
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

create table if not exists public.inventory_batches (
  id uuid primary key default gen_random_uuid(),
  inventory_id uuid not null references public.inventory(id) on delete cascade,
  lot text,
  expiration_date date,
  stock numeric not null default 0 check (stock >= 0),
  created_at timestamptz not null default now()
);
create index if not exists inventory_batches_inventory_id_idx on public.inventory_batches (inventory_id);
create index if not exists inventory_batches_fefo_idx on public.inventory_batches (inventory_id, expiration_date asc nulls last, created_at asc);
insert into public.inventory_batches (inventory_id, lot, expiration_date, stock)
select i.id, i.lot, i.expiration_date, i.stock_units from public.inventory i
where not exists (select 1 from public.inventory_batches b where b.inventory_id = i.id)
  and (i.stock_units > 0 or i.lot is not null or i.expiration_date is not null);

alter table public.inventory replica identity full;
alter table public.inventory_movements replica identity full;
alter table public.inventory_batches replica identity full;
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='inventory') then
    alter publication supabase_realtime add table public.inventory;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='inventory_movements') then
    alter publication supabase_realtime add table public.inventory_movements;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='inventory_batches') then
    alter publication supabase_realtime add table public.inventory_batches;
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
create policy "Amalah movimientos eliminacion" on public.inventory_movements for delete to anon, authenticated using (true);
alter table public.inventory_batches enable row level security;
drop policy if exists "Amalah lotes lectura" on public.inventory_batches;
create policy "Amalah lotes lectura" on public.inventory_batches for select to anon, authenticated using (true);
drop policy if exists "Amalah lotes insercion" on public.inventory_batches;
create policy "Amalah lotes insercion" on public.inventory_batches for insert to anon, authenticated with check (true);
drop policy if exists "Amalah lotes actualizacion" on public.inventory_batches;
create policy "Amalah lotes actualizacion" on public.inventory_batches for update to anon, authenticated using (true) with check (true);
drop policy if exists "Amalah lotes eliminacion" on public.inventory_batches;
create policy "Amalah lotes eliminacion" on public.inventory_batches for delete to anon, authenticated using (true);`;

  /* ========================================================================
     Estado en memoria de la app (sincronizado con Supabase)
     ======================================================================== */
  const service = new global.AmalahSupabase.InventoryService();
  const scanner = new global.AmalahScanner.BarcodeScannerController("qr-reader");

  const state = {
    activeView: "inventory", // 'inventory' | 'movements'
    items: [],
    batchesByProduct: new Map(), // inventory_id -> Array<Batch>
    batchesTableMissing: false,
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
    selectedBatchId: "auto", // 'auto' (FEFO) | batch.id
    detailBatchEditingId: null,
    deleteConfirmArmed: false,
    scannerPurpose: "lookup", // 'lookup' | 'form'
    form: {
      editingId: null,
      presentation: "piece", // 'piece' | 'box_tablets' | 'blister' | 'dose_ml'
      editStockInputMode: "units", // 'units' | 'boxes'
      batches: [],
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
    detailBatchSelectorWrap: document.getElementById("detail-batch-selector-wrap"),
    detailBatchSelect: document.getElementById("detail-batch-select"),
    detailBatchFefoHint: document.getElementById("detail-batch-fefo-hint"),
    btnOutBox: document.getElementById("btn-out-box"),
    btnInBox: document.getElementById("btn-in-box"),
    detailCustomQty: document.getElementById("detail-custom-qty"),
    btnCustomOut: document.getElementById("btn-custom-out"),
    btnCustomIn: document.getElementById("btn-custom-in"),
    detailBatchesSection: document.getElementById("detail-batches-section"),
    detailBatchesCount: document.getElementById("detail-batches-count"),
    btnDetailAddBatch: document.getElementById("btn-detail-add-batch"),
    detailBatchesMissingNote: document.getElementById("detail-batches-missing-note"),
    btnCopyBatchesSql: document.getElementById("btn-copy-batches-sql"),
    detailBatchEditor: document.getElementById("detail-batch-editor"),
    detailBatchEditId: document.getElementById("detail-batch-edit-id"),
    detailBatchEditorTitle: document.getElementById("detail-batch-editor-title"),
    detailBatchLot: document.getElementById("detail-batch-lot"),
    detailBatchExp: document.getElementById("detail-batch-exp"),
    detailBatchStockLabel: document.getElementById("detail-batch-stock-label"),
    detailBatchStock: document.getElementById("detail-batch-stock"),
    btnDetailBatchCancel: document.getElementById("btn-detail-batch-cancel"),
    btnDetailBatchSave: document.getElementById("btn-detail-batch-save"),
    detailBatchesList: document.getElementById("detail-batches-list"),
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
    btnGenerateInternalCode: document.getElementById("btn-generate-internal-code"),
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
    formBatchesCard: document.getElementById("form-batches-card"),
    formBatchesSummary: document.getElementById("form-batches-summary"),
    btnFormAddBatch: document.getElementById("btn-form-add-batch"),
    formBatchesList: document.getElementById("form-batches-list"),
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

  function getProductBatches(productId) {
    if (!productId || state.batchesTableMissing) return [];
    const list = state.batchesByProduct.get(productId);
    return Array.isArray(list) ? sortBatchesFefo(list) : [];
  }

  function setAllBatches(rows) {
    const map = new Map();
    for (const row of rows || []) {
      if (!row || !row.inventory_id) continue;
      if (!map.has(row.inventory_id)) map.set(row.inventory_id, []);
      map.get(row.inventory_id).push(row);
    }
    for (const [invId, list] of map.entries()) {
      map.set(invId, sortBatchesFefo(list));
    }
    state.batchesByProduct = map;
  }

  function setProductBatches(productId, rows) {
    if (!productId) return;
    const sorted = sortBatchesFefo(rows || []);
    if (sorted.length > 0) {
      state.batchesByProduct.set(productId, sorted);
    } else {
      state.batchesByProduct.delete(productId);
    }
  }

  function upsertBatchLocal(row, isRemote = false) {
    if (!row || !row.id || !row.inventory_id) return;
    const invId = row.inventory_id;
    const list = [...(state.batchesByProduct.get(invId) || [])];
    const idx = list.findIndex((b) => b.id === row.id);
    if (idx >= 0) {
      list[idx] = row;
    } else {
      list.push(row);
    }
    state.batchesByProduct.set(invId, sortBatchesFefo(list));

    updateFilterCounts();
    if (state.activeView === "inventory") {
      renderInventory(isRemote ? invId : null, "neutral");
    }
    if (state.selectedProductId === invId && !els.detailModal.classList.contains("hidden")) {
      const item = getItemById(invId);
      if (item) renderProductDetail(item, Boolean(isRemote));
    }
  }

  function removeBatchLocal(batchId, maybeInventoryId = null) {
    if (!batchId) return;
    let affectedInvId = maybeInventoryId || null;

    if (affectedInvId && state.batchesByProduct.has(affectedInvId)) {
      const next = state.batchesByProduct.get(affectedInvId).filter((b) => b.id !== batchId);
      setProductBatches(affectedInvId, next);
    } else {
      for (const [invId, list] of state.batchesByProduct.entries()) {
        if (list.some((b) => b.id === batchId)) {
          affectedInvId = invId;
          setProductBatches(
            invId,
            list.filter((b) => b.id !== batchId)
          );
          break;
        }
      }
    }

    if (state.selectedBatchId === batchId) {
      state.selectedBatchId = "auto";
    }

    updateFilterCounts();
    if (state.activeView === "inventory") {
      renderInventory();
    }
    if (affectedInvId && state.selectedProductId === affectedInvId && !els.detailModal.classList.contains("hidden")) {
      const item = getItemById(affectedInvId);
      if (item) renderProductDetail(item, false);
    }
  }

  function getEffectiveProduct(item) {
    if (!item) return null;
    const batches = getProductBatches(item.id);
    const summary = summarizeProductBatches(item, batches);
    return {
      ...item,
      stock_units: summary.totalStock,
      lot: summary.nearestLot,
      expiration_date: summary.nearestExpiration,
      _batchSummary: summary,
    };
  }

  function removeItemLocal(id) {
    if (!id) return;
    state.items = state.items.filter((it) => it.id !== id);
    state.batchesByProduct.delete(id);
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
      const eff = getEffectiveProduct(item);
      if (state.filter === "low" && !isLowStock(eff)) return false;
      if (state.filter === "expiring") {
        const exp = getExpirationStatus(eff.expiration_date);
        if (!exp || (exp.level !== "expired" && exp.level !== "soon")) return false;
      }
      if (!q) return true;
      const presLabel = formatPresentationSummary(item);
      const batchLots = getProductBatches(item.id)
        .map((b) => b.lot || "")
        .join(" ");
      const haystack = normalizeSearchText(
        `${item.name} ${item.active_ingredient || ""} ${item.barcode || ""} ${item.lot || ""} ${batchLots} ${presLabel}`
      );
      return haystack.includes(q);
    });
  }

  function updateFilterCounts() {
    const total = state.items.length;
    const lowCount = state.items.filter((it) => isLowStock(getEffectiveProduct(it))).length;
    const expCount = state.items.filter((it) => {
      const eff = getEffectiveProduct(it);
      const exp = getExpirationStatus(eff.expiration_date);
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
        const eff = getEffectiveProduct(item);
        const batchSummary = eff._batchSummary;
        const low = isLowStock(eff);
        const out = eff.stock_units <= 0;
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

        const exp = getExpirationStatus(eff.expiration_date);
        if (exp && exp.level === "expired") {
          badges.push(`<span class="badge badge-danger">${escapeHtml(exp.label)}</span>`);
        } else if (exp && exp.level === "soon") {
          badges.push(`<span class="badge badge-warning">${escapeHtml(exp.label)}</span>`);
        }

        const presSummary = formatPresentationSummary(item);
        badges.push(`<span class="badge badge-pres">${escapeHtml(presSummary)}</span>`);

        if (batchSummary.batchCount > 1) {
          badges.push(
            `<span class="badge badge-batches">${batchSummary.batchCount} lotes · FEFO</span>`
          );
        }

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
        if (eff.lot) {
          const lotPrefix = batchSummary.batchCount > 1 ? "Próx. lote" : "Lote";
          metaParts.push(`<span class="meta-chip">${lotPrefix} ${escapeHtml(eff.lot)}</span>`);
        }
        if (exp && exp.level === "ok") {
          const cadPrefix = batchSummary.batchCount > 1 ? "Próx. cad." : "Cad.";
          metaParts.push(`<span class="meta-chip">${cadPrefix} ${escapeHtml(exp.label)}</span>`);
        }

        const countUnitLabel = eff.stock_units === 1 ? terms.singular : terms.plural;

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
                  ${eff.stock_units <= 0 ? "disabled" : ""}
                >−1</button>

                <div class="stepper-readout" data-action="open-detail" title="Tocar para ver detalles">
                  <span class="stepper-count${isFlashing ? " num-bounce" : ""}">${eff.stock_units}</span>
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
      const [rows, movRes, batchRes] = await Promise.all([
        service.fetchAll(),
        service.fetchMovements(60).catch(() => ({ missingTable: true, rows: [] })),
        service.fetchAllBatches().catch(() => ({ missingTable: true, rows: [] })),
      ]);

      state.items = sortItems(rows);
      state.movementsTableMissing = Boolean(movRes.missingTable);
      state.movements = movRes.rows || [];
      state.batchesTableMissing = Boolean(batchRes.missingTable);
      setAllBatches(batchRes.rows || []);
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
        includeBatches: !state.batchesTableMissing,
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
        onBatchEvent: (evt) => {
          if (evt.eventType === "DELETE" && evt.oldRow && evt.oldRow.id) {
            removeBatchLocal(evt.oldRow.id, evt.oldRow.inventory_id || null);
          } else if (evt.newRow) {
            upsertBatchLocal(evt.newRow, true);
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
      const [rows, movRes, batchRes] = await Promise.all([
        service.fetchAll(),
        service.fetchMovements(60).catch(() => ({ missingTable: state.movementsTableMissing, rows: state.movements })),
        service.fetchAllBatches().catch(() => ({ missingTable: state.batchesTableMissing, rows: [] })),
      ]);
      state.items = sortItems(rows);
      state.movementsTableMissing = Boolean(movRes.missingTable);
      state.movements = movRes.rows || [];
      state.batchesTableMissing = Boolean(batchRes.missingTable);
      if (!state.batchesTableMissing) {
        setAllBatches(batchRes.rows || []);
      }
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

  async function syncInventoryMirrorFromBatches(productId) {
    const item = getItemById(productId);
    if (!item) return null;
    const batches = getProductBatches(productId);
    const summary = summarizeProductBatches(item, batches);
    item.stock_units = Math.round(summary.totalStock);
    item.lot = summary.nearestLot;
    item.expiration_date = summary.nearestExpiration;
    item.updated_at = new Date().toISOString();
    const updated = await service.updateProduct(productId, {
      stock_units: Math.round(summary.totalStock),
      lot: summary.nearestLot,
      expiration_date: summary.nearestExpiration,
    });
    if (updated) {
      upsertItemLocal(updated, false);
    }
    return updated;
  }

  /**
   * Ajusta stock de forma optimista (FEFO por defecto o lote específico), dispara "¡Pum!" feedback
   * y encola escrituras secuenciales por producto para evitar carreras.
   */
  function adjustProductStock(productId, delta, options = {}) {
    const item = getItemById(productId);
    if (!item || !Number.isFinite(delta) || delta === 0) return;

    const existingBatches = getProductBatches(productId);
    const useBatches = !state.batchesTableMissing && existingBatches.length > 0;
    const targetBatchId = options.targetBatchId || "auto";

    if (useBatches) {
      const plan = planFefoStockAdjustment(existingBatches, delta, targetBatchId);
      if (plan.actualDelta === 0 || plan.updates.length === 0) {
        if (delta < 0 && targetBatchId && targetBatchId !== "auto") {
          showToast("Ese lote ya está en 0. Elige otro lote o usa Automático FEFO.", "warning");
        }
        return;
      }

      const prevBatchesSnapshot = existingBatches.map((b) => ({ ...b }));
      const prevItemSnapshot = {
        stock_units: item.stock_units,
        lot: item.lot,
        expiration_date: item.expiration_date,
      };

      const updateMap = new Map(plan.updates.map((u) => [u.id, u.nextStock]));
      const nextBatches = existingBatches.map((b) =>
        updateMap.has(b.id) ? { ...b, stock: updateMap.get(b.id) } : b
      );
      setProductBatches(productId, nextBatches);

      const nextSummary = summarizeProductBatches(item, nextBatches);
      item.stock_units = Math.round(nextSummary.totalStock);
      item.lot = nextSummary.nearestLot;
      item.expiration_date = nextSummary.nearestExpiration;
      item.updated_at = new Date().toISOString();

      const copy = buildStockChangeCopy(item, plan.actualDelta, nextSummary.totalStock, {
        isPackStep: Boolean(options.isPackStep),
      });
      const lotNote = plan.affectedLabels.length > 0 ? plan.affectedLabels.join(" + ") : "";
      const toastMsg = lotNote ? `${copy.toastMessage} · ${lotNote}` : copy.toastMessage;
      const moveDetail = lotNote ? `${copy.detail} · ${lotNote}` : copy.detail;

      showPumToast(toastMsg, plan.actualDelta > 0 ? "in" : "out");

      const flashDir = plan.actualDelta > 0 ? "in" : "out";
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
          for (const u of plan.updates) {
            const res = await service.updateBatch(u.id, { stock: u.nextStock });
            if (res.missingTable) {
              state.batchesTableMissing = true;
              break;
            }
            if (res.row) {
              upsertBatchLocal(res.row, false);
            }
          }
          await syncInventoryMirrorFromBatches(productId);
          await logMovementSafe({
            inventory_id: productId,
            product_name: snapshotName,
            type: copy.type,
            delta_units: Math.round(plan.actualDelta),
            detail: moveDetail,
          });
        })
        .catch((err) => {
          setProductBatches(productId, prevBatchesSnapshot);
          const current = getItemById(productId);
          if (current) {
            current.stock_units = prevItemSnapshot.stock_units;
            current.lot = prevItemSnapshot.lot;
            current.expiration_date = prevItemSnapshot.expiration_date;
            if (state.activeView === "inventory") renderInventory();
            if (state.selectedProductId === productId && !els.detailModal.classList.contains("hidden")) {
              renderProductDetail(current, false);
            }
          }
          showToast(err.message || "Error al actualizar el lote en Supabase.", "error");
        });

      state.stockQueues.set(productId, nextChain);
      return;
    }

    // Fallback clásico (cuando inventory_batches no existe aún o el producto no tiene lotes)
    const prevStock = item.stock_units;
    const nextStock = Math.max(0, prevStock + delta);
    const actualDelta = nextStock - prevStock;
    if (actualDelta === 0) return;

    const copy = buildStockChangeCopy(item, actualDelta, nextStock, {
      isPackStep: Boolean(options.isPackStep),
    });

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
    state.selectedBatchId = "auto";
    state.detailBatchEditingId = null;
    state.deleteConfirmArmed = false;
    els.btnDetailDelete.textContent = "Eliminar";
    els.detailCustomQty.value = "";
    closeDetailBatchEditor();
    renderProductDetail(item, false);
    els.detailModal.classList.remove("hidden");
    updateBodyModalLock();
  }

  function closeDetailModal() {
    state.selectedProductId = null;
    state.selectedBatchId = "auto";
    state.detailBatchEditingId = null;
    state.deleteConfirmArmed = false;
    closeDetailBatchEditor();
    els.detailModal.classList.add("hidden");
    updateBodyModalLock();
  }

  function openDetailBatchEditor(batch = null) {
    if (state.batchesTableMissing) {
      showToast("Ejecuta supabase_schema.sql en Supabase para habilitar múltiples lotes.", "warning");
      return;
    }
    const item = getItemById(state.selectedProductId);
    if (!item) return;
    const terms = getUnitTerms(inferPresentation(item), item.name);
    els.detailBatchStockLabel.textContent = `Cantidad (${terms.plural})`;

    if (batch) {
      state.detailBatchEditingId = batch.id;
      els.detailBatchEditId.value = batch.id;
      els.detailBatchEditorTitle.textContent = `Editar ${formatBatchLabel(batch)}`;
      els.detailBatchLot.value = batch.lot || "";
      els.detailBatchExp.value = batch.expiration_date || "";
      els.detailBatchStock.value = String(batch.stock);
    } else {
      state.detailBatchEditingId = null;
      els.detailBatchEditId.value = "";
      els.detailBatchEditorTitle.textContent = "Nuevo lote";
      els.detailBatchLot.value = "";
      els.detailBatchExp.value = "";
      els.detailBatchStock.value = "";
    }

    els.detailBatchEditor.classList.remove("hidden");
    setTimeout(() => els.detailBatchLot.focus(), 40);
  }

  function closeDetailBatchEditor() {
    state.detailBatchEditingId = null;
    if (els.detailBatchEditId) els.detailBatchEditId.value = "";
    if (els.detailBatchEditor) els.detailBatchEditor.classList.add("hidden");
  }

  async function handleDetailBatchSubmit(e) {
    e.preventDefault();
    const productId = state.selectedProductId;
    const item = getItemById(productId);
    if (!item) return;

    const lot = els.detailBatchLot.value.trim() || null;
    const exp = els.detailBatchExp.value.trim() || null;
    const stockVal = parseInteger(els.detailBatchStock.value);
    if (stockVal === null || stockVal < 0) {
      showToast("Ingresa una cantidad válida (0 o mayor).", "warning");
      els.detailBatchStock.focus();
      return;
    }

    const editingId = els.detailBatchEditId.value.trim();
    els.btnDetailBatchSave.disabled = true;
    els.btnDetailBatchSave.textContent = "Guardando…";

    try {
      const existingBatches = getProductBatches(productId);
      const prevTotal = summarizeProductBatches(item, existingBatches).totalStock;

      // Si es el primer lote de un producto legado con stock previo y no hay lotes en la tabla,
      // creamos el lote nuevo directamente (el usuario controla las cantidades exactas).
      let res;
      if (editingId) {
        res = await service.updateBatch(editingId, {
          lot,
          expiration_date: exp,
          stock: stockVal,
        });
      } else {
        res = await service.createBatch({
          inventory_id: productId,
          lot,
          expiration_date: exp,
          stock: stockVal,
        });
      }

      if (res.missingTable) {
        state.batchesTableMissing = true;
        closeDetailBatchEditor();
        renderProductDetail(item, false);
        showToast("Ejecuta supabase_schema.sql en Supabase para guardar lotes.", "warning", 4500);
        return;
      }

      if (res.row) {
        upsertBatchLocal(res.row, false);
      }

      await syncInventoryMirrorFromBatches(productId);
      closeDetailBatchEditor();

      const freshItem = getItemById(productId) || item;
      const nextSummary = summarizeProductBatches(freshItem, getProductBatches(productId));
      const delta = Math.round(nextSummary.totalStock - prevTotal);
      const terms = getUnitTerms(inferPresentation(freshItem), freshItem.name);
      const lotLabel = formatBatchLabel({ lot });

      showPumToast(
        editingId
          ? `${lotLabel} actualizado · Total ${nextSummary.totalStock} ${nextSummary.totalStock === 1 ? terms.singular : terms.plural}`
          : `${lotLabel} agregado (+${formatQuantity(stockVal, terms.singular, terms.plural)})`,
        delta < 0 ? "out" : "in"
      );

      renderProductDetail(freshItem, true);
      if (state.activeView === "inventory") {
        renderInventory(productId, delta < 0 ? "out" : "in");
      }

      await logMovementSafe({
        inventory_id: productId,
        product_name: freshItem.name,
        type: delta > 0 ? "entrada" : delta < 0 ? "salida" : "edicion",
        delta_units: delta,
        detail: editingId
          ? `Lote editado · ${lotLabel} (${formatQuantity(stockVal, terms.singular, terms.plural)})`
          : `Nuevo lote · ${lotLabel} (+${formatQuantity(stockVal, terms.singular, terms.plural)})`,
      });
    } catch (err) {
      showToast(err && err.message ? err.message : "No se pudo guardar el lote.", "error");
    } finally {
      els.btnDetailBatchSave.disabled = false;
      els.btnDetailBatchSave.textContent = "Guardar lote";
    }
  }

  async function handleDetailBatchDelete(batchId) {
    const productId = state.selectedProductId;
    const item = getItemById(productId);
    if (!item || !batchId) return;

    const batches = getProductBatches(productId);
    const target = batches.find((b) => b.id === batchId);
    if (!target) return;

    try {
      const res = await service.deleteBatch(batchId);
      if (res.missingTable) {
        state.batchesTableMissing = true;
        renderProductDetail(item, false);
        return;
      }

      removeBatchLocal(batchId, productId);
      await syncInventoryMirrorFromBatches(productId);

      const freshItem = getItemById(productId) || item;
      const lotLabel = formatBatchLabel(target);
      showToast(`${lotLabel} eliminado.`, "info");
      renderProductDetail(freshItem, false);
      if (state.activeView === "inventory") renderInventory(productId, "out");

      await logMovementSafe({
        inventory_id: productId,
        product_name: freshItem.name,
        type: "edicion",
        delta_units: -Math.round(target.stock || 0),
        detail: `Lote eliminado · ${lotLabel}`,
      });
    } catch (err) {
      showToast(err && err.message ? err.message : "No se pudo eliminar el lote.", "error");
    }
  }

  function renderDetailBatchesUI(item, eff, terms) {
    const batches = getProductBatches(item.id);
    const summary = eff._batchSummary;

    els.detailBatchesMissingNote.classList.toggle("hidden", !state.batchesTableMissing);
    els.btnDetailAddBatch.classList.toggle("hidden", state.batchesTableMissing);
    els.detailBatchesCount.textContent = String(batches.length);

    // Selector de lote para movimientos rápidos (FEFO automático por defecto)
    if (!state.batchesTableMissing && batches.length > 0) {
      els.detailBatchSelectorWrap.classList.remove("hidden");
      if (state.selectedBatchId !== "auto" && !batches.some((b) => b.id === state.selectedBatchId)) {
        state.selectedBatchId = "auto";
      }

      const opts = [`<option value="auto">Automático FEFO (caduca primero)</option>`];
      batches.forEach((b) => {
        const expText = b.expiration_date ? `Cad. ${b.expiration_date}` : "Sin caducidad";
        const qtyText = formatQuantity(b.stock, terms.short, terms.short);
        opts.push(
          `<option value="${escapeHtml(b.id)}">${escapeHtml(formatBatchLabel(b))} · ${escapeHtml(expText)} (${escapeHtml(qtyText)})</option>`
        );
      });
      els.detailBatchSelect.innerHTML = opts.join("");
      els.detailBatchSelect.value = state.selectedBatchId;

      if (state.selectedBatchId === "auto") {
        const nextFefo = summary.nextFefoBatch;
        if (nextFefo && nextFefo.stock > 0) {
          const expPart = nextFefo.expiration_date ? `cad. ${nextFefo.expiration_date}` : "sin caducidad";
          els.detailBatchFefoHint.textContent = `Siguiente salida FEFO: ${formatBatchLabel(nextFefo)} (${expPart})`;
        } else {
          els.detailBatchFefoHint.textContent = "Sin stock disponible en lotes activos";
        }
      } else {
        const chosen = batches.find((b) => b.id === state.selectedBatchId);
        els.detailBatchFefoHint.textContent = chosen
          ? `Aplicando directo a ${formatBatchLabel(chosen)} (${formatQuantity(chosen.stock, terms.singular, terms.plural)})`
          : "";
      }
    } else {
      els.detailBatchSelectorWrap.classList.add("hidden");
      state.selectedBatchId = "auto";
    }

    // Lista de lotes
    if (state.batchesTableMissing) {
      const legacyParts = [];
      if (item.lot) legacyParts.push(`Lote ${item.lot}`);
      if (item.expiration_date) legacyParts.push(`Cad. ${item.expiration_date}`);
      els.detailBatchesList.innerHTML = `<div class="batches-empty-hint">${
        legacyParts.length ? escapeHtml(legacyParts.join(" · ")) : "Modo clásico: un lote por producto."
      }</div>`;
      return;
    }

    if (batches.length === 0) {
      els.detailBatchesList.innerHTML = `
        <div class="batches-empty-hint">
          Sin lotes individuales aún. Pulsa <strong>+ Agregar lote</strong> para llevar caducidades FEFO por separado.
        </div>`;
      return;
    }

    const nextFefoId = summary.nextFefoBatch && summary.nextFefoBatch.stock > 0 ? summary.nextFefoBatch.id : null;
    els.detailBatchesList.innerHTML = batches
      .map((b) => {
        const exp = getExpirationStatus(b.expiration_date);
        const isFefoFirst = b.id === nextFefoId;
        const isSelected = state.selectedBatchId === b.id;
        const expBadge = !exp
          ? `<span class="batch-exp-pill batch-exp-none">Sin caducidad</span>`
          : exp.level === "expired"
          ? `<span class="batch-exp-pill batch-exp-danger">${escapeHtml(exp.label)}</span>`
          : exp.level === "soon"
          ? `<span class="batch-exp-pill batch-exp-warn">${escapeHtml(exp.label)}</span>`
          : `<span class="batch-exp-pill batch-exp-ok">Cad. ${escapeHtml(exp.label)}</span>`;

        const qtyUnit = b.stock === 1 ? terms.singular : terms.plural;
        return `
          <div class="batch-row-card${isFefoFirst ? " is-fefo-next" : ""}${isSelected ? " is-selected" : ""}${b.stock <= 0 ? " is-empty" : ""}" data-batch-id="${escapeHtml(b.id)}">
            <div class="batch-row-top">
              <div class="batch-row-info">
                <div class="batch-row-name-line">
                  <strong class="batch-row-lot">${escapeHtml(formatBatchLabel(b))}</strong>
                  ${isFefoFirst ? `<span class="batch-fefo-tag">FEFO #1</span>` : ""}
                </div>
                <div class="batch-row-exp-line">${expBadge}</div>
              </div>
              <div class="batch-row-stock-pill">
                <span class="batch-stock-num tabular">${b.stock}</span>
                <span class="batch-stock-unit">${escapeHtml(qtyUnit)}</span>
              </div>
            </div>
            <div class="batch-row-actions">
              <button type="button" class="batch-mini-btn batch-mini-out" data-batch-action="minus" data-batch-id="${escapeHtml(b.id)}" ${b.stock <= 0 ? "disabled" : ""}>−1</button>
              <button type="button" class="batch-mini-btn batch-mini-in" data-batch-action="plus" data-batch-id="${escapeHtml(b.id)}">+1</button>
              <button type="button" class="batch-mini-btn" data-batch-action="edit" data-batch-id="${escapeHtml(b.id)}">Editar</button>
              <button type="button" class="batch-mini-btn batch-mini-del" data-batch-action="delete" data-batch-id="${escapeHtml(b.id)}">Eliminar</button>
            </div>
          </div>
        `;
      })
      .join("");
  }

  function renderProductDetail(item, bounce = false) {
    const eff = getEffectiveProduct(item);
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
    els.detailStockCount.textContent = String(eff.stock_units);
    els.detailStockUnit.textContent = eff.stock_units === 1 ? terms.singular : terms.plural;
    els.detailMinAlertLabel.textContent = `Mínimo: ${item.min_stock_alert}`;

    if (bounce) {
      triggerNumberBounce(els.detailStockCount);
    }

    const low = isLowStock(eff);
    const out = eff.stock_units <= 0;
    els.detailStockHero.classList.toggle("is-low-stock", low && !out);
    els.detailStockHero.classList.toggle("is-out-of-stock", out);

    // Badges
    const badges = [];
    if (out) badges.push(`<span class="badge badge-danger">Agotado</span>`);
    else if (low) badges.push(`<span class="badge badge-warning">Stock bajo</span>`);
    else badges.push(`<span class="badge badge-success">Stock saludable</span>`);

    const exp = getExpirationStatus(eff.expiration_date);
    if (exp && exp.level === "expired") {
      badges.push(`<span class="badge badge-danger">${escapeHtml(exp.label)}</span>`);
    } else if (exp && exp.level === "soon") {
      badges.push(`<span class="badge badge-warning">${escapeHtml(exp.label)}</span>`);
    }
    if (eff._batchSummary.batchCount > 1) {
      badges.push(`<span class="badge badge-batches">${eff._batchSummary.batchCount} lotes</span>`);
    }
    els.detailBadges.innerHTML = badges.join("");

    // Breakdown & pack buttons (±1 caja / blíster / frasco)
    if (item.units_per_box > 1 && terms.packSingular) {
      els.detailStockBoxes.textContent = formatBoxBreakdown(eff);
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
      els.detailStockBoxes.textContent = formatBoxBreakdown(eff);
      els.detailStockBoxes.classList.remove("hidden");
      els.btnOutBox.classList.add("hidden");
      els.btnInBox.classList.add("hidden");
    }

    renderDetailBatchesUI(item, eff, terms);

    const activeSelectedBatch =
      state.selectedBatchId !== "auto"
        ? getProductBatches(item.id).find((b) => b.id === state.selectedBatchId) || null
        : null;
    const outDisabled = activeSelectedBatch ? activeSelectedBatch.stock <= 0 : eff.stock_units <= 0;

    els.detailModal.querySelectorAll(".move-out").forEach((btn) => {
      btn.disabled = outDisabled;
    });
    els.btnCustomOut.disabled = outDisabled;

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
    if (eff.lot) lotParts.push(`Lote: ${eff.lot}`);
    if (eff.expiration_date) lotParts.push(`Cad: ${eff.expiration_date}`);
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

  function isFormMultiBatchMode() {
    return Array.isArray(state.form.batches) && state.form.batches.length > 1;
  }

  function getFormBatchesTotalStock() {
    return state.form.batches.reduce((sum, b) => sum + (parseInteger(b.stock) || 0), 0);
  }

  function renderFormBatches() {
    if (!els.formBatchesList) return;
    if (!Array.isArray(state.form.batches) || state.form.batches.length === 0) {
      state.form.batches = [{ id: null, lot: "", expiration_date: "", stock: "" }];
    }

    const isMulti = isFormMultiBatchMode();
    const terms = getUnitTerms(state.form.presentation, els.fieldName.value);

    if (!isMulti) {
      const b = state.form.batches[0];
      els.formBatchesSummary.classList.add("hidden");
      els.formBatchesList.innerHTML = `
        <div class="form-row-2" data-form-batch-idx="0">
          <div class="form-group">
            <label for="form-batch-lot-0" class="field-label">Lote (opcional)</label>
            <input
              type="text"
              id="form-batch-lot-0"
              class="form-input"
              data-batch-field="lot"
              data-batch-idx="0"
              value="${escapeHtml(b.lot || "")}"
              placeholder="Ej. L-2026-09"
              autocomplete="off"
            />
          </div>
          <div class="form-group">
            <label for="form-batch-exp-0" class="field-label">Fecha de caducidad</label>
            <input
              type="date"
              id="form-batch-exp-0"
              class="form-input"
              data-batch-field="expiration_date"
              data-batch-idx="0"
              value="${escapeHtml(b.expiration_date || "")}"
            />
          </div>
        </div>
      `;
    } else {
      const total = getFormBatchesTotalStock();
      els.formBatchesSummary.textContent = `Total: ${formatQuantity(total, terms.singular, terms.plural)} en ${state.form.batches.length} lotes`;
      els.formBatchesSummary.classList.remove("hidden");

      els.formBatchesList.innerHTML = state.form.batches
        .map(
          (b, idx) => `
            <div class="form-batch-item" data-form-batch-idx="${idx}">
              <div class="form-batch-item-head">
                <span class="form-batch-badge">Lote #${idx + 1}</span>
                <button
                  type="button"
                  class="form-batch-remove-btn"
                  data-remove-form-batch="${idx}"
                  aria-label="Eliminar lote ${idx + 1}"
                >Quitar</button>
              </div>
              <div class="form-batch-grid">
                <div class="form-group">
                  <label for="form-batch-lot-${idx}" class="field-label">Núm. lote</label>
                  <input
                    type="text"
                    id="form-batch-lot-${idx}"
                    class="form-input"
                    data-batch-field="lot"
                    data-batch-idx="${idx}"
                    value="${escapeHtml(b.lot || "")}"
                    placeholder="Ej. L-2026-09"
                    autocomplete="off"
                  />
                </div>
                <div class="form-group">
                  <label for="form-batch-exp-${idx}" class="field-label">Caducidad</label>
                  <input
                    type="date"
                    id="form-batch-exp-${idx}"
                    class="form-input"
                    data-batch-field="expiration_date"
                    data-batch-idx="${idx}"
                    value="${escapeHtml(b.expiration_date || "")}"
                  />
                </div>
                <div class="form-group">
                  <label for="form-batch-stock-${idx}" class="field-label">Cant. (${escapeHtml(terms.short)})</label>
                  <input
                    type="text"
                    id="form-batch-stock-${idx}"
                    class="form-input num-input"
                    inputmode="numeric"
                    data-batch-field="stock"
                    data-batch-idx="${idx}"
                    value="${escapeHtml(b.stock === "" || b.stock == null ? "" : String(b.stock))}"
                    placeholder="0"
                    autocomplete="off"
                  />
                </div>
              </div>
            </div>
          `
        )
        .join("");
    }

    syncStockFieldLabelAndConversion();
  }

  function addFormBatchRow() {
    const pres = state.form.presentation;
    const meta = PRESENTATION_META[pres] || PRESENTATION_META.piece;
    const isEditing = Boolean(state.form.editingId);
    const unitsPerBox = meta.hasPackField ? Math.max(1, parseInteger(els.fieldUnitsPerBox.value) || 1) : 1;

    if (state.form.batches.length === 1) {
      const rawStock = parseInteger(els.fieldStock.value);
      if (rawStock !== null) {
        const capturingInBoxes =
          meta.hasPackField && (!isEditing || state.form.editStockInputMode === "boxes");
        const totalUnits = capturingInBoxes
          ? computeTotalUnitsFromBoxes(rawStock, unitsPerBox)
          : rawStock;
        state.form.batches[0].stock = String(totalUnits);
      }
    }

    state.form.batches.push({ id: null, lot: "", expiration_date: "", stock: "" });
    renderFormBatches();

    const newIdx = state.form.batches.length - 1;
    const newInput = document.getElementById(`form-batch-lot-${newIdx}`);
    if (newInput) newInput.focus();
  }

  function removeFormBatchRow(idx) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= state.form.batches.length) return;
    if (state.form.batches.length <= 1) return;
    state.form.batches.splice(idx, 1);

    if (state.form.batches.length === 1) {
      const remainingStock = state.form.batches[0].stock;
      if (remainingStock !== "" && remainingStock != null) {
        state.form.editStockInputMode = "units";
        els.fieldStock.value = String(remainingStock);
      }
    }
    renderFormBatches();
  }

  function handleGenerateInternalCode() {
    const code = generateNextInternalCode(state.items, "AML");
    els.fieldBarcode.value = code;
    els.fieldBarcode.focus();
    try {
      els.fieldBarcode.select();
    } catch (_) {
      // Ignorar
    }
    showToast(`Código interno generado: ${code}`, "success");
  }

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
    if (meta.hasPackField && isEditing && !isFormMultiBatchMode()) {
      els.editStockUnitToggle.classList.remove("hidden");
    } else {
      els.editStockUnitToggle.classList.add("hidden");
      state.form.editStockInputMode = meta.hasPackField && !isFormMultiBatchMode() ? "boxes" : "units";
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

    els.labelMinAlert.textContent = `Alerta mínimo (${terms.short})`;

    if (isFormMultiBatchMode()) {
      const totalUnits = getFormBatchesTotalStock();
      els.labelStock.textContent = `Stock total (${terms.plural}, suma de lotes)`;
      els.fieldStock.value = String(totalUnits);
      els.fieldStock.readOnly = true;
      els.fieldStock.classList.add("input-readonly-auto");
      els.editStockUnitToggle.classList.add("hidden");
      els.formBatchesSummary.textContent = `Total: ${formatQuantity(totalUnits, terms.singular, terms.plural)} en ${state.form.batches.length} lotes`;
      els.formBatchesSummary.classList.remove("hidden");

      if (meta.hasPackField && unitsPerBox > 1) {
        els.boxConversionBanner.classList.remove("hidden");
        els.boxConversionText.textContent = formatBoxBreakdown(
          totalUnits,
          unitsPerBox,
          pres,
          els.fieldName.value
        );
      } else {
        els.boxConversionBanner.classList.add("hidden");
      }
      return;
    }

    els.fieldStock.readOnly = false;
    els.fieldStock.classList.remove("input-readonly-auto");
    if (meta.hasPackField && isEditing) {
      els.editStockUnitToggle.classList.remove("hidden");
    }

    const stockInputVal = parseInteger(els.fieldStock.value);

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
      const eff = getEffectiveProduct(editItem);
      const existingBatches = getProductBatches(editItem.id);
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
      els.fieldStock.value = String(eff.stock_units);
      els.fieldMinAlert.value = String(editItem.min_stock_alert);

      if (existingBatches.length > 0) {
        state.form.batches = existingBatches.map((b) => ({
          id: b.id,
          lot: b.lot || "",
          expiration_date: b.expiration_date || "",
          stock: String(b.stock),
        }));
      } else {
        state.form.batches = [
          {
            id: null,
            lot: editItem.lot || "",
            expiration_date: editItem.expiration_date || "",
            stock: String(editItem.stock_units),
          },
        ];
      }

      state.form.editStockInputMode = "units";
      setPresentation(pres);
      setEditStockInputMode("units");
      renderFormBatches();
    } else {
      state.form.editingId = null;
      els.productModalTitle.textContent = "Nuevo producto";
      els.btnSaveProduct.textContent = "Guardar producto";
      els.fieldId.value = "";
      els.fieldName.value = "";
      els.fieldActiveIngredient.value = "";
      els.fieldBarcode.value = prefillBarcode || "";
      els.fieldUnitsPerBox.value = "";
      els.fieldBoxCost.value = "";
      els.fieldUnitPrice.value = "";
      els.fieldStock.value = "";
      els.fieldMinAlert.value = "";
      state.form.batches = [{ id: null, lot: "", expiration_date: "", stock: "" }];

      setPresentation("piece");
      renderFormBatches();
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

    const isEditing = Boolean(state.form.editingId);
    const prevItem = isEditing ? getItemById(state.form.editingId) : null;
    const prevEffectiveStock = prevItem ? getEffectiveProduct(prevItem).stock_units : 0;
    const existingBatches = isEditing ? getProductBatches(state.form.editingId) : [];

    let stockUnits = 0;
    let desiredBatches = [];

    if (isFormMultiBatchMode()) {
      desiredBatches = state.form.batches.map((b) => ({
        id: b.id || null,
        lot: (b.lot || "").trim() || null,
        expiration_date: (b.expiration_date || "").trim() || null,
        stock: parseInteger(b.stock) || 0,
      }));
      stockUnits = desiredBatches.reduce((sum, b) => sum + b.stock, 0);
    } else {
      const rawStock = parseInteger(els.fieldStock.value) || 0;
      const capturingInBoxes =
        meta.hasPackField && (!isEditing || state.form.editStockInputMode === "boxes");
      stockUnits = capturingInBoxes
        ? computeTotalUnitsFromBoxes(rawStock, unitsPerBox)
        : rawStock;
      const single = state.form.batches[0] || { id: null, lot: "", expiration_date: "" };
      desiredBatches = [
        {
          id: single.id || null,
          lot: (single.lot || "").trim() || null,
          expiration_date: (single.expiration_date || "").trim() || null,
          stock: stockUnits,
        },
      ];
    }

    const batchPreview = summarizeProductBatches({ stock_units: stockUnits }, desiredBatches);

    const payload = {
      name,
      active_ingredient: els.fieldActiveIngredient.value.trim() || null,
      barcode: els.fieldBarcode.value.trim() || null,
      presentation: pres,
      units_per_box: unitsPerBox,
      min_stock_alert: minAlert,
      box_cost: boxCost,
      unit_price: unitPrice,
      stock_units: Math.round(stockUnits),
      lot: batchPreview.nearestLot,
      expiration_date: batchPreview.nearestExpiration,
    };

    state.form.saving = true;
    els.btnSaveProduct.disabled = true;
    els.btnSaveProduct.textContent = "Guardando…";

    try {
      let saved;
      if (isEditing) {
        saved = await service.updateProduct(state.form.editingId, payload);
      } else {
        saved = await service.createProduct(payload);
      }

      // Sincronizar lotes en inventory_batches (si la tabla existe)
      let batchesMissingOnSave = false;
      if (!state.batchesTableMissing) {
        const shouldSyncBatches =
          desiredBatches.length > 1 ||
          existingBatches.length > 0 ||
          desiredBatches.some((b) => b.stock > 0 || b.lot || b.expiration_date);
        if (shouldSyncBatches) {
          const syncRes = await service.syncProductBatches(saved.id, desiredBatches, existingBatches);
          if (syncRes.missingTable) {
            state.batchesTableMissing = true;
            batchesMissingOnSave = true;
          } else {
            setProductBatches(saved.id, syncRes.rows || []);
          }
        }
      } else if (desiredBatches.length > 1) {
        batchesMissingOnSave = true;
      }

      if (isEditing) {
        const delta = Math.round(stockUnits - prevEffectiveStock);
        showPumToast(`Producto actualizado: ${saved.name}`, delta < 0 ? "out" : "in");
        if (payload.active_ingredient && !service.supportsActiveIngredient) {
          showToast(
            "Producto guardado. Ejecuta supabase_schema.sql en Supabase para guardar Principio activo.",
            "warning",
            4800
          );
        }
        if (batchesMissingOnSave && desiredBatches.length > 1) {
          showToast(
            "Producto guardado. Ejecuta supabase_schema.sql para guardar múltiples lotes (inventory_batches).",
            "warning",
            4800
          );
        }
        upsertItemLocal(saved, delta < 0 ? "out" : "in");
        closeProductModal();

        const editDetail =
          delta !== 0
            ? `Edición (${delta > 0 ? "+" : "−"}${formatQuantity(Math.abs(delta), terms.singular, terms.plural)} · Total ${stockUnits})`
            : `Edición · ${formatPresentationSummary(saved)}`;
        await logMovementSafe({
          inventory_id: saved.id,
          product_name: saved.name,
          type: "edicion",
          delta_units: delta,
          detail: editDetail,
        });
      } else {
        const qtyLabel = formatQuantity(stockUnits, terms.singular, terms.plural);
        showPumToast(`¡Listo! Alta de ${saved.name} (${qtyLabel})`, "alta");
        if (payload.active_ingredient && !service.supportsActiveIngredient) {
          showToast(
            "Producto guardado. Ejecuta supabase_schema.sql en Supabase para guardar Principio activo.",
            "warning",
            4800
          );
        }
        if (batchesMissingOnSave && desiredBatches.length > 1) {
          showToast(
            "Producto guardado. Ejecuta supabase_schema.sql para guardar múltiples lotes (inventory_batches).",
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
          delta_units: Math.round(stockUnits),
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

    els.detailBatchSelect.addEventListener("change", () => {
      state.selectedBatchId = els.detailBatchSelect.value || "auto";
      const item = getItemById(state.selectedProductId);
      if (item) renderProductDetail(item, false);
    });

    els.detailModal.querySelectorAll(".move-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!state.selectedProductId) return;
        const delta = parseInt(btn.dataset.delta, 10);
        const isPackStep = btn.dataset.packStep === "true";
        adjustProductStock(state.selectedProductId, delta, {
          isPackStep,
          targetBatchId: state.selectedBatchId,
        });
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
      adjustProductStock(state.selectedProductId, sign * qty, {
        isPackStep: false,
        targetBatchId: state.selectedBatchId,
      });
      els.detailCustomQty.value = "";
    };
    els.btnCustomOut.addEventListener("click", () => handleCustomMove(-1));
    els.btnCustomIn.addEventListener("click", () => handleCustomMove(1));

    // Detail batches panel (add, edit, delete, quick +/-1 per lot)
    els.btnDetailAddBatch.addEventListener("click", () => openDetailBatchEditor(null));
    els.btnCopyBatchesSql.addEventListener("click", copySqlToClipboard);
    els.btnDetailBatchCancel.addEventListener("click", closeDetailBatchEditor);
    els.detailBatchEditor.addEventListener("submit", handleDetailBatchSubmit);
    selectAllOnFocus(els.detailBatchStock);
    els.detailBatchStock.addEventListener("input", () => {
      const clean = sanitizeIntegerInput(els.detailBatchStock.value);
      if (els.detailBatchStock.value !== clean) els.detailBatchStock.value = clean;
    });

    els.detailBatchesList.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-batch-action]");
      if (!btn || !state.selectedProductId) return;
      const action = btn.dataset.batchAction;
      const batchId = btn.dataset.batchId;
      if (!batchId) return;

      if (action === "minus") {
        adjustProductStock(state.selectedProductId, -1, { isPackStep: false, targetBatchId: batchId });
      } else if (action === "plus") {
        adjustProductStock(state.selectedProductId, 1, { isPackStep: false, targetBatchId: batchId });
      } else if (action === "edit") {
        const batch = getProductBatches(state.selectedProductId).find((b) => b.id === batchId);
        if (batch) openDetailBatchEditor(batch);
      } else if (action === "delete") {
        handleDetailBatchDelete(batchId);
      }
    });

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
      const deletedStock = deletedItem ? getEffectiveProduct(deletedItem).stock_units : 0;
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
            delta_units: -Math.round(deletedStock),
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

    // Inline camera & internal code generator inside form
    els.btnScanBarcodeField.addEventListener("click", () => openScannerModal("form"));
    els.btnGenerateInternalCode.addEventListener("click", handleGenerateInternalCode);

    // Multi-batch form controls
    els.btnFormAddBatch.addEventListener("click", addFormBatchRow);
    els.formBatchesList.addEventListener("input", (e) => {
      const field = e.target.dataset && e.target.dataset.batchField;
      const idx = parseInt(e.target.dataset && e.target.dataset.batchIdx, 10);
      if (!field || !Number.isInteger(idx) || !state.form.batches[idx]) return;

      if (field === "stock") {
        const clean = sanitizeIntegerInput(e.target.value);
        if (e.target.value !== clean) e.target.value = clean;
        state.form.batches[idx].stock = clean;
        syncStockFieldLabelAndConversion();
      } else {
        state.form.batches[idx][field] = e.target.value;
      }
    });
    els.formBatchesList.addEventListener("click", (e) => {
      const removeBtn = e.target.closest("[data-remove-form-batch]");
      if (!removeBtn) return;
      const idx = parseInt(removeBtn.dataset.removeFormBatch, 10);
      removeFormBatchRow(idx);
    });

    // Veterinary presentation selector (4 options)
    els.presentationBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        setPresentation(btn.dataset.presentation);
        if (isFormMultiBatchMode()) renderFormBatches();
      });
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
      state.batchesByProduct.clear();
      state.batchesTableMissing = false;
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
