/**
 * Sonidos por evento: el Admin define, para todas las estaciones, qué sonido (y si se dice en voz alta) tiene cada tipo
 * de alarma. Se guarda en la tabla `parametros` (id "cfg_sonidos_evento") como una lista ordenada: la primera regla que
 * coincide gana. Cada equipo conserva solo su volumen y el encendido/apagado; lo que no coincide con ninguna regla suena
 * con el sonido normal o de crítica configurado en ese equipo.
 */
const SonidosService = {
  CLAVE: 'cfg_sonidos_evento',
  /** Mismos nombres que el catálogo de sonidos del navegador (aviso.SONIDOS en ui/App.html). */
  SONIDOS: ['dingdong', 'urgente', 'campana', 'doble', 'triple', 'sirena', 'telefono', 'suave', 'alarma', 'ascendente', 'descendente', 'radar'],
  REPETIR: [0, 15, 30, 60, 120],
  MAX_REGLAS: 20,
  PREDETERMINADO: [
    { id: 'accidente', nombre: 'Accidente', coincide: 'Accidente / Colisión', sonido: 'sirena', repetir_seg: 15, voz: true, activo: true },
  ],

  /** Reglas vigentes (las guardadas o, si nunca se guardaron, las predeterminadas). */
  listar: function () {
    const v = Parametros.get(this.CLAVE);
    if (!v) return this.PREDETERMINADO.map((r) => Object.assign({}, r));
    try { const l = JSON.parse(v); return Array.isArray(l) ? l : []; } catch (e) { return []; }
  },

  /** Para la pantalla del Admin: reglas, sonidos válidos y sugerencias de texto (categorías y tipos que ya existen). */
  admin: function () {
    const sugerencias = {};
    Object.keys(CONFIG.CATEGORIAS || {}).forEach((c) => { sugerencias[c] = true; });
    (CONFIG.SAMSARA && CONFIG.SAMSARA.MAPEO_ETIQUETAS || []).forEach((m) => { if (m.categoria) sugerencias[m.categoria] = true; if (m.tipo) sugerencias[m.tipo] = true; });
    DB.table('tipos_incidencia').where((t) => t.activo !== false).forEach((t) => { if (t.nombre) sugerencias[t.nombre] = true; });
    return { reglas: this.listar(), sonidos: this.SONIDOS, repetir: this.REPETIR, sugerencias: Object.keys(sugerencias).sort(), guardado: !!Parametros.get(this.CLAVE) };
  },

  guardar: function (lista, usuario) {
    if (!Array.isArray(lista)) throw new Error('Lista inválida.');
    if (lista.length > this.MAX_REGLAS) throw new Error('Máximo ' + this.MAX_REGLAS + ' reglas.');
    const ids = {};
    const limpias = lista.map((r, i) => {
      const nombre = String(r.nombre || '').trim();
      const coincide = String(r.coincide || '').trim();
      if (!nombre || nombre.length > 40) throw new Error('Regla ' + (i + 1) + ': el nombre debe tener de 1 a 40 caracteres.');
      if (!coincide || coincide.length > 80) throw new Error('Regla "' + nombre + '": escribe el texto que debe coincidir (1 a 80 caracteres).');
      if (this.SONIDOS.indexOf(r.sonido) === -1) throw new Error('Regla "' + nombre + '": sonido inválido.');
      const rep = Number(r.repetir_seg) || 0;
      if (this.REPETIR.indexOf(rep) === -1) throw new Error('Regla "' + nombre + '": repetición inválida.');
      let id = CatalogoService.clave(nombre).replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase() || ('regla_' + (i + 1));
      while (ids[id]) id += '_';
      ids[id] = true;
      return { id: id, nombre: nombre, coincide: coincide, sonido: r.sonido, repetir_seg: rep, voz: r.voz === true, activo: r.activo !== false };
    });
    Parametros.set(this.CLAVE, JSON.stringify(limpias));
    bitacora_('', '', usuario.login, 'parametro', 'Sonidos por evento: ' + limpias.map((r) => r.nombre + (r.activo ? '' : ' (inactiva)') + '=' + r.sonido + (r.voz ? '+voz' : '')).join(', '));
    return this.listar();
  },
};
