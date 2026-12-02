/**
 * Turnos 24/7. Los monitoristas rotan: al iniciar eligen su HORARIO del día (3 de 8 h o 2 de 12 h) y su estación.
 * El retardo y el cierre automático se miden contra el horario elegido.
 * Al entregar, las alarmas "en_atencion" del monitorista regresan a la cola de su estación.
 * turnoDeHora() sigue siendo el turno de 8 h "de reloj" (hora del ticket, filtros por hora).
 */
const TurnoService = {
  /** Horarios que puede elegir el monitorista: [{ id, nombre, inicio (hora 0–23), horas }]. */
  horariosDef: function () {
    const ocho = CONFIG.TURNOS.map((t) => ({ id: t.id, nombre: t.nombre, inicio: t.inicio, horas: ((t.fin - t.inicio + 24) % 24) || 24 }));
    const d = CONFIG.TURNOS_12H;
    return ocho.concat([
      { id: 'diurno12', nombre: 'Diurno 12 h', inicio: Number(d.DIURNO), horas: 12 },
      { id: 'nocturno12', nombre: 'Nocturno 12 h', inicio: Number(d.NOCTURNO), horas: 12 },
    ]);
  },
  nombreHorario: function (id) {
    const h = this.horariosDef().find((x) => x.id === id);
    return h ? h.nombre : (id || '');
  },
  /** ¿La hora de `fecha` cae dentro del horario `id`? (filtros de Desempeño) */
  enHorario: function (fecha, id) {
    const h = this.horariosDef().find((x) => x.id === id);
    if (!h) return true;
    const hr = new Date(fecha).getHours();
    return ((hr - h.inicio + 24) % 24) < h.horas;
  },
  /** La ocurrencia de un horario que ya empezó (o empieza dentro de la entrada anticipada) y no ha terminado: { inicio, fin } | null. */
  ocurrencia_: function (h, ahora) {
    const anticipada = CONFIG.TURNO_ENTRADA_ANTICIPADA_MIN * 60000;
    for (let delta = -1; delta <= 1; delta++) {
      const ini = new Date(ahora); ini.setHours(h.inicio, 0, 0, 0); ini.setDate(ini.getDate() + delta);
      const fin = new Date(ini.getTime() + h.horas * 3600000);
      if (ahora.getTime() >= ini.getTime() - anticipada && ahora.getTime() < fin.getTime() - 30 * 60000) return { inicio: ini, fin: fin };
    }
    return null;
  },
  /** Próximo inicio de un horario (para mostrar "Empieza a las …"). */
  proximoInicio_: function (h, ahora) {
    const ini = new Date(ahora); ini.setHours(h.inicio, 0, 0, 0);
    if (ini.getTime() <= ahora.getTime()) ini.setDate(ini.getDate() + 1);
    return ini;
  },
  /**
   * Horarios para la pantalla de inicio de turno: [{ id, nombre, horas, inicio, fin, disponible, sugerido }].
   * Sugerido: el último horario que usó (si está disponible) o el turno de 8 h que corresponde a la hora.
   */
  horarios: function (ahora, preferido) {
    ahora = ahora || new Date();
    const lista = this.horariosDef().map((h) => {
      const o = this.ocurrencia_(h, ahora);
      const ini = o ? o.inicio : this.proximoInicio_(h, ahora);
      return { id: h.id, nombre: h.nombre, horas: h.horas, inicio: ini, fin: new Date(ini.getTime() + h.horas * 3600000), disponible: !!o, sugerido: false };
    });
    let sug = lista.find((x) => x.id === preferido && x.disponible);
    if (!sug) {
      let prog = this.turnoDeHora(ahora);
      const siguiente = this.turnoDeHora(new Date(ahora.getTime() + 30 * 60000));
      if (siguiente.id !== prog.id) prog = siguiente;
      sug = lista.find((x) => x.id === prog.id && x.disponible) || lista.find((x) => x.disponible);
    }
    if (sug) sug.sugerido = true;
    return lista;
  },
  /** Último horario que eligió el usuario (para sugerirlo). */
  ultimoHorario: function (usuarioId) {
    const t = DB.table('turnos').where((x) => x.usuario_id === usuarioId && x.inicio_en)
      .sort((a, b) => new Date(b.inicio_en) - new Date(a.inicio_en))[0];
    return t ? t.turno : '';
  },

  /** Turno programado que corresponde a una fecha/hora: { id, nombre, inicio: Date, fin: Date }. */
  turnoDeHora: function (fecha) {
    const d = new Date(fecha || new Date());
    const h = d.getHours();
    const t = CONFIG.TURNOS.find((x) => (x.inicio < x.fin ? h >= x.inicio && h < x.fin : h >= x.inicio || h < x.fin));
    const inicio = new Date(d); inicio.setMinutes(0, 0, 0); inicio.setHours(t.inicio);
    if (t.inicio > t.fin && h < t.fin) inicio.setDate(inicio.getDate() - 1); // nocturno después de medianoche
    const fin = new Date(inicio.getTime() + ((t.fin - t.inicio + 24) % 24) * 3600000);
    return { id: t.id, nombre: t.nombre, inicio: inicio, fin: fin };
  },

  activoDe: function (usuarioId) {
    return DB.table('turnos').where((t) => t.usuario_id === usuarioId && t.estatus === 'activo')[0] || null;
  },

  /** horarioId: el horario que elige el monitorista (sin él, se usa el sugerido). */
  iniciar: function (usuario, estacionId, horarioId) {
    if (!estacionId) throw new Error('Selecciona la estación que vas a cubrir.');
    const est = DB.table('estaciones').find(estacionId);
    if (!est || est.activa === false) throw new Error('Estación inválida.');
    if (this.activoDe(usuario.id)) throw new Error('Ya tienes un turno activo.');
    const ahora = new Date();
    const lista = this.horarios(ahora, this.ultimoHorario(usuario.id));
    const h = horarioId ? lista.find((x) => x.id === horarioId) : lista.find((x) => x.sugerido);
    if (!h) throw new Error('Selecciona tu horario.');
    if (!h.disponible) throw new Error('El horario ' + h.nombre + ' aún no empieza (empieza a las ' + Utilities.formatDate(h.inicio, CONFIG_TZ_(), 'HH:mm') + ').');
    const retardo = Math.max(0, Math.round((ahora - h.inicio) / 60000));
    const t = DB.table('turnos').insert({
      usuario: usuario.login, usuario_id: usuario.id, turno: h.id, estacion_id: estacionId,
      programado_inicio: h.inicio, programado_fin: h.fin, horas: h.horas, inicio_en: ahora, retardo_min: retardo, estatus: 'activo',
    });
    DB.table('usuarios').update(usuario.id, { estacion_id: estacionId }); // se sugiere la próxima vez
    bitacora_('', '', usuario.login, 'inicio_turno', h.nombre + ' · ' + est.nombre + (retardo > CONFIG.TURNO_TOLERANCIA_RETARDO_MIN ? ' · retardo ' + retardo + ' min' : ''));
    return t;
  },

  /** Entrega de turno. quien = login de quien cierra (el propio usuario, un supervisor o 'sistema'). */
  entregar: function (turnoId, nota, quien) {
    if (!nota || String(nota).trim().length < 10) throw new Error('Escribe la nota de relevo (mínimo 10 caracteres).');
    const t = DB.table('turnos').find(turnoId);
    if (!t || t.estatus !== 'activo') throw new Error('El turno ya fue entregado.');

    const abiertas = DB.table('alarmas').where((a) => a.estatus === 'en_atencion' && a.asignado_a === t.usuario);
    abiertas.forEach((a) => {
      const r = DB.table('alarmas').updateIf(a.id, (x) => x.estatus === 'en_atencion' && x.asignado_a === t.usuario, {
        estatus: 'nueva', asignado_a: '', tomada_en: '', notas: [a.notas, 'Relevo (' + t.usuario + '): ' + nota].filter(Boolean).join('\n'),
      });
      if (r) bitacora_(a.id, '', quien, 'devuelta_por_entrega', nota);
    });
    const tickets = DB.table('tickets').where((x) => x.monitorista === t.usuario && x.estatus !== 'cerrado').length;
    const cerrado = DB.table('turnos').updateIf(turnoId, (x) => x.estatus === 'activo', {
      fin_en: new Date(), estatus: 'entregado', nota_entrega: nota, alarmas_devueltas: abiertas.length,
      tickets_abiertos: tickets, cerrado_por: quien,
    });
    bitacora_('', '', quien, 'entrega_turno', t.usuario + ': ' + nota + ' (' + abiertas.length + ' alarmas devueltas, ' + tickets + ' tickets abiertos)');
    return cerrado;
  },

  /** Supervisión: quién está en turno ahora y entregas recientes. */
  panel: function () {
    const usuarios = {};
    DB.table('usuarios').all().forEach((u) => { usuarios[u.id] = u; });
    const enAtencion = {}, vencidas = {}, ahora = Date.now();
    DB.table('alarmas').where((a) => a.estatus === 'en_atencion').forEach((a) => {
      enAtencion[a.asignado_a] = (enAtencion[a.asignado_a] || 0) + 1;
      if (TableroService.vencida_(a, ahora)) vencidas[a.asignado_a] = (vencidas[a.asignado_a] || 0) + 1;
    });
    const todos = DB.table('turnos').all();
    const resultados = this.resultados_(todos.filter((t) => t.estatus === 'activo'));
    const activos = todos.filter((t) => t.estatus === 'activo').map((t) => Object.assign({}, t, {
      nombre: (usuarios[t.usuario_id] || {}).nombre || t.usuario, alarmas_en_atencion: enAtencion[t.usuario] || 0, vencidas: vencidas[t.usuario] || 0,
      turno_nombre: this.nombreHorario(t.turno), tickets: resultados[t.id].tickets, descartadas: resultados[t.id].descartadas,
    }));
    const hace24 = Date.now() - 24 * 3600000;
    const entregas = todos.filter((t) => t.estatus === 'entregado' && new Date(t.fin_en).getTime() > hace24)
      .map((t) => Object.assign({}, t, { nombre: (usuarios[t.usuario_id] || {}).nombre || t.usuario, turno_nombre: this.nombreHorario(t.turno) }))
      .sort((a, b) => new Date(b.fin_en) - new Date(a.fin_en));
    return { actual: this.turnoDeHora(new Date()), activos: activos, entregas: entregas };
  },

  // ---------- Historial (supervisión) ----------
  /** Lo que hizo cada turno: tickets que generó, alarmas que descartó y que se escalaron mientras las atendía. */
  resultados_: function (turnos, conCasos) {
    const out = {};
    if (!turnos.length) return out;
    const desde = Math.min.apply(null, turnos.map((t) => new Date(t.inicio_en).getTime()));
    const tickets = DB.table('tickets').where((t) => new Date(t.creado_en).getTime() >= desde);
    const alarmas = DB.table('alarmas').where((a) => (a.cerrada_en && new Date(a.cerrada_en).getTime() >= desde) || (a.escalada_en && new Date(a.escalada_en).getTime() >= desde));
    const dentro = (t, f) => { const x = new Date(f).getTime(); return !!f && x >= new Date(t.inicio_en).getTime() && x <= (t.fin_en ? new Date(t.fin_en).getTime() : Date.now()); };
    turnos.forEach((t) => {
      const login = String(t.usuario).toLowerCase(), mio = (x) => String(x || '').toLowerCase() === login;
      const tk = tickets.filter((x) => mio(x.monitorista) && dentro(t, x.creado_en));
      const desc = alarmas.filter((a) => mio(a.asignado_a) && a.estatus === 'descartada' && dentro(t, a.cerrada_en));
      const esc = alarmas.filter((a) => mio(a.asignado_a) && dentro(t, a.escalada_en));
      out[t.id] = { tickets: tk.length, descartadas: desc.length, escaladas: esc.length };
      if (conCasos) out[t.id].casos = { tickets: tk, descartadas: desc, escaladas: esc };
    });
    return out;
  },
  /** filtros = { desde, hasta, estacion, turno (horario), usuario }. Máximo AnaliticaService.MAX_DIAS. */
  historial: function (filtros) {
    filtros = filtros || {};
    const d = new Date(filtros.desde), h = new Date(filtros.hasta);
    if (isNaN(d.getTime()) || isNaN(h.getTime()) || h < d) throw new Error('Elige un periodo válido.');
    if (h - d > AnaliticaService.MAX_DIAS * 864e5 + 60000) throw new Error('El periodo máximo es de ' + AnaliticaService.MAX_DIAS + ' días.');
    const usuarios = {}, estaciones = {};
    DB.table('usuarios').all().forEach((u) => { usuarios[u.id] = u; });
    DB.table('estaciones').all().forEach((e) => { estaciones[e.id] = e.nombre; });
    const u = String(filtros.usuario || '').toLowerCase();
    const turnos = DB.table('turnos').where((t) => {
      const f = new Date(t.inicio_en).getTime();
      return f >= d.getTime() && f <= h.getTime() && (!filtros.estacion || t.estacion_id === filtros.estacion) && (!filtros.turno || t.turno === filtros.turno) && (!u || String(t.usuario).toLowerCase() === u);
    }).sort((a, b) => new Date(b.inicio_en) - new Date(a.inicio_en));
    const total = turnos.length, lista = turnos.slice(0, 500), r = this.resultados_(lista);
    return {
      total: total,
      turnos: lista.map((t) => ({ id: t.id, nombre: (usuarios[t.usuario_id] || {}).nombre || t.usuario, usuario: t.usuario, estacion: estaciones[t.estacion_id] || '', turno: this.nombreHorario(t.turno),
        inicio_en: t.inicio_en, fin_en: t.fin_en || '', activo: t.estatus === 'activo', retardo_min: Number(t.retardo_min) || 0, tickets: r[t.id].tickets, descartadas: r[t.id].descartadas,
        escaladas: r[t.id].escaladas, alarmas_devueltas: Number(t.alarmas_devueltas) || 0, tickets_abiertos: Number(t.tickets_abiertos) || 0, nota_entrega: t.nota_entrega || '', cerrado_por: t.cerrado_por || '' })),
    };
  },
  /** Casos de un turno: tickets, descartes, escaladas y, si sigue activo, lo que atiende ahora. */
  detalle: function (turnoId) {
    const t = DB.table('turnos').find(turnoId);
    if (!t) throw new Error('Turno no encontrado.');
    const r = this.resultados_([t], true)[t.id].casos;
    const fila = (a, tk, que) => ({ que: que, fecha: (tk && tk.creado_en) || a.cerrada_en || a.escalada_en || a.recibida_en, folio: tk ? tk.folio : '', ticket_id: tk ? tk.id : '',
      unidad: (tk && tk.unidad_id) || (a && a.unidad_id) || '', tipo: (tk && (tk.tipo_evento || tk.categoria)) || (a && (a.categoria || a.tipo_evento)) || '', resultado: a && a.resultado ? a.resultado : '' });
    const ahora = t.estatus === 'activo' ? DB.table('alarmas').where((a) => a.estatus === 'en_atencion' && String(a.asignado_a).toLowerCase() === String(t.usuario).toLowerCase()) : [];
    const casos = r.tickets.map((x) => fila(null, x, 'Ticket')).concat(r.descartadas.map((a) => fila(a, null, 'Descartada')), r.escaladas.map((a) => fila(a, null, 'Escalada')),
      ahora.map((a) => fila(a, null, 'En atención'))).sort((a, b) => new Date(b.fecha) - new Date(a.fecha));
    return { id: t.id, usuario: t.usuario, turno: this.nombreHorario(t.turno), inicio_en: t.inicio_en, fin_en: t.fin_en || '', nota_entrega: t.nota_entrega || '', casos: casos };
  },

  /** Job: cierra los turnos olvidados CONFIG.TURNO_CIERRE_DESPUES_FIN_H horas después del fin de su horario. */
  /** usuarioId (opcional): solo los turnos de esa persona (al iniciar sesión, sin esperar el ciclo automático). */
  cerrarVencidos: function (usuarioId) {
    const ahora = Date.now();
    const margen = CONFIG.TURNO_CIERRE_DESPUES_FIN_H * 3600000;
    const vencidos = DB.table('turnos').where((t) => {
      if (t.estatus !== 'activo' || (usuarioId && t.usuario_id !== usuarioId)) return false;
      if (t.programado_fin) return ahora > new Date(t.programado_fin).getTime() + margen;
      return ahora > new Date(t.inicio_en).getTime() + CONFIG.TURNO_CIERRE_AUTOMATICO_H * 3600000;   // turnos anteriores
    });
    vencidos.forEach((t) => this.entregar(t.id, 'Cierre automático: el turno ' + this.nombreHorario(t.turno) + ' terminó y no se entregó.', 'sistema'));
    return vencidos.length;
  },
};
