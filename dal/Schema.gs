/**
 * Esquema lógico de las tablas. Es la ÚNICA fuente de verdad de columnas:
 *  - SheetsAdapter crea las hojas y agrega columnas nuevas al final (mapea por nombre de encabezado).
 *  - db/schema.sql replica estas mismas tablas para PostgreSQL.
 * Si cambias una columna aquí, actualiza también db/schema.sql.
 */
const SCHEMA = {
  estaciones: ['id', 'nombre', 'descripcion', 'activa', 'origen', 'samsara_tag_id', 'sincronizado_en',
               'grupo'],   // grupo de apoyo: estaciones con el mismo grupo ven y atienden las alarmas de las otras
  usuarios: ['id', 'usuario', 'nombre', 'rol', 'email', 'turno_base', 'estacion_id', 'activo',
             'password_hash', 'debe_cambiar_password', 'intentos_fallidos', 'bloqueado_hasta', 'ultimo_acceso', 'creado_en',
             'area',    // area: solo Supervisor (jefe de un área: monitoreo | seguridad_vial; vacío = todas)
             'puesto',
             'perfil_id',         // solo con rol 'Perfil': Jefe de Monitoreo y los perfiles nuevos que no son departamentos
             'departamento_id',   // Operaciones, Taller… (vacío en los demás perfiles)
             'circuitos',         // circuitos que ve: ids separados por ';' o '*' (todos)
             'acceso'], // false = sin acceso (vacío = puede entrar). Con usuario 'correo-…' es un registro anterior que ya es contacto
  /** Contactos de Alerta: quién recibe los tickets. usuario_id (opcional, único): el usuario de la misma persona. */
  contactos: ['id', 'nombre', 'telefono', 'email', 'puesto', 'usuario_id', 'activo', 'creado_por', 'creado_en', 'actualizado_en'],
  sesiones: ['id', 'token_hash', 'usuario_id', 'creada_en', 'expira_en', 'ultima_actividad', 'cerrada_en'],
  // turno = horario elegido al iniciar: matutino | vespertino | nocturno (8 h) | diurno12 | nocturno12 (12 h)
  turnos: ['id', 'usuario', 'usuario_id', 'turno', 'estacion_id', 'programado_inicio', 'inicio_en', 'retardo_min',
           'fin_en', 'estatus', 'nota_entrega', 'alarmas_devueltas', 'tickets_abiertos', 'cerrado_por',
           'programado_fin', 'horas'],
  unidades: ['id', 'economico', 'placas', 'operador', 'cliente', 'estacion_id', 'samsara_asset_id', 'activo', 'origen', 'sincronizado_en',
             'circuito_id', 'circuitos_ids',   // circuitos_ids: todos los de Samsara (unidades prestadas tienen 2+)
             'estaciones_ids'],                // todas sus estaciones (etiquetas de Monitoreo) separadas por ';'; con 2+ la ven todas

  // ---- Catálogos del negocio (docs/plan-catalogos.md) ----
  circuitos: ['id', 'nombre', 'activo'],
  /** clasificacion: Incidencia | Ocurrencia | Seguridad Vial (conductas). Ocurrencia = prefijo "OCURRENCIA" en el asunto. */
  tipos_incidencia: ['id', 'nombre', 'clasificacion', 'severidad', 'sla_primer_estatus_min', 'sla_escalamiento_min',
                     'escalamiento_inmediato', 'activo', 'orden', 'actualizado_en',
                     'etiqueta_id'],   // etiqueta (solo una); vacío = sus tickets siguen usando las listas de distribución
  // ---- Personas con etiquetas (docs/etiquetas-y-envio.md) ----
  /** Grupos de tipos. modo = regla general: correo (Ticket y correo) | ticket (Solo ticket). */
  etiquetas_tipo: ['id', 'nombre', 'modo', 'activa', 'orden', 'actualizado_en'],
  /** Excepción de una etiqueta en un circuito. */
  reglas_envio: ['id', 'etiqueta_id', 'circuito_id', 'modo'],
  /** Renglones de cada contacto. Los anteriores tenían usuario_id (la hoja conserva esa columna). circuitos y etiquetas: ids separados por ';' o '*' (todos). modo: regla | ticket | correo.
   *  especial: '' | respaldo | seguridad_vial (esas etiquetas no usan circuitos ni tipos). */
  asignaciones: ['id', 'contacto_id', 'circuitos', 'etiquetas', 'modo', 'especial', 'creado_por', 'creado_en'],
  /** Cada lista es de UN circuito y tiene su propio conjunto de tipos (tipo_ids separados por ";"). */
  listas_distribucion: ['id', 'nombre', 'circuito_id', 'tipo_ids', 'correos', 'activa', 'es_respaldo', 'actualizado_en',
                        'es_seguridad_vial',   // lista general anterior de Seguridad Vial. Esta y es_respaldo ya no se usan con los departamentos
                        'departamentos',       // los que ven sus tickets: ids separados por ';'
                        'copia'],              // true = se manda a sus correos; false = solo usuarios (vacío = si tiene correos)
  /**
   * Perfiles y departamentos (PerfilService): cambios de los de base (CONFIG) y los nuevos. alcance: estacion | area | listas
   * (vacío = listas, que son los departamentos). areas y permisos separados por ';'. permisos: '-' = ninguno; vacío = los de base.
   */
  departamentos: ['id', 'nombre', 'activo', 'alcance', 'areas', 'permisos', 'actualizado_en', 'tablero_plantilla'],   // tablero_plantilla: TableroService.PLANTILLAS ('' = automática)
  /** Correos que ya no reciben tickets (bajas), aunque sigan en una lista o hayan recibido el ticket. */
  correos_baja: ['id', 'correo', 'creado_por', 'creado_en'],
  /** Etiquetas de Samsara dentro de "GRUPO GAL". uso: circuito | dolly | remolque | empresa | ignorar */
  etiquetas_samsara: ['id', 'etiqueta', 'samsara_tag_id', 'uso', 'circuito_id', 'activo'],
  /** Qué llega de Samsara. origen: alerta (configuradas: pánico, paradas…) | seguridad (etiquetas de cámara/IA,
   *  configuracion_id = 'label:MobileUsage'). destino: monitoreo | seguridad_vial | ambos | ninguno
   *  (vigilar = destino distinto de ninguno, se conserva por compatibilidad).
   *  tipo_id = tipo de incidencia que se sugiere en el ticket. */
  alertas_samsara: ['id', 'origen', 'configuracion_id', 'nombre', 'vigilar', 'destino', 'severidad', 'tipo_id', 'habilitada_samsara',
                    'en_samsara', 'creado_en', 'actualizado_en',
                    'estaciones',    // ids de estación separados por ';' (vacío = según la etiqueta de la unidad)
                    'manual',        // true = agregada por enlace: Samsara no la lista por API (disparador no compatible)
                    'archivada'],    // true = quitada de la lista (ya no existe o ya no se usa); regresa sola si Samsara la vuelve a entregar
  /** Catálogos simples. tipo: cliente | supervisor | conductor | remolque | dolly | ruta.
   *  estatus: Activo | Inactivo | Por validar (lo escribió un monitorista y falta revisarlo). */
  catalogos: ['id', 'tipo', 'nombre', 'circuito_id', 'estatus', 'origen', 'externo_id', 'creado_por', 'creado_en', 'actualizado_en'],
  areas: ['id', 'nombre', 'emails', 'activa'],
  /** Avisos de Samsara (buzón). version: v1 | v2. estado: pendiente | procesado | ignorado | error. */
  webhook_eventos: ['id', 'origen', 'evento_id', 'version', 'tipo', 'cuerpo', 'estado', 'intentos', 'siguiente_en',
                    'resultado', 'recibido_en', 'procesado_en'],
  parametros: ['id', 'valor', 'actualizado_en'],
  tableros: ['id', 'usuario_id', 'paneles', 'actualizado_en'],   // uno por usuario: paneles en JSON (TableroService)   // id = nombre del parámetro (cursores, consecutivos)

  alarmas: ['id', 'origen', 'externo_id', 'unidad_id', 'samsara_asset_id', 'estacion_id', 'operador',
            'categoria', 'tipo_evento', 'severidad', 'lat', 'lng', 'direccion', 'url_origen',
            'recibida_en', 'estatus', 'asignado_a', 'tomada_en', 'ticket_id', 'cerrada_en', 'resultado', 'notas',
            'tipo_id', 'repeticiones', 'ultima_en', 'alertas_ids',   // tipo sugerido; alertas repetidas de la misma unidad se agrupan
            'bandeja',      // monitoreo (vacío) | seguridad_vial: qué área la atiende
            // Atención: desde que se tomó por primera vez (no se reinicia), plazos, primera nota, escalamiento y zona (opcional). Vacío = antes de este cambio
            'atencion_desde', 'sla_primer_estatus_en', 'sla_escalamiento_en', 'primer_estatus_en', 'escalada_en', 'zona_riesgo',
            'estaciones'],  // estaciones que la ven (de la alerta, separadas por ';'); con varias, estacion_id queda vacío hasta que alguien la toma
  tickets: ['id', 'folio', 'alarma_id', 'estacion_id', 'monitorista', 'unidad_id', 'operador',
            'categoria', 'tipo_evento', 'zona_riesgo', 'descripcion', 'acciones', 'contacto_operador',
            'areas', 'destinatarios', 'lat', 'lng', 'creado_en', 'enviado_en', 'envio_error',
            'sla_primer_estatus_en', 'sla_escalamiento_en', 'primer_estatus_en', 'escalado_en',
            'estatus', 'cerrado_en', 'cerrado_por', 'conclusion',
            // Campos de las plantillas de correo y reporte (cuaderno NotebookLM)
            'fecha_ocurrencia', 'semana', 'turno', 'remolque1', 'remolque2', 'dolly', 'ruta', 'circuito',
            'operacion', 'cliente', 'supervisor', 'lugar',
            // Modelo de catálogos (paso 3): tipo + circuito -> lista(s) de distribución
            'tipo_id', 'clasificacion', 'severidad', 'circuito_id', 'listas', 'respaldo',
            // Seguridad Vial: reportes de conducta de riesgo (sin SLA)
            'bandeja', 'url_video',
            // Dirección según las coordenadas: fuente samsara | google | osm | sin_direccion (se rindió tras varios intentos)
            'direccion', 'direccion_fuente', 'direccion_en', 'direccion_intentos',
            // Municipio y estado según las coordenadas (para analizar por ubicación). Se completan poco a poco
            'municipio', 'estado', 'municipio_intentos',
            // Versiones: vigente, última enviada, si hay cambios sin enviar ('' | cambios; antes: seguimiento | fe_erratas) y textos corregidos (JSON { seguimiento: texto })
            // atencion_desde: cuándo se tomó la alarma; vacío = flujo anterior (el ticket se cerraba a mano). pendiente_en: desde cuándo hay cambios sin enviar
            'atencion_desde', 'pendiente_en',
            'version', 'version_enviada', 'pendiente', 'ultimo_envio_en', 'recibieron', 'correos_extra', 'correos_excluidos', 'textos',
            'bloqueado_en',    // alguien está guardando o enviando (se libera solo a los 6 min)
            'modo_envio',      // correo (o vacío) | ticket: Solo ticket, sin SLA
            'correo_en'],      // cuándo se decidió enviar por correo un ticket que sería Solo ticket
  /** tipo: original | base | edicion | registro (antes: correccion | novedad | ambas). archivo_id = copia completa (JSON).
   *  clases = { cambio: acción }. */
  ticket_versiones: ['id', 'ticket_id', 'numero', 'tipo', 'motivo', 'novedad', 'resumen', 'clases', 'pendiente', 'archivo_id',
                     'operacion', 'creado_por', 'creado_en'],
  /** Cada correo. tipo: inicial | fe_erratas | seguimiento | escalamiento | aviso. estado: enviando | enviado | error | sin_confirmar. */
  ticket_envios: ['id', 'ticket_id', 'version', 'version_base', 'tipo', 'estado', 'asunto', 'destinatarios', 'pdf_id', 'correo_id',
                  'error', 'creado_por', 'creado_en', 'enviado_en'],
  /** Correcciones que pide supervisión. estado: pendiente | corregida | cancelada (antes: revisada).
   *  version (con estado pendiente) = ya se corrigió en esa versión y falta enviar el correo. */
  ticket_solicitudes: ['id', 'ticket_id', 'detalle', 'asignado_a', 'estado', 'version', 'creado_por', 'creado_en',
                       'atendida_por', 'atendida_en', 'revisada_por', 'revisada_en'],
  evidencias: ['id', 'alarma_id', 'ticket_id', 'tipo', 'nombre', 'mime', 'archivo_id', 'subido_por', 'creado_en',
               'tamano',     // bytes
               'estado',     // subiendo | (vacío = lista). Los PDF y videos se suben por partes
               'enlace',     // enlace compartido (cuando no cupo en el correo)
               'orden', 'retirada',   // retirada = ya no está en la versión vigente (se conserva para las anteriores)
               'borrador_de',         // subida desde el editor y aún sin guardar (login de quien la subió)
               'reemplaza'],          // id de la evidencia que reemplazó
  seguimientos: ['id', 'alarma_id', 'ticket_id', 'usuario', 'accion', 'nota', 'creado_en'],

  viajes: ['id', 'unidad_id', 'cliente', 'fecha_cita', 'eta_proyectado', 'estatus'],
  inactivas: ['id', 'unidad_id', 'inicio_paro', 'causa', 'responsable', 'liberacion_estimada', 'cerrada'],
  capacitaciones: ['id', 'operador', 'semana_inicio', 'modulos_completados_pct', 'safety_score', 'estatus_revision', 'sincronizado_en'],
};
