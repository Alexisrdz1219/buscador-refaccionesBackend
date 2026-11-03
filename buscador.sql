--
-- PostgreSQL database dump
--

\restrict GMWCzx9op7AJwbsnP2xt3eYTZCPc6sWtNzwf9AoPUrt1ulJiqSaqwBQbqMZv1Ir

-- Dumped from database version 18.3 (Debian 18.3-1.pgdg12+1)
-- Dumped by pg_dump version 18.2

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

-- *not* creating schema, since initdb creates it


--
-- Name: pg_stat_statements; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pg_stat_statements WITH SCHEMA public;


--
-- Name: EXTENSION pg_stat_statements; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION pg_stat_statements IS 'track planning and execution statistics of all SQL statements executed';


--
-- Name: pgcrypto; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;


--
-- Name: EXTENSION pgcrypto; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION pgcrypto IS 'cryptographic functions';


--
-- Name: rol_usuario; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.rol_usuario AS ENUM (
    'admin',
    'refacciones',
    'mantenimiento',
    'produccion',
    'superintendencia',
    'personal'
);


--
-- Name: trigger_stock(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.trigger_stock() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM verificarStockBajo(NEW.id);
  RETURN NEW;
END;
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: alertas_stock; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.alertas_stock (
    id integer NOT NULL,
    refaccion_id integer,
    mensaje text,
    fecha timestamp without time zone DEFAULT now(),
    leida boolean DEFAULT false
);


--
-- Name: alertas_stock_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.alertas_stock_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: alertas_stock_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.alertas_stock_id_seq OWNED BY public.alertas_stock.id;


--
-- Name: audit_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_logs (
    id integer NOT NULL,
    usuario_id integer,
    accion character varying(50),
    tabla character varying(50),
    registro_id integer,
    datos_anteriores jsonb,
    datos_nuevos jsonb,
    fecha timestamp without time zone DEFAULT now()
);


--
-- Name: audit_logs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.audit_logs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: audit_logs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.audit_logs_id_seq OWNED BY public.audit_logs.id;


--
-- Name: historial_uso; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.historial_uso (
    id integer NOT NULL,
    refaccion_id integer,
    nombre character varying(255),
    refinterna character varying(100),
    usuario character varying(100),
    zona character varying(100),
    cantidad integer,
    fecha timestamp without time zone DEFAULT now()
);


--
-- Name: historial_uso_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.historial_uso_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: historial_uso_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.historial_uso_id_seq OWNED BY public.historial_uso.id;


--
-- Name: logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.logs (
    id integer NOT NULL,
    level character varying(10),
    message text,
    route text,
    data jsonb,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    usuario_id integer,
    rol character varying(50),
    ip character varying(100),
    tiempo_ms integer
);


--
-- Name: logs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.logs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: logs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.logs_id_seq OWNED BY public.logs.id;


--
-- Name: maquinas; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.maquinas (
    id integer NOT NULL,
    categoriaprin text,
    maquinamod text,
    maquinaesp text,
    nombre text,
    compatibilidad jsonb
);


--
-- Name: maquinas_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.maquinas_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: maquinas_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.maquinas_id_seq OWNED BY public.maquinas.id;


--
-- Name: movimientos; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.movimientos (
    id integer NOT NULL,
    refaccion_id integer,
    tipo_movimiento character varying(50) DEFAULT 'SALIDA'::character varying,
    cantidad integer NOT NULL,
    solicitado_por character varying(255),
    entregado_por character varying(255),
    fecha timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    maquina character varying(100),
    nota text,
    en_odoo boolean DEFAULT false NOT NULL,
    stock_despues integer
);


--
-- Name: movimientos_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.movimientos_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: movimientos_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.movimientos_id_seq OWNED BY public.movimientos.id;


--
-- Name: opciones_nummaquina; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.opciones_nummaquina (
    id integer NOT NULL,
    valor text NOT NULL
);


--
-- Name: opciones_nummaquina_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.opciones_nummaquina_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: opciones_nummaquina_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.opciones_nummaquina_id_seq OWNED BY public.opciones_nummaquina.id;


--
-- Name: productos; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.productos (
    id integer NOT NULL,
    codigo_barras character varying(100) NOT NULL,
    nombre character varying(255) NOT NULL,
    stock integer DEFAULT 0,
    ubicacion character varying(255),
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: productos_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.productos_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: productos_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.productos_id_seq OWNED BY public.productos.id;


--
-- Name: proveedores; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.proveedores (
    id integer NOT NULL,
    nombre text NOT NULL,
    ubicacion text,
    pagina_web text,
    telefono text,
    correo text,
    contacto1_nombre text,
    contacto1_numero text,
    contacto2_nombre text,
    contacto2_numero text,
    horario text,
    imagen text,
    descripcion text,
    created_at timestamp without time zone DEFAULT now(),
    updated_at timestamp without time zone DEFAULT now()
);


--
-- Name: proveedores_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.proveedores_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: proveedores_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.proveedores_id_seq OWNED BY public.proveedores.id;


--
-- Name: refaccion_maquina; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.refaccion_maquina (
    refaccion_id integer NOT NULL,
    maquina_id integer NOT NULL
);


--
-- Name: refacciones; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.refacciones (
    id integer NOT NULL,
    nombreprod text NOT NULL,
    categoriaprin text,
    maquinamod text,
    maquinaesp text,
    tipoprod text,
    modelo text,
    refinterna text,
    palclave text,
    cantidad integer DEFAULT 0,
    unidad text,
    ubicacion text,
    observacion text,
    imagen text,
    created_at timestamp without time zone DEFAULT now(),
    nummaquina text,
    completada boolean DEFAULT false,
    destacada boolean DEFAULT false,
    medidas text,
    especificaciones text,
    en_envio boolean DEFAULT false,
    fecha_envio timestamp without time zone,
    alerta_activa boolean DEFAULT false,
    stock_minimo integer DEFAULT 0,
    ultimo_estado_stock character varying DEFAULT 'OK'::character varying,
    tipo character varying(20) DEFAULT 'refaccion'::character varying,
    updated_at timestamp without time zone DEFAULT now(),
    color text,
    marca text,
    proveedor text,
    material text,
    medida_interior text,
    medida_exterior text,
    grosor text,
    molde text,
    es_oring boolean DEFAULT false,
    estado_stock text DEFAULT 'pendiente'::text,
    fecha_alerta timestamp without time zone DEFAULT now(),
    origen text DEFAULT 'odoo'::text,
    nombre_comun text,
    oculta boolean DEFAULT false,
    nota_envio text,
    proveedor_envio text,
    num_pedido text,
    aplicaciones text[] DEFAULT '{}'::text[],
    categoria text,
    subcategoria text,
    CONSTRAINT chk_tipo CHECK (((tipo)::text = ANY ((ARRAY['refaccion'::character varying, 'consumible'::character varying, 'uso_personal'::character varying, 'herramienta'::character varying])::text[])))
);


--
-- Name: refacciones_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.refacciones_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: refacciones_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.refacciones_id_seq OWNED BY public.refacciones.id;


--
-- Name: refacciones_tags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.refacciones_tags (
    refaccion_id integer NOT NULL,
    tag_id integer NOT NULL
);


--
-- Name: salidas; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.salidas (
    id integer NOT NULL,
    producto_id integer,
    cantidad integer NOT NULL,
    solicitante character varying(255),
    fecha timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: salidas_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.salidas_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: salidas_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.salidas_id_seq OWNED BY public.salidas.id;


--
-- Name: sesiones_activas; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sesiones_activas (
    id integer NOT NULL,
    usuario_id integer,
    token text NOT NULL,
    ip character varying(100),
    user_agent text,
    creada_en timestamp without time zone DEFAULT now(),
    ultima_actividad timestamp without time zone DEFAULT now(),
    expira_en timestamp without time zone NOT NULL
);


--
-- Name: sesiones_activas_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.sesiones_activas_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: sesiones_activas_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.sesiones_activas_id_seq OWNED BY public.sesiones_activas.id;


--
-- Name: tags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tags (
    id integer NOT NULL,
    nombre character varying(50) NOT NULL
);


--
-- Name: tags_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tags_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tags_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tags_id_seq OWNED BY public.tags.id;


--
-- Name: usos_oring; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.usos_oring (
    id integer NOT NULL,
    uso_id integer,
    oring_id integer
);


--
-- Name: usos_oring_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.usos_oring_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: usos_oring_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.usos_oring_id_seq OWNED BY public.usos_oring.id;


--
-- Name: usos_refaccion; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.usos_refaccion (
    id integer NOT NULL,
    refaccion_id integer NOT NULL,
    area_maquina text NOT NULL,
    lleva_oring boolean DEFAULT false,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);


--
-- Name: usos_refaccion_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.usos_refaccion_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: usos_refaccion_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.usos_refaccion_id_seq OWNED BY public.usos_refaccion.id;


--
-- Name: usuarios; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.usuarios (
    id integer NOT NULL,
    nombre character varying(120) NOT NULL,
    email character varying(150) NOT NULL,
    password text NOT NULL,
    rol public.rol_usuario DEFAULT 'personal'::public.rol_usuario NOT NULL,
    activo boolean DEFAULT true,
    creado_en timestamp without time zone DEFAULT now()
);


--
-- Name: usuarios_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.usuarios_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: usuarios_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.usuarios_id_seq OWNED BY public.usuarios.id;


--
-- Name: alertas_stock id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alertas_stock ALTER COLUMN id SET DEFAULT nextval('public.alertas_stock_id_seq'::regclass);


--
-- Name: audit_logs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_logs ALTER COLUMN id SET DEFAULT nextval('public.audit_logs_id_seq'::regclass);


--
-- Name: historial_uso id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.historial_uso ALTER COLUMN id SET DEFAULT nextval('public.historial_uso_id_seq'::regclass);


--
-- Name: logs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.logs ALTER COLUMN id SET DEFAULT nextval('public.logs_id_seq'::regclass);


--
-- Name: maquinas id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.maquinas ALTER COLUMN id SET DEFAULT nextval('public.maquinas_id_seq'::regclass);


--
-- Name: movimientos id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.movimientos ALTER COLUMN id SET DEFAULT nextval('public.movimientos_id_seq'::regclass);


--
-- Name: opciones_nummaquina id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.opciones_nummaquina ALTER COLUMN id SET DEFAULT nextval('public.opciones_nummaquina_id_seq'::regclass);


--
-- Name: productos id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.productos ALTER COLUMN id SET DEFAULT nextval('public.productos_id_seq'::regclass);


--
-- Name: proveedores id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.proveedores ALTER COLUMN id SET DEFAULT nextval('public.proveedores_id_seq'::regclass);


--
-- Name: refacciones id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refacciones ALTER COLUMN id SET DEFAULT nextval('public.refacciones_id_seq'::regclass);


--
-- Name: salidas id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.salidas ALTER COLUMN id SET DEFAULT nextval('public.salidas_id_seq'::regclass);


--
-- Name: sesiones_activas id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sesiones_activas ALTER COLUMN id SET DEFAULT nextval('public.sesiones_activas_id_seq'::regclass);


--
-- Name: tags id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tags ALTER COLUMN id SET DEFAULT nextval('public.tags_id_seq'::regclass);


--
-- Name: usos_oring id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.usos_oring ALTER COLUMN id SET DEFAULT nextval('public.usos_oring_id_seq'::regclass);


--
-- Name: usos_refaccion id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.usos_refaccion ALTER COLUMN id SET DEFAULT nextval('public.usos_refaccion_id_seq'::regclass);


--
-- Name: usuarios id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.usuarios ALTER COLUMN id SET DEFAULT nextval('public.usuarios_id_seq'::regclass);


--
-- Name: alertas_stock alertas_stock_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alertas_stock
    ADD CONSTRAINT alertas_stock_pkey PRIMARY KEY (id);


--
-- Name: audit_logs audit_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_pkey PRIMARY KEY (id);


--
-- Name: historial_uso historial_uso_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.historial_uso
    ADD CONSTRAINT historial_uso_pkey PRIMARY KEY (id);


--
-- Name: logs logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.logs
    ADD CONSTRAINT logs_pkey PRIMARY KEY (id);


--
-- Name: maquinas maquinas_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.maquinas
    ADD CONSTRAINT maquinas_pkey PRIMARY KEY (id);


--
-- Name: movimientos movimientos_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.movimientos
    ADD CONSTRAINT movimientos_pkey PRIMARY KEY (id);


--
-- Name: opciones_nummaquina opciones_nummaquina_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.opciones_nummaquina
    ADD CONSTRAINT opciones_nummaquina_pkey PRIMARY KEY (id);


--
-- Name: opciones_nummaquina opciones_nummaquina_valor_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.opciones_nummaquina
    ADD CONSTRAINT opciones_nummaquina_valor_key UNIQUE (valor);


--
-- Name: productos productos_codigo_barras_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.productos
    ADD CONSTRAINT productos_codigo_barras_key UNIQUE (codigo_barras);


--
-- Name: productos productos_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.productos
    ADD CONSTRAINT productos_pkey PRIMARY KEY (id);


--
-- Name: proveedores proveedores_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.proveedores
    ADD CONSTRAINT proveedores_pkey PRIMARY KEY (id);


--
-- Name: refaccion_maquina refaccion_maquina_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refaccion_maquina
    ADD CONSTRAINT refaccion_maquina_pkey PRIMARY KEY (refaccion_id, maquina_id);


--
-- Name: refacciones refacciones_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refacciones
    ADD CONSTRAINT refacciones_pkey PRIMARY KEY (id);


--
-- Name: refacciones refacciones_refinterna_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refacciones
    ADD CONSTRAINT refacciones_refinterna_unique UNIQUE (refinterna);


--
-- Name: refacciones_tags refacciones_tags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refacciones_tags
    ADD CONSTRAINT refacciones_tags_pkey PRIMARY KEY (refaccion_id, tag_id);


--
-- Name: salidas salidas_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.salidas
    ADD CONSTRAINT salidas_pkey PRIMARY KEY (id);


--
-- Name: sesiones_activas sesiones_activas_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sesiones_activas
    ADD CONSTRAINT sesiones_activas_pkey PRIMARY KEY (id);


--
-- Name: tags tags_nombre_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_nombre_key UNIQUE (nombre);


--
-- Name: tags tags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_pkey PRIMARY KEY (id);


--
-- Name: refacciones unique_ref_interna; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refacciones
    ADD CONSTRAINT unique_ref_interna UNIQUE (refinterna);


--
-- Name: usos_oring usos_oring_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.usos_oring
    ADD CONSTRAINT usos_oring_pkey PRIMARY KEY (id);


--
-- Name: usos_refaccion usos_refaccion_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.usos_refaccion
    ADD CONSTRAINT usos_refaccion_pkey PRIMARY KEY (id);


--
-- Name: usuarios usuarios_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.usuarios
    ADD CONSTRAINT usuarios_email_key UNIQUE (email);


--
-- Name: usuarios usuarios_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.usuarios
    ADD CONSTRAINT usuarios_pkey PRIMARY KEY (id);


--
-- Name: idx_refacciones_nombreprod; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_refacciones_nombreprod ON public.refacciones USING btree (nombreprod);


--
-- Name: idx_refacciones_refinterna; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_refacciones_refinterna ON public.refacciones USING btree (refinterna);


--
-- Name: idx_refacciones_tags_refaccion; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_refacciones_tags_refaccion ON public.refacciones_tags USING btree (refaccion_id);


--
-- Name: idx_refacciones_tags_tag; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_refacciones_tags_tag ON public.refacciones_tags USING btree (tag_id);


--
-- Name: idx_refacciones_tipo; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_refacciones_tipo ON public.refacciones USING btree (tipo);


--
-- Name: alertas_stock alertas_stock_refaccion_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alertas_stock
    ADD CONSTRAINT alertas_stock_refaccion_id_fkey FOREIGN KEY (refaccion_id) REFERENCES public.refacciones(id);


--
-- Name: usos_refaccion fk_refaccion; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.usos_refaccion
    ADD CONSTRAINT fk_refaccion FOREIGN KEY (refaccion_id) REFERENCES public.refacciones(id) ON DELETE CASCADE;


--
-- Name: movimientos movimientos_refaccion_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.movimientos
    ADD CONSTRAINT movimientos_refaccion_id_fkey FOREIGN KEY (refaccion_id) REFERENCES public.refacciones(id);


--
-- Name: refaccion_maquina refaccion_maquina_maquina_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refaccion_maquina
    ADD CONSTRAINT refaccion_maquina_maquina_id_fkey FOREIGN KEY (maquina_id) REFERENCES public.maquinas(id) ON DELETE CASCADE;


--
-- Name: refaccion_maquina refaccion_maquina_refaccion_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refaccion_maquina
    ADD CONSTRAINT refaccion_maquina_refaccion_id_fkey FOREIGN KEY (refaccion_id) REFERENCES public.refacciones(id) ON DELETE CASCADE;


--
-- Name: refacciones_tags refacciones_tags_refaccion_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refacciones_tags
    ADD CONSTRAINT refacciones_tags_refaccion_id_fkey FOREIGN KEY (refaccion_id) REFERENCES public.refacciones(id) ON DELETE CASCADE;


--
-- Name: refacciones_tags refacciones_tags_tag_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refacciones_tags
    ADD CONSTRAINT refacciones_tags_tag_id_fkey FOREIGN KEY (tag_id) REFERENCES public.tags(id) ON DELETE CASCADE;


--
-- Name: salidas salidas_producto_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.salidas
    ADD CONSTRAINT salidas_producto_id_fkey FOREIGN KEY (producto_id) REFERENCES public.productos(id);


--
-- Name: sesiones_activas sesiones_activas_usuario_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sesiones_activas
    ADD CONSTRAINT sesiones_activas_usuario_id_fkey FOREIGN KEY (usuario_id) REFERENCES public.usuarios(id) ON DELETE CASCADE;


--
-- Name: usos_oring usos_oring_oring_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.usos_oring
    ADD CONSTRAINT usos_oring_oring_id_fkey FOREIGN KEY (oring_id) REFERENCES public.refacciones(id) ON DELETE CASCADE;


--
-- Name: usos_oring usos_oring_uso_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.usos_oring
    ADD CONSTRAINT usos_oring_uso_id_fkey FOREIGN KEY (uso_id) REFERENCES public.usos_refaccion(id) ON DELETE CASCADE;


--
-- PostgreSQL database dump complete
--

\unrestrict GMWCzx9op7AJwbsnP2xt3eYTZCPc6sWtNzwf9AoPUrt1ulJiqSaqwBQbqMZv1Ir

