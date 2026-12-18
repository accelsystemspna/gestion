-- Acceso de ARCA para la consulta de CUIT (constancia de inscripción), aparte del de facturación.
alter table arca_token add column if not exists token_padron text;
alter table arca_token add column if not exists sign_padron text;
alter table arca_token add column if not exists expiracion_padron timestamptz;

-- Nombre o razón social con que salió la factura, cuando no es el del cliente (otro CUIT al facturar).
alter table facturas add column if not exists receptor_nombre text;
