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
}
