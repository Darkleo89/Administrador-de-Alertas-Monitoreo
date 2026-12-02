/**
 * Configuración central y catálogos de negocio (fuente: cuaderno "Analisis Caso de Negocio").
 * Los valores sensibles (IDs, tokens, correos) viven en Script Properties o en la hoja `areas`.
 * Al migrar a Node/Python, este objeto pasa tal cual a un módulo de configuración.
 */
const CONFIG = {
  SLA: {
    // Todo se cuenta desde que se toma la alarma, menos la meta para tomarla
    TICKET_META_MIN: 10,              // meta: tomar la alarma en <= 10 min desde que llega (antes medía hasta el ticket)
    PRIMER_ESTATUS_MIN: 40,           // primera nota
    ESCALAMIENTO_ALTO_RIESGO_MIN: 60,
    ESCALAMIENTO_ZONA_SEGURA_MIN: 120,
  },
  ZONAS: ['alta', 'segura', 'amenaza_inmediata'],   // amenaza inmediata = escalamiento inmediato

  SEVERIDADES: ['critica', 'alta', 'media', 'baja'], // orden de prioridad en la consola

  /** Categorías de incidencia -> severidad por omisión y áreas que reciben el ticket. */
  CATEGORIAS: {
    'Robo / Asalto':                 { severidad: 'critica', areas: ['Protección Patrimonial', 'Jefe de Monitoreo'] },
    'Accidente / Colisión':          { severidad: 'critica', areas: ['Protección Patrimonial', 'Operaciones', 'Jefe de Monitoreo'] },
    'Autoridad / Legal / Sustancias':{ severidad: 'critica', areas: ['Jefe de Monitoreo', 'Protección Patrimonial', 'Jurídico', 'Capital Humano'] },
    'Botón de pánico':               { severidad: 'critica', areas: ['Protección Patrimonial', 'Jefe de Monitoreo'] },
    'Auxilio mecánico':              { severidad: 'alta',    areas: ['Mantenimiento', 'Operaciones'] },
    'Falla GPS / Desconexión':       { severidad: 'alta',    areas: ['Mantenimiento', 'Protección Patrimonial'] },
    'Desvío / Parada no programada': { severidad: 'alta',    areas: ['Operaciones', 'Protección Patrimonial'] },
    'Cámara obstruida':              { severidad: 'alta',    areas: ['Protección Patrimonial', 'Operaciones'] },
    'Conducta del operador':         { severidad: 'media',   areas: ['Operaciones', 'Capital Humano'] },
    'Otro':                          { severidad: 'media',   areas: ['Jefe de Monitoreo'] },
  },
  /** Área que recibe los escalamientos automáticos por SLA vencido. */
  AREA_ESCALAMIENTO: 'Jefe de Monitoreo',

  RESULTADOS_DESCARTE: ['Falso positivo', 'Sin novedad (validado con operador)', 'Duplicada'],

  SAMSARA: {
    BASE_URL: 'https://api.samsara.com',
    INTERVALO_MIN: 1,                 // frecuencia del trigger (1, 5, 10, 15 o 30)
    // Búsqueda de alarmas nuevas. La dispara la consola abierta cada CONSULTA_CADA_SEG (esas ejecuciones no cuentan
    // contra los 90 min/día que Google da a los disparadores en cuentas gmail.com). El trigger de cada minuto es el
    // respaldo: solo busca si nadie lo hizo en RESPALDO_CADA_MIN (p. ej. con la consola cerrada); si no, sale sin leer la hoja.
    CONSULTA_CADA_SEG: 60,
    RESPALDO_CADA_MIN: 5,
    TIEMPO_MAX_CICLO_SEG: 45,         // tope de lectura por ciclo: si va atrasado, sigue en el siguiente
    VENTANA_ALERTAS_MIN: 15,          // las alertas configuradas se leen en tramos de 15 min (con 2 min de traslape)
    VENTANA_INICIAL_MIN: 60,          // primera consulta: eventos de la última hora
    // Eventos de cámara e incidentes de alertas con más de estas horas se ignoran: Samsara también entrega
    // registros viejos cuando alguien los modifica (coaching, revisión, resolución); no son alarmas nuevas.
    // Solo interesan las alarmas actuales: lo más viejo que esto no entra (12 h = un turno largo completo).
    MAX_ANTIGUEDAD_EVENTO_H: 12,
    // Si la lectura se atrasa más que esto (caída, cuota de Google…), salta a lo reciente en vez de ponerse al día.
    MAX_ATRASO_LECTURA_MIN: 60,
    // Red de seguridad: cada 10 min se vuelve a leer la última hora completa (sin cursor) y entra lo que falte.
    REVISION_HUECOS_CADA_MIN: 10,
    REVISION_HUECOS_VENTANA_MIN: 60,
    /** Etiquetas de conducta (behaviorLabels) -> categoría. Se evalúan en orden con regex. */
    MAPEO_ETIQUETAS: [
      { re: /crash|collision/i,                 categoria: 'Accidente / Colisión', severidad: 'critica' },
      { re: /obstruct/i,                        categoria: 'Cámara obstruida',     severidad: 'alta' },
      { re: /mobile|phone|cell/i,               categoria: 'Conducta del operador', tipo: 'Uso de celular',        severidad: 'alta' },
      { re: /distract|inattent|drows|lookaway/i,categoria: 'Conducta del operador', tipo: 'Distracción',           severidad: 'alta' },
      { re: /brak|accel|turn|corner|swerv/i,    categoria: 'Conducta del operador', tipo: 'Conducción agresiva',   severidad: 'media' },
      { re: /speed/i,                           categoria: 'Conducta del operador', tipo: 'Exceso de velocidad',   severidad: 'media' },
    ],
    SEVERIDAD_SIN_MAPEO: 'baja',
    /** Estaciones = etiquetas hijas de esta etiqueta en Samsara; unidades = vehículos con esa etiqueta. */
    TAG_PADRE_ESTACIONES: 'Monitoreo',
    /** Circuitos (a quién se envía el ticket): etiquetas dentro de esta, traducidas con la tabla etiquetas_samsara. */
    TAG_PADRE_CIRCUITOS: 'GRUPO GAL',
    /** Si un remolque no tiene etiqueta de dolly/remolque, se considera dolly cuando su nombre coincide con esto. */
    PATRON_DOLLY: /^A?D-?\d/i,
    /** Remolques con alguna de estas etiquetas en Samsara quedan Inactivos (no se ofrecen en el ticket). */
    ETIQUETAS_REMOLQUE_INACTIVO: 'Bajas, Perdida Total',
    SYNC_ESTACIONES_MIN: 60,          // cada cuánto se re-sincronizan estaciones y unidades
    SLA_REVISION_CADA_MIN: 2,         // revisión de SLA vencidos (escalamiento automático)
    MANTENIMIENTO_CADA_MIN: 15,       // direcciones de los tickets y cierre de turnos olvidados
    SOLO_UNIDADES_MONITOREO: true,    // solo ingresar alarmas de vehículos con etiqueta de estación
  },

  /** Webhooks de Samsara (ver services/WebhookService.gs). */
  WEBHOOK: {
    REVISION_SEG: 15,          // con el receptor activo, cada cuánto pregunta la consola si llegó algún aviso
    MAX_CARACTERES: 500000,    // tamaño máximo de un aviso
    MAX_CELDA: 45000,          // lo que cabe en una celda de Sheets (el límite es 50,000)
    ESPERA_V1_MIN: 3,          // 1.0: cuánto se espera a que Samsara entregue el incidente completo
    MAX_INTENTOS: 5,
    LOTE: 50,                  // avisos por vuelta
    DIAS: 3, MAX_FILAS: 500,   // cuánto se conservan los avisos ya procesados
  },

  /** Tipo de incidencia que se propone en el ticket según el evento de la alarma (se evalúan en orden). */
  TIPO_SUGERIDO: [
    { re: /COLISION|CHOQUE|CRASH|ACCIDENTE/, tipo: 'COLISION' },
    { re: /CAMARA OBSTRUIDA|OBSTRUCT/, tipo: 'CAMARA OBSTRUIDA' },
    { re: /VELOCIDAD|SPEED/, tipo: 'EXCESO DE VELOCIDAD' },
    { re: /CELULAR|MOBILE|PHONE|DISTRAC|AGRESIVA|BRAK|ACCEL|CONDUCTA/, tipo: 'CONDUCTOR INDISCIPLINADO' },
    { re: /DESVIO|GEOCERC|GEOFENCE|ROUTE/, tipo: 'DESVIO DE RUTA' },
    { re: /PARADA|STOP|IDLE/, tipo: 'PARADA NO AUTORIZADA' },
    { re: /DESCONEX|BATER|DISCONNECT|UNPLUG/, tipo: 'DESCONEXION DE ENERGIA' },
    { re: /FALLA|MECANIC|FAULT|ENGINE/, tipo: 'FALLA MECANICA' },
    { re: /PONCHAD/, tipo: 'LLANTA PONCHADA' },
    { re: /ROBO|ASALTO/, tipo: 'ROBO' },
  ],

  /** Evidencias del ticket (plantilla de reporte: 1 captura de Samsara + hasta 15 fotos). */
  EVIDENCIAS: {
    MAX_FOTOS: 15,
    MAX_SAMSARA: 1,
    MAX_BYTES: 3 * 1024 * 1024,     // por imagen, ya reducida en el navegador
    TIPOS: ['image/jpeg', 'image/png'],
    CARPETA: 'Monitoreo de Flota - Evidencias',
    // Anexos (PDF y video). Límites editables en Configuración → Sistema → Parámetros (los mismos en Docker).
    MAX_PDFS: 3,
    MAX_VIDEOS: 3,
    MAX_MB_ARCHIVO: 20,              // por archivo (PDF o video)
    MAX_MB_TICKET: 30,               // total por incidencia (fotos + PDF + video)
    CORREO_MAX_MB: 20,               // lo que no quepa en el correo va como enlace
    TIPOS_PDF: ['application/pdf'],
    TIPOS_VIDEO: ['video/mp4', 'video/quicktime', 'video/3gpp'],
    PARTE_BYTES: 4 * 1024 * 1024,    // subida por partes (múltiplo de 256 KB)
  },
  /** Correcciones y seguimientos de tickets (services/TicketVersionService.gs). */
  TICKETS: {
    DIAS_CORRECCION: 7,      // plazo del monitorista para corregir por su cuenta, desde el último correo (o desde que se creó, si no se envió)
    MAX_TEXTO: 5000,         // por texto (descripción, acciones, seguimientos…)
  },
  EMPRESA: 'Transportes GAL',

  INACTIVAS: {
    HORAS_MINIMAS: 48,
    CAUSAS: ['Taller/Mantenimiento', 'Pensión autorizada', 'Trámite Legal/Retención de autoridad', 'Sin Operador'],
  },
  ETA: { VERDE_MARGEN_MIN: 60, AMARILLO_MARGEN_MIN: 45 },

  ROLES: ['Monitorista', 'Supervisor', 'Mantenimiento', 'Operaciones', 'Jurídico', 'Capital Humano', 'Seguridad Vial', 'Consulta', 'Admin',
    'Perfil'],   // Perfil = usa un perfil propio (usuarios.perfil_id). No coincide con ningún rol anterior, así que nunca da permisos por error
  /**
   * Perfiles de base (id fijo): qué tickets ven (alcance), sus áreas y sus permisos (PerfilService.PERMISOS).
   * Sus permisos se pueden cambiar en Usuarios → Perfiles, menos los de Admin. rol y area = cómo se guardan en el usuario.
   */
  PERFILES_BASE: [
    { id: 'fe9a0000-0000-4000-8000-000000000002', nombre: 'Monitorista', alcance: 'estacion', areas: ['monitoreo'], rol: 'Monitorista', permisos: ['atender', 'notas', 'eta'] },
    { id: 'fe9a0000-0000-4000-8000-000000000003', nombre: 'Supervisor de Monitoreo', alcance: 'area', areas: ['monitoreo'], rol: 'Supervisor', area: 'monitoreo',
      permisos: ['atender', 'supervisar', 'correcciones', 'notas', 'eta', 'inactivas', 'capacitacion', 'tablero', 'turnos', 'desempeno', 'usuarios', 'catalogos'] },
    { id: 'fe9a0000-0000-4000-8000-000000000007', nombre: 'Jefe de Monitoreo', alcance: 'area', areas: ['monitoreo'], rol: 'Perfil',
      permisos: ['atender', 'supervisar', 'correcciones', 'reabrir', 'notas', 'eta', 'inactivas', 'capacitacion', 'tablero', 'turnos', 'desempeno', 'usuarios', 'supervisores', 'catalogos', 'listas'] },
    { id: 'fe9a0000-0000-4000-8000-000000000006', nombre: 'Seguridad Vial', alcance: 'area', areas: ['seguridad_vial'], rol: 'Seguridad Vial', permisos: ['atender', 'notas'] },
    { id: 'fe9a0000-0000-4000-8000-000000000004', nombre: 'Supervisor de Seguridad Vial', alcance: 'area', areas: ['seguridad_vial'], rol: 'Supervisor', area: 'seguridad_vial',
      permisos: ['atender', 'supervisar', 'correcciones', 'notas', 'eta', 'inactivas', 'capacitacion', 'tablero', 'turnos', 'desempeno', 'usuarios', 'catalogos'] },
    { id: 'fe9a0000-0000-4000-8000-000000000005', nombre: 'Supervisor general', alcance: 'area', areas: ['monitoreo', 'seguridad_vial'], rol: 'Supervisor', area: '',
      permisos: ['atender', 'supervisar', 'correcciones', 'notas', 'eta', 'inactivas', 'capacitacion', 'tablero', 'turnos', 'desempeno', 'usuarios', 'catalogos'] },
    { id: 'fe9a0000-0000-4000-8000-000000000001', nombre: 'Admin', alcance: 'area', areas: ['monitoreo', 'seguridad_vial'], rol: 'Admin', permisos: [] },
    { id: 'fe9a0000-0000-4000-8000-000000000008', nombre: 'Consulta', alcance: 'listas', rol: 'Consulta', permisos: [] },   // interno: todavía sin departamento
  ],
  /** Departamentos de base (id fijo): perfiles que ven los tickets de sus listas y circuitos. rol = cómo se guardan en el usuario. */
  DEPARTAMENTOS_BASE: [
    { id: 'de9a0000-0000-4000-8000-000000000001', nombre: 'Operaciones', rol: 'Operaciones', permisos: ['notas', 'eta', 'inactivas', 'clasificar'] },
    { id: 'de9a0000-0000-4000-8000-000000000002', nombre: 'Taller', rol: 'Mantenimiento', permisos: ['notas', 'inactivas', 'clasificar'] },
    { id: 'de9a0000-0000-4000-8000-000000000003', nombre: 'Capital Humano', rol: 'Capital Humano', permisos: ['capacitacion'] },
    { id: 'de9a0000-0000-4000-8000-000000000004', nombre: 'Control Vehicular', rol: 'Consulta', permisos: [] },
    { id: 'de9a0000-0000-4000-8000-000000000005', nombre: 'Jurídico', rol: 'Jurídico', permisos: ['notas', 'inactivas'] },
  ],
  /** Áreas que atienden alarmas. Monitoreo: por estación y con turnos. Seguridad Vial: toda la flota, sin turnos ni SLA. */
  BANDEJAS: { monitoreo: 'Monitoreo', seguridad_vial: 'Seguridad Vial' },
  /** Clasificación de las conductas de Seguridad Vial (tipos_incidencia). Los demás tipos son de Monitoreo. */
  CLASIFICACION_SV: 'Seguridad Vial',
  /** Seguridad Vial: cómo se cierra un evento revisado que NO genera reporte. */
  RESULTADOS_REVISION_SV: ['Sin conducta de riesgo', 'Falso positivo', 'Conducta menor (sin reporte)'],
  FOLIO_PREFIJO_SV: 'GAL-SV',
  /** Roles que no dependen de un departamento. Lo que pueden hacer lo define su perfil (PerfilService), no esta lista. */
  ROLES_PERSONAL: ['Monitorista', 'Supervisor', 'Seguridad Vial', 'Admin', 'Perfil'],
  FOLIO_PREFIJO: 'GAL-TCK',

  /** Turnos de 8 h, operación 24/7. `fin` < `inicio` significa que cruza medianoche. */
  TURNOS: [
    { id: 'matutino',   nombre: 'Matutino',   inicio: 6,  fin: 14 },
    { id: 'vespertino', nombre: 'Vespertino', inicio: 14, fin: 22 },
    { id: 'nocturno',   nombre: 'Nocturno',   inicio: 22, fin: 6 },
  ],
  /** Turnos de 12 h que también puede elegir el monitorista al iniciar (horas de inicio, editables en Parámetros). */
  TURNOS_12H: { DIURNO: 6, NOCTURNO: 18 },
  TURNO_ENTRADA_ANTICIPADA_MIN: 60,  // se puede iniciar un horario hasta 60 min antes de que empiece
  TURNO_TOLERANCIA_RETARDO_MIN: 10,
  TURNO_CIERRE_DESPUES_FIN_H: 1,     // un turno sin entregar se cierra solo 1 h después de su fin programado
  TURNO_ENTREGA_AL_SALIR: true,      // "Salir" obliga a entregar el turno (quien se retira ya cerró su turno)
  TURNO_CIERRE_AUTOMATICO_H: 9,      // solo para turnos anteriores sin fin programado

  AUTH: {
    SESION_HORAS: 10,               // duración máxima de una sesión
    SESION_INACTIVIDAD_MIN: 120,    // sin actividad (la consola refresca cada 20 s)
    INTENTOS_LIBRES: 3,             // fallos seguidos sin espera; después: 5 s, 10 s, 20 s… (máx. 5 min)
    MAX_INTENTOS: 10,               // fallos seguidos antes de bloquear BLOQUEO_MIN (alguien ajeno no puede dejar sin acceso a un monitorista en segundos)
    BLOQUEO_MIN: 15,
    PBKDF2_ITERACIONES: 2000,       // limitado por Apps Script; en producción usar bcrypt/argon2
    PASSWORD_MIN: 8,
  },
};

/**
 * Lee una propiedad del script; lanza error claro si falta y es obligatoria.
 * IMPORTANTE: todas las funciones globales que NO son api_* terminan en "_" para que
 * google.script.run no pueda invocarlas desde el navegador (la app es pública con login propio).
 */
function getSetting_(key, required) {
  const value = PropertiesService.getScriptProperties().getProperty(key);
  if (required && !value) {
    throw new Error('Falta la propiedad del script "' + key + '". Ejecuta setup() o agrégala en Configuración del proyecto.');
  }
  return value;
}

function CONFIG_TZ_() {
  return Session.getScriptTimeZone() || 'America/Mexico_City';
}
