/**
 * Parámetros editables desde Configuración → Sistema → Parámetros.
 * Los valores por omisión viven en CONFIG (config/Config.gs); lo que cambia el Admin se guarda en la
 * tabla `parametros` con id "cfg.<clave>" y se aplica sobre CONFIG al inicio de cada petición (aplicar()).
 * En la migración a Node/Python: misma tabla, mismo mecanismo.
 */
const ConfigService = {
  /** Catálogo de parámetros editables. tipo: numero | texto | booleano | turnos | areas */
  PARAMS: [
    { clave: 'SLA.TICKET_META_MIN', grupo: 'Tiempos de atención (SLA)', etiqueta: 'Meta para tomar la alarma (min)', tipo: 'numero', min: 1, max: 120,
      ayuda: 'Tiempo máximo desde que llega la alarma hasta que alguien la toma. Se usa en Desempeño y en el cronómetro de las alarmas nuevas. En los casos anteriores medía hasta el ticket.' },
    { clave: 'SLA.PRIMER_ESTATUS_MIN', grupo: 'Tiempos de atención (SLA)', etiqueta: 'Primera nota (min)', tipo: 'numero', min: 5, max: 240,
      ayuda: 'Desde que se toma la alarma. La primera nota cuenta como primer estatus; también cuenta generar el ticket o descartar la alarma.' },
    { clave: 'SLA.ESCALAMIENTO_ALTO_RIESGO_MIN', grupo: 'Tiempos de atención (SLA)', etiqueta: 'Escalamiento en zona de alto riesgo (min)', tipo: 'numero', min: 5, max: 480,
      ayuda: 'Plazo para generar el ticket, desde que se toma la alarma. Al vencer, la alarma se marca como escalada en la consola, sin correo. También se usa mientras no se indique la zona.' },
    { clave: 'SLA.ESCALAMIENTO_ZONA_SEGURA_MIN', grupo: 'Tiempos de atención (SLA)', etiqueta: 'Escalamiento en zona segura (min)', tipo: 'numero', min: 5, max: 960,
      ayuda: 'Igual que el anterior, cuando el monitorista indica zona segura.' },
    { clave: 'AREA_ESCALAMIENTO', grupo: 'Tiempos de atención (SLA)', etiqueta: 'Área que recibe los escalamientos', tipo: 'area', ayuda: 'Solo para tickets anteriores por categoría que sigan abiertos.' },

    { clave: 'TURNOS.inicios', grupo: 'Turnos', etiqueta: 'Hora de inicio de los 3 turnos de 8 h', tipo: 'turnos',
      ayuda: 'Matutino, vespertino y nocturno, separados por coma (ej. 6,14,22). Cada turno termina cuando empieza el siguiente.' },
    { clave: 'TURNOS_12H.DIURNO', grupo: 'Turnos', etiqueta: 'Hora de inicio del turno diurno de 12 h', tipo: 'numero', min: 0, max: 23,
      ayuda: 'Ej. 6 = de 06:00 a 18:00. El monitorista elige su horario al iniciar turno (8 h o 12 h).' },
    { clave: 'TURNOS_12H.NOCTURNO', grupo: 'Turnos', etiqueta: 'Hora de inicio del turno nocturno de 12 h', tipo: 'numero', min: 0, max: 23,
      ayuda: 'Ej. 18 = de 18:00 a 06:00 del día siguiente.' },
    { clave: 'TURNO_ENTRADA_ANTICIPADA_MIN', grupo: 'Turnos', etiqueta: 'Se puede iniciar un horario hasta (min antes)', tipo: 'numero', min: 0, max: 180,
      ayuda: 'Antes de eso, el horario aparece como "Empieza a las …" y no se puede elegir.' },
    { clave: 'TURNO_TOLERANCIA_RETARDO_MIN', grupo: 'Turnos', etiqueta: 'Tolerancia de retardo (min)', tipo: 'numero', min: 0, max: 60,
      ayuda: 'Inicios de turno más tarde que esto cuentan como retardo en Desempeño.' },
    { clave: 'TURNO_CIERRE_DESPUES_FIN_H', grupo: 'Turnos', etiqueta: 'Cierre automático: horas después del fin del turno', tipo: 'numero', min: 0, max: 6,
      ayuda: 'Un turno que nadie entregó se cierra solo este tiempo después de su hora de fin (sirve igual para 8 h y 12 h) y sus alarmas regresan a la cola.' },
    { clave: 'TURNO_ENTREGA_AL_SALIR', grupo: 'Turnos', etiqueta: 'Al salir, entregar el turno es obligatorio', tipo: 'booleano',
      ayuda: 'Activo: el botón Salir pide la nota de relevo y entrega el turno; no se puede salir sin entregarlo. Inactivo: se puede salir sin entregar (el turno sigue abierto y se cierra solo después de su horario).' },

    { clave: 'AUTH.SESION_INACTIVIDAD_MIN', grupo: 'Acceso', etiqueta: 'Cerrar sesión por inactividad (min)', tipo: 'numero', min: 10, max: 600, ayuda: '' },
    { clave: 'AUTH.INTENTOS_LIBRES', grupo: 'Acceso', etiqueta: 'Intentos fallidos sin espera', tipo: 'numero', min: 1, max: 10, ayuda: 'Después de estos, cada fallo pide esperar más: 5 s, 10 s, 20 s… (máximo 5 min).' },
    { clave: 'AUTH.MAX_INTENTOS', grupo: 'Acceso', etiqueta: 'Intentos fallidos antes de bloquear', tipo: 'numero', min: 3, max: 20, ayuda: 'Al llegar a este número el usuario queda bloqueado los minutos de abajo (o hasta que supervisión le restablezca la contraseña).' },
    { clave: 'AUTH.BLOQUEO_MIN', grupo: 'Acceso', etiqueta: 'Minutos de bloqueo', tipo: 'numero', min: 1, max: 1440, ayuda: '' },

    { clave: 'TICKETS.DIAS_CORRECCION', grupo: 'Tickets', etiqueta: 'Días para corregir un ticket', tipo: 'numero', min: 1, max: 90,
      ayuda: 'Plazo del monitorista para corregir por su cuenta, desde el último correo (o desde que se creó, si no se ha enviado). Después, solo si supervisión pide la corrección. Los seguimientos no tienen límite.' },
    { clave: 'EVIDENCIAS.MAX_FOTOS', grupo: 'Evidencias', etiqueta: 'Fotos máximas por incidencia', tipo: 'numero', min: 1, max: 30,
      ayuda: 'La Plantilla de Reporte contempla 15.' },
    { clave: 'EVIDENCIAS.MAX_MB_ARCHIVO', grupo: 'Evidencias', etiqueta: 'Tamaño máximo por archivo PDF o video (MB)', tipo: 'numero', min: 1, max: 100,
      ayuda: 'Los videos de WhatsApp suelen pesar menos de 16 MB. Las fotos se comprimen solas antes de subirse.' },
    { clave: 'EVIDENCIAS.MAX_MB_TICKET', grupo: 'Evidencias', etiqueta: 'Tamaño máximo total por incidencia (MB)', tipo: 'numero', min: 1, max: 200,
      ayuda: 'Suma de fotos, PDF y videos de una misma incidencia.' },
    { clave: 'EVIDENCIAS.MAX_PDFS', grupo: 'Evidencias', etiqueta: 'PDF máximos por incidencia', tipo: 'numero', min: 0, max: 10, ayuda: '0 = no se permiten PDF.' },
    { clave: 'EVIDENCIAS.MAX_VIDEOS', grupo: 'Evidencias', etiqueta: 'Videos máximos por incidencia', tipo: 'numero', min: 0, max: 10, ayuda: '0 = no se permiten videos.' },
    { clave: 'EVIDENCIAS.CORREO_MAX_MB', grupo: 'Evidencias', etiqueta: 'Tamaño máximo del correo (MB)', tipo: 'numero', min: 5, max: 24,
      ayuda: 'PDF y videos van adjuntos mientras el correo no pase de este tamaño; los demás van como enlace. Muchos servidores de correo rechazan más de 20–25 MB.' },

    { clave: 'SAMSARA.TAG_PADRE_ESTACIONES', grupo: 'Samsara', etiqueta: 'Etiqueta padre de las estaciones', tipo: 'texto',
      ayuda: 'Las etiquetas hijas de esta etiqueta en Samsara son las estaciones.' },
    { clave: 'SAMSARA.ETIQUETAS_REMOLQUE_INACTIVO', grupo: 'Samsara', etiqueta: 'Etiquetas de remolques dados de baja', tipo: 'texto',
      ayuda: 'Separadas por coma. Los remolques con estas etiquetas en Samsara no se ofrecen en el ticket (p. ej. Bajas, Perdida Total).' },
    { clave: 'SAMSARA.TAG_PADRE_CIRCUITOS', grupo: 'Samsara', etiqueta: 'Etiqueta padre de los circuitos', tipo: 'texto',
      ayuda: 'Las etiquetas dentro de esta (p. ej. GRUPO GAL) definen el circuito de cada unidad, según la tabla de equivalencias.' },
    { clave: 'SAMSARA.CONSULTA_CADA_SEG', grupo: 'Frecuencia de actualización', etiqueta: 'Buscar alarmas nuevas cada (seg)', tipo: 'numero', min: 30, max: 600,
      ayuda: 'Alertas configuradas y eventos de cámara. La búsqueda la hace la consola abierta de los monitoristas (una sola a la vez, aunque haya varios conectados).' },
    { clave: 'SAMSARA.RESPALDO_CADA_MIN', grupo: 'Frecuencia de actualización', etiqueta: 'Sin nadie conectado, buscar alarmas cada (min)', tipo: 'numero', min: 1, max: 30,
      ayuda: 'Respaldo automático de Google cuando nadie tiene la consola abierta. Más seguido gasta más del tiempo diario que Google da a la cuenta (90 min en gmail.com).' },
    { clave: 'SAMSARA.SLA_REVISION_CADA_MIN', grupo: 'Frecuencia de actualización', etiqueta: 'Revisar SLA vencidos cada (min)', tipo: 'numero', min: 1, max: 15,
      ayuda: 'Una alarma se escala, como mucho, este tiempo después de que vence su plazo. Conviene que sea menor que los tiempos de escalamiento.' },
    { clave: 'SAMSARA.MANTENIMIENTO_CADA_MIN', grupo: 'Frecuencia de actualización', etiqueta: 'Direcciones y cierre de turnos cada (min)', tipo: 'numero', min: 5, max: 240,
      ayuda: 'Dirección de los tickets según sus coordenadas y cierre de turnos que nadie entregó. Se puede adelantar con "Actualizar todo ahora".' },
    { clave: 'SAMSARA.MAX_ANTIGUEDAD_EVENTO_H', grupo: 'Frecuencia de actualización', etiqueta: 'Ignorar alarmas con más de (horas)', tipo: 'numero', min: 4, max: 48,
      ayuda: 'Alertas y eventos de cámara más viejos no entran a la consola (p. ej. eventos que alguien modificó en Samsara) y las nuevas sin atender se cierran solas. 12 h cubre un turno largo y los videos que la cámara sube tarde. Con menos de 4 h se perderían eventos que Samsara entrega con retraso.' },
    { clave: 'SAMSARA.MAX_ATRASO_LECTURA_MIN', grupo: 'Frecuencia de actualización', etiqueta: 'Si la lectura se atrasa más de (min), saltar a lo reciente', tipo: 'numero', min: 15, max: 720,
      ayuda: 'Después de una caída o si se agota la cuota de Google, se deja de leer lo atrasado para que lleguen primero las alarmas de ahora. El salto queda en la bitácora.' },
    { clave: 'SAMSARA.REVISION_HUECOS_CADA_MIN', grupo: 'Frecuencia de actualización', etiqueta: 'Revisión de huecos cada (min)', tipo: 'numero', min: 5, max: 60,
      ayuda: 'Red de seguridad: vuelve a leer de Samsara el último periodo completo y agrega las alarmas que la lectura normal no haya traído (sin duplicar).' },
    { clave: 'SAMSARA.REVISION_HUECOS_VENTANA_MIN', grupo: 'Frecuencia de actualización', etiqueta: 'La revisión de huecos cubre los últimos (min)', tipo: 'numero', min: 15, max: 240,
      ayuda: 'Debe ser mayor que la frecuencia de la revisión. Más tiempo cubre más, pero cada revisión tarda más.' },
    { clave: 'SAMSARA.SYNC_ESTACIONES_MIN', grupo: 'Frecuencia de actualización', etiqueta: 'Estaciones, unidades y catálogos de Samsara cada (min)', tipo: 'numero', min: 15, max: 1440,
      ayuda: 'Estaciones, unidades, circuitos, conductores, remolques y la lista de alertas configuradas. Se puede adelantar con "Actualizar todo ahora".' },
    { clave: 'SAMSARA.SOLO_UNIDADES_MONITOREO', grupo: 'Samsara', etiqueta: 'Solo alarmas de unidades con estación', tipo: 'booleano',
      ayuda: 'Si está activo, se ignoran las alarmas de vehículos sin etiqueta de estación.' },

    { clave: 'EMPRESA', grupo: 'General', etiqueta: 'Nombre de la empresa (correo y PDF)', tipo: 'texto', ayuda: '' },
  ],

  aplicado_: false,
  base_: null,

  getPath_: function (clave) {
    if (clave === 'TURNOS.inicios') return CONFIG.TURNOS.map((t) => t.inicio).join(',');
    if (clave.indexOf('CATEGORIAS|') === 0) return CONFIG.CATEGORIAS[clave.split('|')[1]].areas.slice();
    return clave.split('.').reduce((o, k) => (o ? o[k] : undefined), CONFIG);
  },
  setPath_: function (clave, valor) {
    if (clave === 'TURNOS.inicios') {
      const h = String(valor).split(',').map(Number);
      CONFIG.TURNOS.forEach((t, i) => { t.inicio = h[i]; t.fin = h[(i + 1) % 3]; });
      return;
    }
    if (clave.indexOf('CATEGORIAS|') === 0) { CONFIG.CATEGORIAS[clave.split('|')[1]].areas = valor; return; }
    const ks = clave.split('.');
    const obj = ks.slice(0, -1).reduce((o, k) => o[k], CONFIG);
    obj[ks[ks.length - 1]] = valor;
  },
  /** Todas las claves editables, incluida la lista de áreas de cada categoría. */
  claves_: function () {
    return this.PARAMS.map((p) => p.clave).concat(Object.keys(CONFIG.CATEGORIAS).map((c) => 'CATEGORIAS|' + c));
  },

  /** Aplica los valores guardados sobre CONFIG (una vez por ejecución). */
  aplicar: function () {
    if (this.aplicado_) return;
    this.aplicado_ = true;
    if (!this.base_) {
      this.base_ = {};
      this.claves_().forEach((k) => { this.base_[k] = JSON.stringify(this.getPath_(k)); });
    }
    DB.table('parametros').where((p) => String(p.id).indexOf('cfg.') === 0 && p.valor !== null && p.valor !== '').forEach((p) => {
      const clave = String(p.id).slice(4);
      if (!this.base_.hasOwnProperty(clave)) return;
      try { this.setPath_(clave, JSON.parse(p.valor)); } catch (e) { console.warn('Parámetro inválido ' + p.id); }
    });
  },

  listar: function () {
    this.aplicar();
    const guardados = {};
    DB.table('parametros').where((p) => String(p.id).indexOf('cfg.') === 0).forEach((p) => { guardados[String(p.id).slice(4)] = p; });
    const params = this.PARAMS.map((p) => Object.assign({}, p, {
      valor: this.getPath_(p.clave), defecto: JSON.parse(this.base_[p.clave]),
      modificado: !!(guardados[p.clave] && guardados[p.clave].valor), actualizado_en: guardados[p.clave] ? guardados[p.clave].actualizado_en : null,
    }));
    const categorias = Object.keys(CONFIG.CATEGORIAS).map((c) => ({
      categoria: c, severidad: CONFIG.CATEGORIAS[c].severidad, areas: CONFIG.CATEGORIAS[c].areas,
      defecto: JSON.parse(this.base_['CATEGORIAS|' + c]), modificado: !!(guardados['CATEGORIAS|' + c] && guardados['CATEGORIAS|' + c].valor),
    }));
    return { params: params, categorias: categorias, areas: DB.table('areas').where((a) => a.activa !== false).map((a) => a.nombre) };
  },

  validar_: function (clave, valor) {
    if (clave.indexOf('CATEGORIAS|') === 0) {
      const cat = CONFIG.CATEGORIAS[clave.split('|')[1]];
      if (!cat) throw new Error('Categoría desconocida.');
      if (!Array.isArray(valor) || !valor.length) throw new Error('Cada categoría debe notificar al menos a un área.');
      // Las áreas que se AGREGAN deben existir y estar activas; las que ya tenía la categoría se respetan.
      const activas = DB.table('areas').where((a) => a.activa !== false).map((a) => a.nombre);
      valor.forEach((a) => { if (activas.indexOf(a) === -1 && cat.areas.indexOf(a) === -1) throw new Error('Área desconocida o dada de baja: ' + a); });
      return valor.filter((a, i) => valor.indexOf(a) === i);
    }
    const p = this.PARAMS.find((x) => x.clave === clave);
    if (!p) throw new Error('Parámetro no editable: ' + clave);
    if (p.tipo === 'numero') {
      const n = Number(valor);
      if (!isFinite(n) || Math.round(n) !== n) throw new Error(p.etiqueta + ': debe ser un número entero.');
      if (n < p.min || n > p.max) throw new Error(p.etiqueta + ': debe estar entre ' + p.min + ' y ' + p.max + '.');
      return n;
    }
    if (p.tipo === 'booleano') return valor === true || valor === 'true';
    if (p.tipo === 'turnos') {
      const h = String(valor).split(',').map((x) => Number(String(x).trim()));
      if (h.length !== 3 || h.some((x) => !isFinite(x) || Math.round(x) !== x || x < 0 || x > 23)) throw new Error('Escribe 3 horas entre 0 y 23, separadas por coma.');
      const dur = [(h[1] - h[0] + 24) % 24, (h[2] - h[1] + 24) % 24, (h[0] - h[2] + 24) % 24];
      if (dur.some((d) => d === 0) || dur.reduce((s, d) => s + d, 0) !== 24) throw new Error('Los turnos deben ir en orden y cubrir las 24 horas.');
      return h.join(',');
    }
    if (p.tipo === 'area') {
      if (DB.table('areas').where((a) => a.nombre === valor && a.activa !== false).length === 0) throw new Error('Área inválida.');
      return String(valor);
    }
    const t = String(valor || '').trim();
    if (!t || t.length > 100) throw new Error(p.etiqueta + ': escribe un texto de 1 a 100 caracteres.');
    return t;
  },

  guardar: function (clave, valor, usuario) {
    this.aplicar();
    const limpio = this.validar_(clave, valor);
    Parametros.set('cfg.' + clave, JSON.stringify(limpio));
    this.setPath_(clave, limpio);
    bitacora_('', '', usuario.login, 'parametro', clave + ' = ' + JSON.stringify(limpio));
    return true;
  },

  restablecer: function (clave, usuario) {
    this.aplicar();
    if (!this.base_.hasOwnProperty(clave)) throw new Error('Parámetro no editable.');
    Parametros.set('cfg.' + clave, '');
    this.setPath_(clave, JSON.parse(this.base_[clave]));
    bitacora_('', '', usuario.login, 'parametro', clave + ' restablecido al valor por omisión');
    return true;
  },
};
