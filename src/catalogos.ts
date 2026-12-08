// Administración de catálogos: máquinas y componentes.
// Archivo nuevo: no modifica ninguna ruta existente. Todas las rutas piden sesión;
// las que cambian datos piden rol "admin".
import type { Express, Request, Response, NextFunction, RequestHandler } from "express";
import type { Pool, PoolClient } from "pg";

type Middleware = (req: Request, res: Response, next: NextFunction) => unknown;

const soloAdmin: RequestHandler = (req, res, next) => {
  if (req.usuario?.rol !== "admin") {
    res.status(403).json({ error: "Solo un administrador puede cambiar los catálogos" });
    return;
  }
  next();
};

// Asignar tipos lo pueden hacer admin y el rol "refacciones" (los mismos que editan refacciones)
const editorOAdmin: RequestHandler = (req, res, next) => {
  if (!["admin", "refacciones"].includes(String(req.usuario?.rol))) {
    res.status(403).json({ error: "No tienes permiso para editar refacciones" });
    return;
  }
  next();
};

const texto = (v: unknown, max = 120): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim().replace(/\s+/g, " ");
  if (s.length > max) throw Object.assign(new Error(`Texto demasiado largo (máx. ${max})`), { status: 400 });
  return s || null;
};

async function enTransaccion<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

const manejar = (fn: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
  try {
    await fn(req, res);
  } catch (e: any) {
    console.error("[catalogos]", e);
    res.status(e.status || 500).json({ error: e.status ? e.message : "Error en el servidor" });
  }
};

export function registrarCatalogos(app: Express, pool: Pool, verificarSesion: Middleware) {
  const auth = verificarSesion as RequestHandler;

  // Columna para refacciones que siempre se tienen aunque Odoo diga 0 (herramientas, equipos en vitrina…).
  // Se crea sola al arrancar; no cambia ningún dato existente (todas quedan en false).
  pool.query("ALTER TABLE refacciones ADD COLUMN IF NOT EXISTS siempre_disponible boolean NOT NULL DEFAULT false")
    .then(() => console.log("[catalogos] columna siempre_disponible lista"))
    .catch((e) => console.error("[catalogos] no se pudo crear siempre_disponible:", e.message));

  // Número de parte del fabricante y códigos de barras de la pieza (uno por línea)
  pool.query("ALTER TABLE refacciones ADD COLUMN IF NOT EXISTS num_parte text, ADD COLUMN IF NOT EXISTS codigos text")
    .catch((e) => console.error("[catalogos] no se pudo crear num_parte/codigos:", e.message));

  // Lo que la gente busca y no encuentra (para agregar palabras clave o códigos)
  pool.query(`CREATE TABLE IF NOT EXISTS busquedas_fallidas (
      clave text PRIMARY KEY,
      texto text NOT NULL,
      origen text NOT NULL DEFAULT 'busqueda',
      veces integer NOT NULL DEFAULT 1,
      primera timestamptz NOT NULL DEFAULT now(),
      ultima timestamptz NOT NULL DEFAULT now(),
      resuelta boolean NOT NULL DEFAULT false
    )`)
    .catch((e) => console.error("[catalogos] no se pudo crear busquedas_fallidas:", e.message));

  // Referencias borradas a mano: la importación de Odoo no las vuelve a crear
  pool.query(`CREATE TABLE IF NOT EXISTS refacciones_borradas (
      refinterna text PRIMARY KEY,
      nombre text,
      borrada_por integer,
      fecha timestamptz NOT NULL DEFAULT now()
    )`)
    .catch((e) => console.error("[catalogos] no se pudo crear refacciones_borradas:", e.message));

  // ===================== MÁQUINAS =====================

  // Lista con cuántas refacciones tiene cada máquina
  app.get("/catalogos/maquinas", auth, manejar(async (_req, res) => {
    const { rows } = await pool.query(`
      SELECT m.id, m.categoriaprin, m.maquinamod, m.maquinaesp, m.nombre,
             COUNT(DISTINCT rm.refaccion_id)::int AS refacciones
      FROM maquinas m
      LEFT JOIN refaccion_maquina rm ON rm.maquina_id = m.id
      GROUP BY m.id
      ORDER BY m.categoriaprin NULLS LAST, m.nombre NULLS LAST, m.id`);
    res.json(rows);
  }));

  // Crear
  app.post("/catalogos/maquinas", auth, soloAdmin, manejar(async (req, res) => {
    const nombre = texto(req.body?.nombre);
    if (!nombre) { res.status(400).json({ error: "Escribe el nombre de la máquina" }); return; }
    const existe = await pool.query("SELECT id FROM maquinas WHERE lower(nombre) = lower($1)", [nombre]);
    if (existe.rows.length) { res.status(409).json({ error: "Ya existe una máquina con ese nombre", id: existe.rows[0].id }); return; }
    const { rows: [m] } = await pool.query(
      `INSERT INTO maquinas (nombre, categoriaprin, maquinamod, maquinaesp) VALUES ($1, $2, $3, $4) RETURNING *`,
      [nombre, texto(req.body?.categoriaprin), texto(req.body?.maquinamod), texto(req.body?.maquinaesp)],
    );
    res.json(m);
  }));

  // Editar / renombrar
  app.put("/catalogos/maquinas/:id", auth, soloAdmin, manejar(async (req, res) => {
    const id = Number(req.params.id);
    const nombre = texto(req.body?.nombre);
    if (!nombre) { res.status(400).json({ error: "El nombre no puede quedar vacío" }); return; }
    const { rows: [m] } = await pool.query(
      `UPDATE maquinas SET nombre = $2, categoriaprin = $3, maquinamod = $4, maquinaesp = $5 WHERE id = $1 RETURNING *`,
      [id, nombre, texto(req.body?.categoriaprin), texto(req.body?.maquinamod), texto(req.body?.maquinaesp)],
    );
    if (!m) { res.status(404).json({ error: "No existe esa máquina" }); return; }
    res.json(m);
  }));

  // Unificar: las refacciones de :id pasan a "destino" y :id se elimina
  app.post("/catalogos/maquinas/:id/unificar", auth, soloAdmin, manejar(async (req, res) => {
    const origen = Number(req.params.id);
    const destino = Number(req.body?.destino);
    if (!destino || destino === origen) { res.status(400).json({ error: "Elige otra máquina como destino" }); return; }
    const r = await enTransaccion(pool, async (c) => {
      const ok = await c.query("SELECT id FROM maquinas WHERE id = ANY($1)", [[origen, destino]]);
      if (ok.rows.length !== 2) throw Object.assign(new Error("Alguna de las dos máquinas no existe"), { status: 404 });
      const movidas = await c.query(
        `INSERT INTO refaccion_maquina (refaccion_id, maquina_id)
         SELECT DISTINCT rm.refaccion_id, $2::int FROM refaccion_maquina rm
         WHERE rm.maquina_id = $1
           AND NOT EXISTS (SELECT 1 FROM refaccion_maquina x WHERE x.refaccion_id = rm.refaccion_id AND x.maquina_id = $2)`,
        [origen, destino],
      );
      await c.query("DELETE FROM refaccion_maquina WHERE maquina_id = $1", [origen]);
      await c.query("DELETE FROM maquinas WHERE id = $1", [origen]);
      return { movidas: movidas.rowCount };
    });
    res.json({ ok: true, ...r });
  }));

  // Eliminar (se quita de las refacciones que la tenían)
  app.delete("/catalogos/maquinas/:id", auth, soloAdmin, manejar(async (req, res) => {
    const id = Number(req.params.id);
    const r = await enTransaccion(pool, async (c) => {
      const quitadas = await c.query("DELETE FROM refaccion_maquina WHERE maquina_id = $1", [id]);
      const borrada = await c.query("DELETE FROM maquinas WHERE id = $1", [id]);
      if (!borrada.rowCount) throw Object.assign(new Error("No existe esa máquina"), { status: 404 });
      return { refacciones: quitadas.rowCount };
    });
    res.json({ ok: true, ...r });
  }));

  // ===================== COMPONENTES (usos_refaccion.area_maquina) =====================

  // Lista de todos los componentes en uso, con conteos
  app.get("/catalogos/componentes", auth, manejar(async (_req, res) => {
    const { rows } = await pool.query(`
      SELECT u.area_maquina AS nombre,
             COUNT(DISTINCT u.refaccion_id)::int AS refacciones,
             COUNT(o.id)::int AS orings
      FROM usos_refaccion u
      LEFT JOIN usos_oring o ON o.uso_id = u.id
      GROUP BY u.area_maquina
      ORDER BY lower(u.area_maquina)`);
    res.json(rows);
  }));

  // Renombrar o unificar: todo lo que diga "de" pasa a decir "a" (si la refacción ya tenía "a", se juntan y sus o-rings se conservan)
  app.put("/catalogos/componentes", auth, soloAdmin, manejar(async (req, res) => {
    const de = texto(req.body?.de);
    const a = texto(req.body?.a);
    if (!de || !a) { res.status(400).json({ error: "Faltan los nombres" }); return; }
    if (de === a) { res.json({ ok: true, cambiadas: 0 }); return; }
    const r = await enTransaccion(pool, async (c) => {
      // Refacciones que ya tienen el componente destino: mover o-rings y quitar el duplicado
      const dup = await c.query(
        `SELECT u.id AS uso_de, d.id AS uso_a FROM usos_refaccion u
         JOIN LATERAL (SELECT id FROM usos_refaccion x WHERE x.refaccion_id = u.refaccion_id AND x.area_maquina = $2 ORDER BY id LIMIT 1) d ON true
         WHERE u.area_maquina = $1`, [de, a]);
      for (const { uso_de, uso_a } of dup.rows) {
        await c.query("UPDATE usos_oring SET uso_id = $2 WHERE uso_id = $1", [uso_de, uso_a]);
        await c.query("DELETE FROM usos_refaccion WHERE id = $1", [uso_de]);
      }
      const cambiadas = await c.query("UPDATE usos_refaccion SET area_maquina = $2 WHERE area_maquina = $1", [de, a]);
      return { cambiadas: (cambiadas.rowCount || 0) + dup.rows.length };
    });
    res.json({ ok: true, ...r });
  }));

  // Eliminar un componente de todas las refacciones (también borra sus o-rings ligados)
  app.delete("/catalogos/componentes", auth, soloAdmin, manejar(async (req, res) => {
    const nombre = texto(req.body?.nombre ?? req.query?.nombre);
    if (!nombre) { res.status(400).json({ error: "Falta el nombre" }); return; }
    const r = await enTransaccion(pool, async (c) => {
      const orings = await c.query(
        "DELETE FROM usos_oring WHERE uso_id IN (SELECT id FROM usos_refaccion WHERE area_maquina = $1)", [nombre]);
      const usos = await c.query("DELETE FROM usos_refaccion WHERE area_maquina = $1", [nombre]);
      return { refacciones: usos.rowCount, orings: orings.rowCount };
    });
    res.json({ ok: true, ...r });
  }));

  // ===================== TIPOS DE REFACCIÓN (refacciones.tipoprod) =====================

  // Tipos en uso con su conteo
  app.get("/catalogos/tipos", auth, manejar(async (_req, res) => {
    const { rows } = await pool.query(`
      SELECT tipoprod AS nombre, COUNT(*)::int AS refacciones
      FROM refacciones WHERE tipoprod IS NOT NULL AND tipoprod <> ''
      GROUP BY tipoprod ORDER BY lower(tipoprod)`);
    res.json(rows);
  }));

  // Asignar un tipo a varias refacciones de una vez
  app.put("/catalogos/tipos/asignar", auth, editorOAdmin, manejar(async (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0) : [];
    if (!ids.length) { res.status(400).json({ error: "No hay refacciones seleccionadas" }); return; }
    if (ids.length > 10000) { res.status(400).json({ error: "Demasiadas refacciones a la vez" }); return; }
    const tipo = texto(req.body?.tipoprod, 80); // null = quitar el tipo
    const r = await pool.query(
      "UPDATE refacciones SET tipoprod = $1, updated_at = now() WHERE id = ANY($2::int[])",
      [tipo, ids],
    );
    res.json({ ok: true, actualizadas: r.rowCount });
  }));

  // Renombrar o unificar un tipo en todas las refacciones
  app.put("/catalogos/tipos/renombrar", auth, soloAdmin, manejar(async (req, res) => {
    const de = texto(req.body?.de, 80);
    const a = texto(req.body?.a, 80);
    if (!de || !a) { res.status(400).json({ error: "Faltan los nombres" }); return; }
    const r = await pool.query("UPDATE refacciones SET tipoprod = $2, updated_at = now() WHERE tipoprod = $1", [de, a]);
    res.json({ ok: true, cambiadas: r.rowCount });
  }));

  // ===================== SIEMPRE DISPONIBLE =====================
  // Marca o desmarca varias refacciones a la vez
  app.put("/catalogos/disponible", auth, editorOAdmin, manejar(async (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0) : [];
    if (!ids.length) { res.status(400).json({ error: "No hay refacciones seleccionadas" }); return; }
    if (ids.length > 10000) { res.status(400).json({ error: "Demasiadas refacciones a la vez" }); return; }
    const valor = req.body?.valor === true || req.body?.valor === "true";
    const r = await pool.query(
      "UPDATE refacciones SET siempre_disponible = $1, updated_at = now() WHERE id = ANY($2::int[])",
      [valor, ids],
    );
    res.json({ ok: true, actualizadas: r.rowCount });
  }));

  // ===================== ALTAS Y BAJAS =====================

  const idsDe = (v: unknown): number[] => (Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0) : []);

  // Crear una refacción. La foto, máquinas y componentes se agregan después con las rutas de edición.
  app.post("/catalogos/refacciones", auth, editorOAdmin, manejar(async (req, res) => {
    const b = req.body || {};
    const refinterna = texto(b.refinterna, 60);
    const nombreprod = texto(b.nombreprod, 300);
    if (!refinterna) { res.status(400).json({ error: "Falta la referencia interna" }); return; }
    if (!nombreprod) { res.status(400).json({ error: "Falta el nombre" }); return; }
    const existe = await pool.query("SELECT id, nombreprod FROM refacciones WHERE upper(refinterna) = upper($1)", [refinterna]);
    if (existe.rows.length) {
      res.status(409).json({ error: `La referencia ${refinterna} ya existe (${existe.rows[0].nombreprod})`, id: existe.rows[0].id });
      return;
    }
    const cantidad = Number(b.cantidad);
    const r = await enTransaccion(pool, async (c) => {
      const ins = await c.query(
        `INSERT INTO refacciones (refinterna, nombreprod, cantidad, unidad, ubicacion, tipoprod, marca, modelo, proveedor,
           medidas, observacion, nombre_comun, palclave, siempre_disponible, tipo, origen, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'refaccion','manual', now())
         RETURNING *`,
        [refinterna, nombreprod, Number.isFinite(cantidad) && cantidad >= 0 ? cantidad : 0,
          texto(b.unidad, 40), texto(b.ubicacion, 120), texto(b.tipoprod, 80), texto(b.marca, 120), texto(b.modelo, 120),
          texto(b.proveedor, 160), texto(b.medidas, 200), texto(b.observacion, 2000), texto(b.nombre_comun, 200),
          texto(b.palclave, 1000), b.siempre_disponible === true || b.siempre_disponible === "true"],
      );
      // Si se había borrado antes, deja de estar bloqueada para Odoo
      await c.query("DELETE FROM refacciones_borradas WHERE upper(refinterna) = upper($1)", [refinterna]);
      return ins.rows[0];
    });
    res.status(201).json({ ...r, tags: [] });
  }));

  // Borrar refacciones (solo admin). El historial de movimientos se conserva con una nota.
  app.post("/catalogos/refacciones/borrar", auth, soloAdmin, manejar(async (req, res) => {
    const ids = idsDe(req.body?.ids);
    if (!ids.length) { res.status(400).json({ error: "No hay refacciones seleccionadas" }); return; }
    if (ids.length > 2000) { res.status(400).json({ error: "Máximo 2000 refacciones por vez" }); return; }
    const borradas = await enTransaccion(pool, async (c) => {
      const filas = (await c.query("SELECT id, refinterna, nombreprod FROM refacciones WHERE id = ANY($1::int[])", [ids])).rows;
      if (!filas.length) return [];
      const lista = filas.map((f) => f.id);
      await c.query(
        `UPDATE movimientos m SET nota = concat_ws(' ', nullif(m.nota, ''), '[Refacción borrada: ' || r.refinterna || ' · ' || coalesce(r.nombreprod, '') || ']'),
           refaccion_id = NULL
         FROM refacciones r WHERE m.refaccion_id = r.id AND r.id = ANY($1::int[])`, [lista]);
      await c.query("DELETE FROM alertas_stock WHERE refaccion_id = ANY($1::int[])", [lista]);
      await c.query("DELETE FROM refacciones WHERE id = ANY($1::int[])", [lista]);
      const conRef = filas.filter((f) => f.refinterna);
      await c.query(
        `INSERT INTO refacciones_borradas (refinterna, nombre, borrada_por)
         SELECT t.refinterna, t.nombre, $3 FROM unnest($1::text[], $2::text[]) AS t(refinterna, nombre)
         ON CONFLICT (refinterna) DO UPDATE SET nombre = EXCLUDED.nombre, borrada_por = EXCLUDED.borrada_por, fecha = now()`,
        [conRef.map((f) => f.refinterna), conRef.map((f) => f.nombreprod), req.usuario?.id ?? null],
      );
      return filas;
    });
    res.json({ ok: true, borradas: borradas.length, ids: borradas.map((f) => f.id) });
  }));

  // Lista de referencias borradas (no se vuelven a importar de Odoo)
  app.get("/catalogos/borradas", auth, editorOAdmin, manejar(async (_req, res) => {
    const r = await pool.query("SELECT refinterna, nombre, fecha FROM refacciones_borradas ORDER BY fecha DESC LIMIT 500");
    res.json(r.rows);
  }));

  // Permitir que Odoo vuelva a importar una referencia borrada
  app.post("/catalogos/borradas/permitir", auth, soloAdmin, manejar(async (req, res) => {
    const refs = Array.isArray(req.body?.refs) ? req.body.refs.map((x: unknown) => String(x)) : [];
    if (!refs.length) { res.status(400).json({ error: "No hay referencias" }); return; }
    const r = await pool.query("DELETE FROM refacciones_borradas WHERE refinterna = ANY($1::text[])", [refs]);
    res.json({ ok: true, permitidas: r.rowCount });
  }));

  // ===================== INFORMACIÓN COMPLETA =====================

  // Qué refacciones tienen al menos una máquina o un componente (para saber cuáles están completas)
  app.get("/catalogos/donde-va", auth, manejar(async (_req, res) => {
    const [m, c] = await Promise.all([
      pool.query("SELECT DISTINCT refaccion_id AS id FROM refaccion_maquina WHERE refaccion_id IS NOT NULL"),
      pool.query("SELECT DISTINCT refaccion_id AS id FROM usos_refaccion WHERE refaccion_id IS NOT NULL"),
    ]);
    res.json({ maquinas: m.rows.map((x) => x.id), componentes: c.rows.map((x) => x.id) });
  }));

  // Marcar / desmarcar como "información completa" (la misma marca del sistema anterior)
  app.put("/catalogos/completada", auth, editorOAdmin, manejar(async (req, res) => {
    const ids = idsDe(req.body?.ids);
    if (!ids.length) { res.status(400).json({ error: "No hay refacciones seleccionadas" }); return; }
    const valor = req.body?.valor === true || req.body?.valor === "true";
    const r = await pool.query("UPDATE refacciones SET completada = $1, updated_at = now() WHERE id = ANY($2::int[])", [valor, ids]);
    res.json({ ok: true, actualizadas: r.rowCount });
  }));

  // ===================== CÓDIGOS DE LA PIEZA =====================

  const listaCodigos = (v: unknown): string[] => String(v || "").split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
  const claveCodigo = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, "");

  // Asignar un código escaneado a una refacción ("enseñarle" un código nuevo a la app)
  app.post("/catalogos/codigos/asignar", auth, editorOAdmin, manejar(async (req, res) => {
    const id = Number(req.body?.id);
    const codigo = texto(req.body?.codigo, 120);
    if (!Number.isInteger(id) || id <= 0 || !codigo) { res.status(400).json({ error: "Faltan la refacción o el código" }); return; }
    const k = claveCodigo(codigo);
    if (k.length < 3) { res.status(400).json({ error: "El código es muy corto" }); return; }
    const filas = (await pool.query(
      "SELECT id, refinterna, nombreprod, codigos FROM refacciones WHERE codigos IS NOT NULL AND codigos <> '' OR id = $1", [id])).rows;
    const otra = filas.find((f) => f.id !== id && listaCodigos(f.codigos).some((c) => claveCodigo(c) === k));
    if (otra) { res.status(409).json({ error: `Ese código ya es de ${otra.refinterna} (${otra.nombreprod})`, id: otra.id }); return; }
    const actual = filas.find((f) => f.id === id);
    if (!actual) { res.status(404).json({ error: "La refacción no existe" }); return; }
    const lista = listaCodigos(actual.codigos);
    if (!lista.some((c) => claveCodigo(c) === k)) lista.push(codigo);
    const r = await pool.query("UPDATE refacciones SET codigos = $1, updated_at = now() WHERE id = $2 RETURNING codigos", [lista.join("\n"), id]);
    await pool.query("UPDATE busquedas_fallidas SET resuelta = true WHERE clave = $1", [claveFallida(codigo)]).catch(() => {});
    res.json({ ok: true, codigos: r.rows[0].codigos });
  }));

  // ===================== BÚSQUEDAS SIN RESULTADO =====================

  function claveFallida(t: string) {
    return t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 120);
  }

  // Cualquier usuario con sesión: la app avisa cuando una búsqueda o un escaneo no encontró nada
  app.post("/busquedas/fallidas", auth, manejar(async (req, res) => {
    const t = texto(req.body?.texto, 120);
    const origen = req.body?.origen === "escaneo" ? "escaneo" : req.body?.origen === "foto" ? "foto" : "busqueda";
    if (!t || t.length < 2) { res.status(400).json({ error: "Texto vacío" }); return; }
    const clave = claveFallida(t);
    await pool.query(
      `INSERT INTO busquedas_fallidas (clave, texto, origen) VALUES ($1, $2, $3)
       ON CONFLICT (clave) DO UPDATE SET veces = busquedas_fallidas.veces + 1, ultima = now(), resuelta = false,
         origen = CASE WHEN busquedas_fallidas.origen = 'busqueda' THEN EXCLUDED.origen ELSE busquedas_fallidas.origen END`,
      [clave, t, origen]);
    res.json({ ok: true });
  }));

  app.get("/busquedas/fallidas", auth, editorOAdmin, manejar(async (req, res) => {
    const todas = req.query.todas === "1";
    const r = await pool.query(
      `SELECT clave, texto, origen, veces, primera, ultima, resuelta FROM busquedas_fallidas
       ${todas ? "" : "WHERE NOT resuelta"} ORDER BY resuelta, veces DESC, ultima DESC LIMIT 500`);
    res.json(r.rows);
  }));

  app.put("/busquedas/fallidas/resolver", auth, editorOAdmin, manejar(async (req, res) => {
    const claves = Array.isArray(req.body?.claves) ? req.body.claves.map((x: unknown) => String(x)) : [];
    if (!claves.length) { res.status(400).json({ error: "No hay búsquedas seleccionadas" }); return; }
    const valor = req.body?.valor !== false;
    const r = await pool.query("UPDATE busquedas_fallidas SET resuelta = $1 WHERE clave = ANY($2::text[])", [valor, claves]);
    res.json({ ok: true, actualizadas: r.rowCount });
  }));
}
