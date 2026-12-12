// Administración de usuarios: solo la ve el dueño de la aplicación.
// El dueño se define por correo (DUENO_EMAIL) y su contraseña inicial por variable de entorno (DUENO_PASSWORD),
// nunca escrita en el código porque el repositorio es público.
import type { Express, Request, Response, NextFunction, RequestHandler } from "express";
import type { Pool } from "pg";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const bcrypt = require("bcrypt");

const ROLES = ["admin", "refacciones", "mantenimiento", "produccion", "superintendencia", "personal"];
const DUENO_EMAIL = (process.env.DUENO_EMAIL || "ealexisrdz19@gmail.com").trim().toLowerCase();
const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Handler = (req: Request, res: Response) => Promise<void>;
const manejar = (fn: Handler): RequestHandler => (req, res) => {
  fn(req, res).catch((e) => {
    console.error("[usuarios]", e);
    if (!res.headersSent) res.status(500).json({ error: "Error en el servidor" });
  });
};
const tokenDe = (req: Request) => String(req.headers.authorization || "").split(" ")[1] || "";

/** Middleware: solo deja pasar al dueño (se revisa en la base de datos en cada petición) */
export function crearSoloDueno(pool: Pool): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const id = req.usuario?.id;
    if (!id) { res.status(401).json({ error: "No autenticado" }); return; }
    pool.query("SELECT superadmin FROM usuarios WHERE id = $1 AND activo = true", [id])
      .then((r) => {
        if (!r.rows[0]?.superadmin) { res.status(403).json({ error: "Solo el dueño de la aplicación puede administrar usuarios" }); return; }
        next();
      })
      .catch(() => res.status(403).json({ error: "Solo el dueño de la aplicación puede administrar usuarios" }));
  };
}

/** Crea la columna superadmin y deja listo al dueño al arrancar */
async function prepararDueno(pool: Pool) {
  await pool.query("ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS superadmin boolean NOT NULL DEFAULT false");
  await pool.query("ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS preferencias jsonb NOT NULL DEFAULT '{}'::jsonb");
  const pass = process.env.DUENO_PASSWORD;
  const ya = await pool.query("SELECT id FROM usuarios WHERE lower(email) = $1", [DUENO_EMAIL]);
  if (ya.rows.length) {
    await pool.query("UPDATE usuarios SET superadmin = true, rol = 'admin', activo = true WHERE id = $1", [ya.rows[0].id]);
    if (pass) await pool.query("UPDATE usuarios SET password = $1 WHERE id = $2", [await bcrypt.hash(pass, 10), ya.rows[0].id]);
  } else if (pass) {
    await pool.query(
      "INSERT INTO usuarios (nombre, email, password, rol, activo, superadmin) VALUES ($1, $2, $3, 'admin', true, true)",
      ["Alexis", DUENO_EMAIL, await bcrypt.hash(pass, 10)],
    );
    console.log(`[usuarios] dueño creado: ${DUENO_EMAIL}`);
  } else {
    console.warn(`[usuarios] el dueño ${DUENO_EMAIL} no existe: define DUENO_PASSWORD en las variables de entorno para crearlo`);
  }
  // Nadie más puede ser dueño
  await pool.query("UPDATE usuarios SET superadmin = false WHERE superadmin AND lower(email) <> $1", [DUENO_EMAIL]);
}

// Personalización de cada usuario: solo estas opciones y valores se guardan
const PREFERENCIAS: Record<string, (v: unknown) => boolean> = {
  tema: (v) => ["auto", "claro", "oscuro"].includes(String(v)),
  acento: (v) => /^[a-z-]{2,20}$/.test(String(v)) || /^#[0-9a-f]{6}$/i.test(String(v)),
  fondo: (v) => /^[a-z-]{2,20}$/.test(String(v)),
  letra: (v) => /^[a-z-]{2,20}$/.test(String(v)),
  tamano: (v) => ["chico", "normal", "grande", "muy-grande"].includes(String(v)),
  animaciones: (v) => typeof v === "boolean",
  vista: (v) => ["tarjetas", "tabla"].includes(String(v)),
  burbuja: (v) => ["der", "izq", "oculta"].includes(String(v)),
};
function limpiarPreferencias(body: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!body || typeof body !== "object") return out;
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) if (PREFERENCIAS[k]?.(v)) out[k] = v;
  return out;
}

export function registrarUsuarios(app: Express, pool: Pool, verificarSesion: RequestHandler) {
  // Preferencias del usuario que tiene la sesión (cualquier rol)
  app.get("/me/preferencias", verificarSesion, manejar(async (req, res) => {
    const r = await pool.query("SELECT preferencias FROM usuarios WHERE id = $1", [req.usuario?.id]);
    res.json(r.rows[0]?.preferencias || {});
  }));
  app.put("/me/preferencias", verificarSesion, manejar(async (req, res) => {
    const prefs = limpiarPreferencias(req.body);
    const r = await pool.query("UPDATE usuarios SET preferencias = $1::jsonb WHERE id = $2 RETURNING preferencias", [JSON.stringify(prefs), req.usuario?.id]);
    res.json(r.rows[0]?.preferencias || {});
  }));

  prepararDueno(pool).catch((e) => console.error("[usuarios] no se pudo preparar al dueño:", e.message));
  const soloDueno = crearSoloDueno(pool);
  const auth = [verificarSesion, soloDueno];

  const leerUsuario = async (id: number) =>
    (await pool.query("SELECT id, email, superadmin FROM usuarios WHERE id = $1", [id])).rows[0];

  // Lista de usuarios con su última actividad
  app.get("/admin/usuarios", ...auth, manejar(async (_req, res) => {
    const r = await pool.query(`
      SELECT u.id, u.nombre, u.email, u.rol, coalesce(u.activo, true) AS activo, u.superadmin, u.creado_en,
        (SELECT max(s.ultima_actividad) FROM sesiones_activas s WHERE s.usuario_id = u.id) AS ultima_actividad,
        (SELECT count(*)::int FROM sesiones_activas s WHERE s.usuario_id = u.id AND s.expira_en > now()) AS sesiones
      FROM usuarios u
      ORDER BY u.superadmin DESC, coalesce(u.activo, true) DESC, lower(u.nombre)`);
    res.json({ usuarios: r.rows, roles: ROLES });
  }));

  // Agregar usuario
  app.post("/admin/usuarios", ...auth, manejar(async (req, res) => {
    const nombre = String(req.body?.nombre || "").trim().slice(0, 120);
    const email = String(req.body?.email || "").trim().toLowerCase().slice(0, 150);
    const password = String(req.body?.password || "");
    const rol = String(req.body?.rol || "personal");
    if (!nombre) { res.status(400).json({ error: "Falta el nombre" }); return; }
    if (!EMAIL_OK.test(email)) { res.status(400).json({ error: "El correo no es válido" }); return; }
    if (password.length < 8) { res.status(400).json({ error: "La contraseña debe tener al menos 8 caracteres" }); return; }
    if (!ROLES.includes(rol)) { res.status(400).json({ error: "Rol no válido" }); return; }
    const ya = await pool.query("SELECT 1 FROM usuarios WHERE lower(email) = $1", [email]);
    if (ya.rows.length) { res.status(409).json({ error: "Ya existe un usuario con ese correo" }); return; }
    const r = await pool.query(
      "INSERT INTO usuarios (nombre, email, password, rol, activo) VALUES ($1, $2, $3, $4, true) RETURNING id, nombre, email, rol, activo, superadmin, creado_en",
      [nombre, email, await bcrypt.hash(password, 10), rol],
    );
    res.status(201).json({ ...r.rows[0], sesiones: 0, ultima_actividad: null });
  }));

  // Editar nombre, correo, rol o activar / desactivar
  app.put("/admin/usuarios/:id", ...auth, manejar(async (req, res) => {
    const id = Number(req.params.id);
    const u = await leerUsuario(id);
    if (!u) { res.status(404).json({ error: "El usuario no existe" }); return; }
    const b = req.body || {};
    const sets: string[] = []; const vals: unknown[] = [];
    let cerrarSesiones = false;
    if (b.nombre !== undefined) {
      const nombre = String(b.nombre).trim().slice(0, 120);
      if (!nombre) { res.status(400).json({ error: "Falta el nombre" }); return; }
      vals.push(nombre); sets.push(`nombre = $${vals.length}`);
    }
    if (b.email !== undefined) {
      const email = String(b.email).trim().toLowerCase().slice(0, 150);
      if (!EMAIL_OK.test(email)) { res.status(400).json({ error: "El correo no es válido" }); return; }
      if (u.superadmin && email !== DUENO_EMAIL) { res.status(400).json({ error: "El correo del dueño se cambia en Render (DUENO_EMAIL)" }); return; }
      const ya = await pool.query("SELECT 1 FROM usuarios WHERE lower(email) = $1 AND id <> $2", [email, id]);
      if (ya.rows.length) { res.status(409).json({ error: "Ya existe un usuario con ese correo" }); return; }
      vals.push(email); sets.push(`email = $${vals.length}`);
    }
    if (b.rol !== undefined) {
      if (u.superadmin) { res.status(400).json({ error: "El dueño siempre es administrador" }); return; }
      if (!ROLES.includes(String(b.rol))) { res.status(400).json({ error: "Rol no válido" }); return; }
      vals.push(String(b.rol)); sets.push(`rol = $${vals.length}`); cerrarSesiones = true; // el rol va dentro de la sesión
    }
    if (b.activo !== undefined) {
      if (u.superadmin) { res.status(400).json({ error: "No puedes desactivar al dueño" }); return; }
      const activo = b.activo === true || b.activo === "true";
      vals.push(activo); sets.push(`activo = $${vals.length}`);
      if (!activo) cerrarSesiones = true;
    }
    if (!sets.length) { res.status(400).json({ error: "No hay cambios" }); return; }
    vals.push(id);
    const r = await pool.query(
      `UPDATE usuarios SET ${sets.join(", ")} WHERE id = $${vals.length} RETURNING id, nombre, email, rol, activo, superadmin, creado_en`, vals);
    if (cerrarSesiones) await pool.query("DELETE FROM sesiones_activas WHERE usuario_id = $1", [id]);
    res.json(r.rows[0]);
  }));

  // Cambiar contraseña (cierra sus otras sesiones)
  app.put("/admin/usuarios/:id/password", ...auth, manejar(async (req: Request, res) => {
    const id = Number(req.params.id);
    const password = String(req.body?.password || "");
    if (password.length < 8) { res.status(400).json({ error: "La contraseña debe tener al menos 8 caracteres" }); return; }
    const u = await leerUsuario(id);
    if (!u) { res.status(404).json({ error: "El usuario no existe" }); return; }
    await pool.query("UPDATE usuarios SET password = $1 WHERE id = $2", [await bcrypt.hash(password, 10), id]);
    await pool.query("DELETE FROM sesiones_activas WHERE usuario_id = $1 AND token <> $2", [id, tokenDe(req)]);
    res.json({ ok: true, aviso: u.superadmin && process.env.DUENO_PASSWORD ? "Quita DUENO_PASSWORD en Render, o al reiniciar volverá la contraseña anterior" : undefined });
  }));

  // Cerrar las sesiones abiertas de un usuario
  app.delete("/admin/usuarios/:id/sesiones", ...auth, manejar(async (req: Request, res) => {
    const r = await pool.query("DELETE FROM sesiones_activas WHERE usuario_id = $1 AND token <> $2", [Number(req.params.id), tokenDe(req)]);
    res.json({ ok: true, cerradas: r.rowCount });
  }));

  // Borrar usuario (sus sesiones se borran solas)
  app.delete("/admin/usuarios/:id", ...auth, manejar(async (req, res) => {
    const id = Number(req.params.id);
    const u = await leerUsuario(id);
    if (!u) { res.status(404).json({ error: "El usuario no existe" }); return; }
    if (u.superadmin || id === req.usuario?.id) { res.status(400).json({ error: "No puedes borrar al dueño" }); return; }
    await pool.query("DELETE FROM usuarios WHERE id = $1", [id]);
    res.json({ ok: true });
  }));
}
