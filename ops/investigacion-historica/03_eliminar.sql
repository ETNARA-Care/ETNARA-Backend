-- Investigación histórica — ELIMINACIÓN Y REVOCACIÓN (9-dic-2026). NO EJECUTADO.
-- Lo ejecuta investigar.mjs al terminar, también si algo falla a mitad (bloque finally). Idempotente: si quedara algo,
-- se puede repetir solo con: node investigar.mjs --solo-eliminar
-- 1. Cierra cualquier sesión abierta del rol lector.
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'etnara_inv_reader';
-- 2. Quita la función, el esquema y los privilegios.
DROP SCHEMA IF EXISTS etnara_inv CASCADE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'etnara_inv_owner') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM etnara_inv_owner';
    EXECUTE 'REVOKE ALL ON SCHEMA public FROM etnara_inv_owner';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'etnara_inv_reader') THEN
    EXECUTE format('REVOKE ALL ON DATABASE %I FROM etnara_inv_reader', current_database());
  END IF;
END $$;
-- 3. Elimina los roles (la contraseña deja de existir con el rol).
DROP ROLE IF EXISTS etnara_inv_reader;
DROP ROLE IF EXISTS etnara_inv_owner;
-- 4. Comprobación: no queda nada.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname LIKE 'etnara_inv_%')
     OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'etnara_inv') THEN
    RAISE EXCEPTION 'quedan restos de la investigación';
  END IF;
END $$;
