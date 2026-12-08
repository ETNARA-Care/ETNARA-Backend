-- Auditoría de seguridad 8-dic-2026, punto 12 — revisión de SOLO LECTURA de los archivos ya guardados.
--
-- No modifica, borra ni mueve nada: la transacción es READ ONLY y termina en ROLLBACK. No devuelve nombres de
-- archivo, títulos, claves de almacenamiento, personas ni organizaciones: solo conteos por tipo y por señal.
-- Ejecutar con un rol de solo lectura o el administrativo, nunca desde la app:
--   psql "$URL" -v ON_ERROR_STOP=1 -f ops/upload-security-readonly-review.sql
-- Interpretación: cualquier fila con riesgo = 'REVISAR' merece revisión manual del objeto (descargándolo en un
-- equipo aislado). Desde el PR de subidas seguras, esos tipos ya se entregan como application/octet-stream y descarga.

BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '30s';

-- 1. Tipos guardados por tabla (incluye archivados). Lo esperado: application/pdf, image/jpeg, image/png
--    (y en residentes, Word .docx). Todo lo demás se marca.
WITH t AS (
  SELECT 'resident_documents' AS tabla, lower(content_type) AS tipo, archived_at IS NOT NULL AS archivado FROM resident_documents
  UNION ALL SELECT 'establishment_documents', lower(content_type), archived_at IS NOT NULL FROM establishment_documents
  UNION ALL SELECT 'stored_files (credenciales)', lower(content_type), false FROM stored_files
  UNION ALL SELECT 'caregiver_wallet_files', lower(content_type), false FROM caregiver_wallet_files
)
SELECT tabla, tipo, archivado, count(*) AS n,
       CASE WHEN tipo IN ('application/pdf','image/jpeg','image/png','image/webp')
              OR (tabla = 'resident_documents' AND tipo = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
            THEN 'ok' ELSE 'REVISAR' END AS riesgo
FROM t GROUP BY 1,2,3 ORDER BY riesgo DESC, tabla, n DESC;

-- 2. Señales en el nombre visible (sin mostrarlo): extensión activa o doble extensión.
WITH n AS (
  SELECT 'resident_documents' AS tabla, lower(file_name) AS f FROM resident_documents
  UNION ALL SELECT 'establishment_documents', lower(file_name) FROM establishment_documents
  UNION ALL SELECT 'stored_files (credenciales)', lower(coalesce(original_filename, '')) FROM stored_files
)
SELECT tabla,
       count(*) FILTER (WHERE f ~ '\.(html?|xhtml|svgz?|xml|js|mjs|hta|exe|dll|bat|cmd|ps1|vbs|scr|jar|msi|lnk|sh|php\d?|phtml|aspx?|jsp)$') AS extension_activa,
       count(*) FILTER (WHERE f ~ '\.[a-z0-9]{2,5}\.[a-z0-9]{2,5}$') AS doble_extension,
       count(*) FILTER (WHERE f ~ '\.(doc|docm|dot|dotm|rtf)$') AS word_antiguo_o_macros,
       count(*) AS total
FROM n GROUP BY 1 ORDER BY 1;

-- 3. Tipo declarado que no coincide con la extensión del nombre (posible renombrado).
SELECT tabla, count(*) AS discordantes FROM (
  SELECT 'resident_documents' AS tabla, lower(file_name) AS f, lower(content_type) AS t FROM resident_documents
  UNION ALL SELECT 'establishment_documents', lower(file_name), lower(content_type) FROM establishment_documents
) x
WHERE (t = 'application/pdf' AND f !~ '\.pdf$')
   OR (t = 'image/jpeg' AND f !~ '\.(jpe?g)$')
   OR (t = 'image/png' AND f !~ '\.png$')
GROUP BY 1 ORDER BY 1;

-- 4. Tamaños fuera de lo normal (0 bytes o por encima del tope actual de 10 MB).
SELECT 'resident_documents' AS tabla, count(*) FILTER (WHERE size_bytes = 0) AS vacios, count(*) FILTER (WHERE size_bytes > 10485760) AS sobre_tope FROM resident_documents
UNION ALL SELECT 'establishment_documents', count(*) FILTER (WHERE size_bytes = 0), count(*) FILTER (WHERE size_bytes > 10485760) FROM establishment_documents
UNION ALL SELECT 'stored_files (credenciales)', count(*) FILTER (WHERE size_bytes = 0), count(*) FILTER (WHERE size_bytes > 10485760) FROM stored_files;

ROLLBACK;
