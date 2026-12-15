// Directorio de proveedores, contactos y marcas. Solo lo ve y lo edita el dueño de la aplicación.
// Reutiliza la tabla "proveedores" que ya existía (sus datos se conservan) y agrega contactos y marcas.
import type { Express, Request, Response, RequestHandler } from "express";
import type { Pool, PoolClient } from "pg";
import type { Multer } from "multer";
import sharp from "sharp";
import { crearSoloDueno } from "./usuarios";

type Subir = (key: string, body: Buffer, contentType: string) => Promise<string>;
type Handler = (req: Request, res: Response) => Promise<void>;
const manejar = (fn: Handler): RequestHandler => (req, res) => {
  fn(req, res).catch((e) => {
    console.error("[directorio]", e);
    if (!res.headersSent) res.status(e.status || 500).json({ error: e.status ? e.message : "Error en el servidor" });
  });
};
const falla = (status: number, message: string) => Object.assign(new Error(message), { status });

const texto = (v: unknown, max: number): string | null => {
  if (v === undefined || v === null) return null;
  const t = String(v).trim().slice(0, max);
  return t || null;
};
/** Lista de textos sin repetidos (sin importar mayúsculas), recortados */
const lista = (v: unknown, max: number, cuantos: number): string[] => {
  if (!Array.isArray(v)) return [];
  const vistos = new Set<string>();
  const out: string[] = [];
  for (const x of v) {
    const t = texto(x, max);
    if (!t || vistos.has(t.toLowerCase())) continue;
    vistos.add(t.toLowerCase());
    out.push(t);
    if (out.length >= cuantos) break;
  }
  return out;
};

async function preparar(pool: Pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS proveedores (
      id serial PRIMARY KEY, nombre text NOT NULL, ubicacion text, pagina_web text, telefono text, correo text,
      contacto1_nombre text, contacto1_numero text, contacto2_nombre text, contacto2_numero text,
      horario text, imagen text, descripcion text, created_at timestamp DEFAULT now(), updated_at timestamp DEFAULT now());
    ALTER TABLE proveedores ADD COLUMN IF NOT EXISTS productos text[] NOT NULL DEFAULT '{}';
    CREATE TABLE IF NOT EXISTS proveedor_contactos (
      id serial PRIMARY KEY,
      proveedor_id integer NOT NULL REFERENCES proveedores(id) ON DELETE CASCADE,
      nombre text NOT NULL, puesto text, telefono text, correo text, nota text, orden integer NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS marcas (
      id serial PRIMARY KEY, nombre text NOT NULL, logo text, nota text, pagina_web text,
      creada_en timestamptz NOT NULL DEFAULT now());
    CREATE UNIQUE INDEX IF NOT EXISTS marcas_nombre_unico ON marcas (lower(nombre));
    CREATE TABLE IF NOT EXISTS proveedor_marcas (
      proveedor_id integer NOT NULL REFERENCES proveedores(id) ON DELETE CASCADE,
      marca_id integer NOT NULL REFERENCES marcas(id) ON DELETE CASCADE,
      PRIMARY KEY (proveedor_id, marca_id));
  `);
  // Una sola vez: pasa los contactos 1 y 2 de la tabla anterior a la lista de contactos
  await pool.query(`
    INSERT INTO proveedor_contactos (proveedor_id, nombre, telefono, orden)
    SELECT p.id, c.nombre, c.numero, c.orden FROM proveedores p
    CROSS JOIN LATERAL (VALUES (p.contacto1_nombre, p.contacto1_numero, 0), (p.contacto2_nombre, p.contacto2_numero, 1)) AS c(nombre, numero, orden)
    WHERE coalesce(trim(c.nombre), '') <> ''
      AND NOT EXISTS (SELECT 1 FROM proveedor_contactos x WHERE x.proveedor_id = p.id)`);
}

/** Logo: fondo blanco, máximo 600 px, sin agrandar */
const procesarLogo = (buf: Buffer) => sharp(buf).rotate().flatten({ background: "#ffffff" })
  .resize({ width: 600, height: 600, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 86, mozjpeg: true }).toBuffer();

async function guardarMarcasDe(c: PoolClient, proveedorId: number, nombres: string[]) {
  await c.query("DELETE FROM proveedor_marcas WHERE proveedor_id = $1", [proveedorId]);
  for (const nombre of nombres) {
    const m = await c.query(
      `INSERT INTO marcas (nombre) VALUES ($1)
       ON CONFLICT (lower(nombre)) DO UPDATE SET nombre = marcas.nombre RETURNING id`, [nombre]);
    await c.query("INSERT INTO proveedor_marcas (proveedor_id, marca_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [proveedorId, m.rows[0].id]);
  }
}

async function guardarContactos(c: PoolClient, proveedorId: number, contactos: unknown) {
  await c.query("DELETE FROM proveedor_contactos WHERE proveedor_id = $1", [proveedorId]);
  const arr = Array.isArray(contactos) ? contactos.slice(0, 30) : [];
  let orden = 0;
  for (const x of arr) {
    const k = (x || {}) as Record<string, unknown>;
    const nombre = texto(k.nombre, 120);
    if (!nombre) continue;
    await c.query(
      "INSERT INTO proveedor_contactos (proveedor_id, nombre, puesto, telefono, correo, nota, orden) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [proveedorId, nombre, texto(k.puesto, 120), texto(k.telefono, 60), texto(k.correo, 160), texto(k.nota, 500), orden++]);
  }
}

const CAMPOS = { nombre: 160, ubicacion: 300, pagina_web: 300, telefono: 80, correo: 160, horario: 200, descripcion: 3000 } as const;

export function registrarDirectorio(app: Express, pool: Pool, verificarSesion: RequestHandler, upload: Multer, subir: Subir) {
  preparar(pool).catch((e) => console.error("[directorio] no se pudieron preparar las tablas:", e.message));
  const auth = [verificarSesion, crearSoloDueno(pool)];

  const leerProveedor = async (id: number) => {
    const r = await pool.query(`
      SELECT p.id, p.nombre, p.ubicacion, p.pagina_web, p.telefono, p.correo, p.horario, p.imagen AS logo, p.descripcion,
             p.productos, p.updated_at,
             coalesce((SELECT json_agg(json_build_object('id', c.id, 'nombre', c.nombre, 'puesto', c.puesto, 'telefono', c.telefono,
                        'correo', c.correo, 'nota', c.nota) ORDER BY c.orden, c.id) FROM proveedor_contactos c WHERE c.proveedor_id = p.id), '[]') AS contactos,
             coalesce((SELECT array_agg(pm.marca_id ORDER BY m.nombre) FROM proveedor_marcas pm JOIN marcas m ON m.id = pm.marca_id
                        WHERE pm.proveedor_id = p.id), '{}') AS marcas
      FROM proveedores p WHERE ($1::int IS NULL OR p.id = $1) ORDER BY lower(p.nombre)`, [id]);
    return r.rows;
  };
  const leerMarcas = async () => (await pool.query(`
    SELECT m.id, m.nombre, m.logo, m.nota, m.pagina_web,
           (SELECT count(*)::int FROM refacciones r WHERE lower(trim(r.marca)) = lower(m.nombre)) AS en_catalogo
    FROM marcas m ORDER BY lower(m.nombre)`)).rows;

  // Todo el directorio de una vez (son pocos registros)
  app.get("/dueno/directorio", ...auth, manejar(async (_req, res) => {
    const [proveedores, marcas, catalogo] = await Promise.all([
      leerProveedor(null as unknown as number),
      leerMarcas(),
      pool.query(`SELECT min(trim(marca)) AS nombre, count(*)::int AS n FROM refacciones
                  WHERE coalesce(trim(marca), '') <> '' GROUP BY lower(trim(marca)) ORDER BY count(*) DESC LIMIT 400`),
    ]);
    res.json({ proveedores, marcas, marcasCatalogo: catalogo.rows });
  }));

  const guardarProveedor = async (req: Request, id: number | null) => {
    const b = req.body || {};
    const nombre = texto(b.nombre, CAMPOS.nombre);
    if (!nombre) throw falla(400, "El nombre del proveedor es obligatorio");
    const v = Object.keys(CAMPOS).map((k) => texto(b[k], CAMPOS[k as keyof typeof CAMPOS]));
    const productos = lista(b.productos, 80, 100);
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      let pid = id;
      if (pid) {
        const r = await c.query(
          `UPDATE proveedores SET nombre=$1, ubicacion=$2, pagina_web=$3, telefono=$4, correo=$5, horario=$6, descripcion=$7,
             productos=$8, updated_at=now() WHERE id=$9 RETURNING id`, [...v, productos, pid]);
        if (!r.rowCount) throw falla(404, "Ese proveedor ya no existe");
      } else {
        pid = (await c.query(
          `INSERT INTO proveedores (nombre, ubicacion, pagina_web, telefono, correo, horario, descripcion, productos)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [...v, productos])).rows[0].id;
      }
      if (b.contactos !== undefined) await guardarContactos(c, pid!, b.contactos);
      if (b.marcas !== undefined) await guardarMarcasDe(c, pid!, lista(b.marcas, 80, 100));
      await c.query("COMMIT");
      return pid!;
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    } finally { c.release(); }
  };
  const responderProveedor = async (res: Response, id: number, status = 200) =>
    res.status(status).json({ proveedor: (await leerProveedor(id))[0], marcas: await leerMarcas() });

  app.post("/dueno/proveedores", ...auth, manejar(async (req, res) => {
    await responderProveedor(res, await guardarProveedor(req, null), 201);
  }));
  app.put("/dueno/proveedores/:id", ...auth, manejar(async (req, res) => {
    await responderProveedor(res, await guardarProveedor(req, Number(req.params.id)));
  }));
  app.delete("/dueno/proveedores/:id", ...auth, manejar(async (req, res) => {
    await pool.query("DELETE FROM proveedores WHERE id = $1", [Number(req.params.id)]);
    res.json({ ok: true });
  }));

  // Logos (proveedor o marca): subir con el campo "imagen", o borrar
  const rutaLogo = (tabla: "proveedores" | "marcas", columna: "imagen" | "logo", prefijo: string) => {
    app.post(`/dueno/${tabla}/:id/logo`, ...auth, upload.single("imagen"), manejar(async (req, res) => {
      const id = Number(req.params.id);
      if (!req.file || !req.file.mimetype.startsWith("image/")) throw falla(400, "Elige una imagen");
      const url = await subir(`directorio/${prefijo}_${id}_${Date.now()}.jpg`, await procesarLogo(req.file.buffer), "image/jpeg");
      const r = await pool.query(`UPDATE ${tabla} SET ${columna} = $1 WHERE id = $2 RETURNING id`, [url, id]);
      if (!r.rowCount) throw falla(404, "Ya no existe");
      res.json({ logo: url });
    }));
    app.delete(`/dueno/${tabla}/:id/logo`, ...auth, manejar(async (req, res) => {
      await pool.query(`UPDATE ${tabla} SET ${columna} = NULL WHERE id = $1`, [Number(req.params.id)]);
      res.json({ ok: true });
    }));
  };
  rutaLogo("proveedores", "imagen", "proveedor");
  rutaLogo("marcas", "logo", "marca");

  // Marcas
  app.post("/dueno/marcas", ...auth, manejar(async (req, res) => {
    const nombre = texto(req.body?.nombre, 80);
    if (!nombre) throw falla(400, "Escribe el nombre de la marca");
    const r = await pool.query(
      `INSERT INTO marcas (nombre, nota, pagina_web) VALUES ($1, $2, $3)
       ON CONFLICT (lower(nombre)) DO UPDATE SET nombre = marcas.nombre RETURNING id`,
      [nombre, texto(req.body?.nota, 1000), texto(req.body?.pagina_web, 300)]);
    res.status(201).json({ id: r.rows[0].id, marcas: await leerMarcas() });
  }));
  app.put("/dueno/marcas/:id", ...auth, manejar(async (req, res) => {
    const nombre = texto(req.body?.nombre, 80);
    if (!nombre) throw falla(400, "Escribe el nombre de la marca");
    const otra = await pool.query("SELECT id FROM marcas WHERE lower(nombre) = lower($1) AND id <> $2", [nombre, Number(req.params.id)]);
    if (otra.rowCount) throw falla(409, `Ya existe la marca ${nombre}`);
    await pool.query("UPDATE marcas SET nombre = $1, nota = $2, pagina_web = $3 WHERE id = $4",
      [nombre, texto(req.body?.nota, 1000), texto(req.body?.pagina_web, 300), Number(req.params.id)]);
    res.json({ marcas: await leerMarcas() });
  }));
  app.delete("/dueno/marcas/:id", ...auth, manejar(async (req, res) => {
    await pool.query("DELETE FROM marcas WHERE id = $1", [Number(req.params.id)]);
    res.json({ ok: true });
  }));
}
