-- Búsqueda por foto en Ventas: huella de la imagen de cada producto (modelo dinov2-small q8, 384 valores int8 en base64)
-- y la imagen de la que salió, para recalcularla si cambia la foto.
alter table productos add column if not exists huella text;
alter table productos add column if not exists huella_img text;
