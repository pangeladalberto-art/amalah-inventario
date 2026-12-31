# Clínica Veterinaria Amalah — Control de Inventario en Tiempo Real

Aplicación web independiente, **mobile-first**, con estética retro-clínica (bordes oscuros definidos, sombras sólidas tipo sticker y tipografía de alto contraste), conectada directamente a **Supabase Realtime** para que varios celulares de la clínica trabajen en paralelo sobre el mismo inventario.

## Funcionalidades principales

1. **Sincronización en tiempo real con Supabase (`inventory` + `inventory_movements`)**
   - Lectura y escritura directas en las tablas `public.inventory` y `public.inventory_movements` (nunca guarda el inventario en `localStorage`).
   - Pestaña visible **`Movimientos`** con filtros (`Todos`, `Entradas`, `Salidas`, `Altas y ediciones`), indicador de nuevos movimientos cuando llegan desde otro celular y tiempo relativo en vivo (`hace un momento`, `hace 5 min`, etc.).
   - Alertas visuales automáticas cuando `stock_units <= min_stock_alert` (**Stock bajo** / **Agotado**) y alertas de caducidad próxima o vencida.
   - Si todavía no ejecutas la migración de `inventory_movements` o las columnas `presentation` / `active_ingredient`, la app sigue operando sin romperse y muestra un aviso o tarjeta con el SQL listo para copiar.

2. **Escáner de códigos de barras y QR con cámara trasera (`html5-qrcode`)**
   - Soporta **EAN-13, EAN-8, UPC-A, Code 128 y QR** usando la cámara trasera (`facingMode: "environment"`), linterna y captura manual / lector USB como respaldo.
   - Botón principal **Escanear**:
     - Si el código **ya existe** en Supabase: abre la **Ficha del producto** con botones rápidos de entrada y salida (`±1`, `±5`, `±1 caja/blíster/frasco`).
     - Si el código **no existe**: abre **Nuevo producto** con el código de barras ya llenado.
   - Botón de cámara junto al campo **Código de barras** dentro del formulario.

3. **Presentaciones veterinarias intuitivas**
   - Selector de 4 presentaciones claras:
     - **Pieza / Frasco / Shampoo** (ej. 1 botella, 1 collar, 1 shampoo).
     - **Caja con tabletas / cápsulas** (pregunta *¿Cuántas tabletas trae la caja?*).
     - **Blíster / Sobre** (pregunta *¿Cuántas piezas trae el blíster?*).
     - **Dosis / Frasco ml** (vacunas o jarabes por dosis o ml).
   - Muestra y registra la unidad real en tarjetas, ficha y movimientos (ej. `Caja con 30 tabletas`, `2 frascos`, `Quedan 90 tabletas`).

4. **Formato inteligente de precios y costos**
   - Enteros sin `.00` innecesario (`120` → **`$120`**).
   - Decimales respetados (`120.5` / `12.50` → **`$120.50`** / **`$12.50`**).
   - Escribir `120` en campos numéricos siempre permanece `120` (nunca se convierte en `1.20`), dejando claro cuándo se captura el **costo de la caja/blíster/frasco completo** vs el **costo por tableta/unidad**.

5. **Lote y Caducidad visibles + Feedback «¡Pum!»**
   - Campos **Lote (opcional)** y **Fecha de caducidad** siempre visibles lado a lado justo antes de **Guardar producto**.
   - Cada entrada, salida o alta dispara un banner/toast animado estilo sticker (`ENTRADA`, `SALIDA`, `ALTA`), vibración corta (`navigator.vibrate(40)` si el dispositivo la soporta) y un rebote/flash numérico en la tarjeta del producto.

## Estructura del proyecto

```text
amalah-inventario/
├── index.html             # Interfaz mobile-first (Inventario + Movimientos + Modales)
├── styles.css             # Sistema de diseño retro-clínico Vanilla CSS
├── config.js              # Credenciales de Supabase (inventory + inventory_movements)
├── supabase-service.js    # Cliente Supabase CRUD + Realtime dual-tabla
├── scanner.js             # Escáner de cámara trasera (html5-qrcode)
├── app.js                 # Lógica principal, presentaciones, precios y feedback ¡Pum!
├── supabase_schema.sql    # Script SQL idempotente (migración + movimientos + Realtime)
├── manifest.json          # Manifiesto PWA (instalar en pantalla de inicio)
├── assets/icon.svg        # Ícono de Clínica Veterinaria Amalah
└── vendor/
    ├── supabase.min.js     # @supabase/supabase-js v2.49.4 (local)
    └── html5-qrcode.min.js # html5-qrcode v2.3.8 (local)
```

## Migración en Supabase (actualización)

Ejecuta [`supabase_schema.sql`](./supabase_schema.sql) en **Supabase Dashboard → SQL Editor → New Query → Run**.  
Es **idempotente** (seguro aunque ya tengas productos en `inventory`):
- Agrega las columnas `presentation` (asignando `box_tablets` a productos con `units_per_box > 1` y `piece` al resto) y `active_ingredient` (**Principio activo**, con índice de búsqueda) a `public.inventory`.
- Crea la tabla `public.inventory_batches` para múltiples lotes y caducidades por producto (**FEFO**), migra de forma segura el lote inicial de productos existentes que aún no tienen lotes, y activa RLS y Realtime.
- Crea la tabla `public.inventory_movements` con índices, políticas RLS y publicación en `supabase_realtime`.

## Despliegue en Vercel

El repositorio `pangeladalberto-art/amalah-inventario` está listo para desplegarse como sitio estático (`Framework Preset: Other`, sin build command) en HTTPS para usar la cámara trasera y Supabase Realtime en varios celulares.
