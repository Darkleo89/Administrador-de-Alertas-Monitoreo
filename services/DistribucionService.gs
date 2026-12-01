/**
 * Quién puede ver cada ticket y quién recibe el correo: contactos con etiquetas. Reglas en docs/etiquetas-y-envio.md
 *
 *   tipo de incidencia -> etiqueta (una sola)   etiqueta + circuito -> Ticket y correo | Solo ticket
 *   contacto -> renglones { circuitos, etiquetas, modo: regla | ticket | correo }   contacto -> usuario (opcional): puede ver sus tickets
 *
 * Un solo cálculo (resolverEtiqueta_) para el envío, la matriz "¿Quién recibe?", la prueba y la comparación.
 * Parámetro dist_modelo: 'listas' | 'etiquetas' (modelos anteriores) | 'departamentos' (DepartamentoService, cuando el Admin lo aplica).
 * dist_acceso = 'si' desde la primera activación: los roles de área solo ven lo de sus etiquetas. No se revierte al volver a listas.
 */
const DistribucionService = {
  P_MODELO: 'dist_modelo', P_ACCESO: 'dist_acceso',
  MODOS: ['correo', 'ticket'],
  MODOS_FILA: ['regla', 'ticket', 'correo'],
  ESPECIALES: { respaldo: 'Respaldo', seguridad_vial: 'Seguridad Vial' },
  /** Grupos de las listas anteriores -> etiquetas. DADIVA no se asigna: conserva su configuración hasta que el Admin decida. */
  GRUPOS_: [['Ocurrencias', 'OCURRENCIA'], ['Infracciones', 'INFRACCI'], ['Fallas', 'FALLA'], ['Incidencias', 'INCIDENCIA']],
  SIN_ETIQUETA_: ['DADIVA'],
  DIAS_NUEVO: 30, DIAS_MIS_TICKETS: 90,

  // ---------- Datos (se leen una vez por petición) ----------
  cache_: null,
  olvidar: function () { this.cache_ = null; PerfilService.modelo_ = null; },
  partes_: function (s) { return String(s || '').split(';').map((x) => x.trim()).filter(Boolean); },
  datos_: function () {
    if (!this.cache_) {
      const R = this.leer_();
      this.cache_ = this.armar_(R, R.separado);
    }
    return this.cache_;
  },
  /** Datos como están guardados. */
  leer_: function () {
    const porId = (l) => { const o = {}; l.forEach((x) => { o[x.id] = x; }); return o; };
    const P = porId(DB.table('parametros').all());
    const valor = (k) => (P[k] ? P[k].valor : null);
    const m = valor(this.P_MODELO), dep = m === DepartamentoService.MODELO;
    const anterior = (tabla) => (dep ? [] : DB.table(tabla).all());   // los departamentos no usan contactos ni etiquetas
    return {
      modelo: dep || m === 'etiquetas' ? m : 'listas', acceso: valor(this.P_ACCESO) === 'si', separado: !!valor(ContactoService.P_LISTOS),
      etiquetas: porId(anterior('etiquetas_tipo')), tipos: porId(CatalogoService.tipos(false)), conductas: porId(CatalogoService.tipos(false, 'seguridad_vial')), circuitos: porId(DB.table('circuitos').all()),
      usuarios: DB.table('usuarios').all(), contactos: anterior('contactos'), asignaciones: anterior('asignaciones'), reglasEnvio: anterior('reglas_envio'),
      correosBaja: DB.table('correos_baja').all().map((x) => this.correo_({ email: x.correo })),
    };
  },
  /** Contacto al que pertenece un renglón. Los anteriores tienen usuario_id, que es el mismo id. */
  dueno_: function (a) { return a.contacto_id || a.usuario_id; },
  /** separado = false: todavía no se pasan los datos, así que cada usuario cuenta como su propio contacto. */
  armar_: function (R, separado) {
    if (R.modelo === DepartamentoService.MODELO) separado = true;
    const D = {
      R: R, separado: separado, modelo: R.modelo, acceso: R.acceso, etiquetas: R.etiquetas, tipos: R.tipos, conductas: R.conductas || {}, circuitos: R.circuitos,
      listaUsuarios: R.usuarios, asignaciones: R.asignaciones, usuarioDe: {}, vinculo: {}, reglas: {}, filas: {}, especial: { respaldo: {}, seguridad_vial: {} },
      contactos: separado ? R.contactos : R.usuarios.map((u) => ({ id: u.id, nombre: u.nombre || u.usuario, email: u.email, puesto: u.puesto, usuario_id: u.id, activo: u.activo })),
    };
    R.usuarios.forEach((u) => { D.usuarioDe[u.id] = u; });
    D.contactos.forEach((c) => { if (c.usuario_id && D.usuarioDe[c.usuario_id]) D.vinculo[c.usuario_id] = c; });
    R.reglasEnvio.forEach((r) => { D.reglas[r.etiqueta_id + '|' + r.circuito_id] = r.modo; });
    R.asignaciones.forEach((a) => {
      const id = this.dueno_(a);
      if (a.especial) { if (D.especial[a.especial]) D.especial[a.especial][id] = true; return; }
      (D.filas[id] = D.filas[id] || []).push({ id: a.id, circuitos: this.partes_(a.circuitos), etiquetas: this.partes_(a.etiquetas), modo: a.modo || 'regla' });
    });
    return D;
  },
  modelo: function () { return this.datos_().modelo; },
  /** Listas con departamentos (solo con ese modelo). null = modelo anterior. */
  dep_: function (D) {
    if (D.modelo !== DepartamentoService.MODELO) return null;
    if (!D.dep) D.dep = DepartamentoService.leer_(D.listaUsuarios);
    return D.dep;
  },
  /** Contactos, etiquetas y reglas no se pueden cambiar después de aplicar los departamentos. */
  exigirAnterior: function () {
    this.olvidar();
    if (this.modelo() === DepartamentoService.MODELO) throw new Error('Esta opción ya no se usa. Quién recibe los tickets se configura en Listas y cobertura.');
  },
  normales_: function (D) {
    return Object.keys(D.etiquetas).map((k) => D.etiquetas[k]).filter((e) => e.activa !== false).sort((a, b) => Number(a.orden || 0) - Number(b.orden || 0));
  },
  etiquetaDe_: function (D, tipoId) {
    const t = D.tipos[tipoId], e = t && D.etiquetas[t.etiqueta_id];
    return e && e.activa !== false ? e : null;
  },
  coincide_: function (f, etiquetaId, circuitoId) {
    return (f.circuitos[0] === '*' || f.circuitos.indexOf(String(circuitoId)) !== -1) && (f.etiquetas[0] === '*' || f.etiquetas.indexOf(String(etiquetaId)) !== -1);
  },
  /** Puede entrar al sistema (no es "solo correo"). */
  puedeEntrar: function (u) { return u.activo !== false && u.acceso !== false && !!u.password_hash; },
  correo_: function (u) { return String(u.email || '').trim().toLowerCase(); },
  /** El contacto tiene un usuario que puede entrar. */
  accede_: function (D, c) { const u = c.usuario_id ? D.usuarioDe[c.usuario_id] : null; return !!u && this.puedeEntrar(u); },
  /**
   * Correos de bajas. Si el correo es de algún contacto, deciden los contactos (basta uno activo para que reciba);
   * si no, deciden los usuarios. Así, dar de baja un contacto funciona aunque su usuario siga activo.
   */
  bajas_: function (datos) {
    const D = datos || this.datos_();
    if (!D.bajas) {
      D.bajas = {};
      D.R.correosBaja.forEach((c) => { D.bajas[c] = true; });
      if (D.modelo === DepartamentoService.MODELO) return D.bajas;
      const activo = {};
      const anotar = (l) => {
        const suyos = {};
        l.forEach((x) => { const c = this.correo_(x); if (c && activo[c] === undefined) suyos[c] = suyos[c] === true || x.activo !== false; });
        Object.keys(suyos).forEach((c) => { activo[c] = suyos[c]; });
      };
      anotar(D.contactos);
      anotar(D.listaUsuarios.filter((u) => !esSoloContacto_(u) && !D.vinculo[u.id]));
      Object.keys(activo).forEach((c) => { if (!activo[c]) D.bajas[c] = true; });
    }
    return D.bajas;
  },
  /** Ningún correo de tickets llega a quien está de baja, aunque siga en una lista o ya haya recibido el ticket. */
  vigentes: function (correos) {
    const b = this.bajas_();
    return correos.filter((c) => !b[String(c).trim().toLowerCase()]);
  },

  // ---------- Acceso ----------
  /** Contacto activo vinculado con el usuario: sus etiquetas definen lo que puede ver. */
  contacto_: function (D, usuarioId) { const c = D.vinculo[usuarioId]; return c && c.activo !== false ? c : null; },
  /** Contacto vinculado, en cualquier estado. null mientras no se separen los datos. */
  vinculado: function (usuarioId) { const D = this.datos_(); return D.separado ? D.vinculo[usuarioId] || null : null; },
  /** ¿Hay un contacto activo, sin usuario, con ese correo? */
  contactoCon: function (email) {
    const D = this.datos_(), m = String(email).trim().toLowerCase();
    return D.separado && D.contactos.some((c) => c.activo !== false && !D.vinculo[c.usuario_id] && this.correo_(c) === m);
  },
  tieneEspecial: function (usuarioId, especial) {
    const D = this.datos_(), X = this.dep_(D);
    if (X) return especial === 'seguridad_vial' && DepartamentoService.veSV_(X, X.usuarioDe[usuarioId], D.conductas);
    const c = this.contacto_(D, usuarioId);
    return !!c && D.especial[especial][c.id] === true;
  },
  /** ¿Las etiquetas del usuario cubren este ticket? */
  cubre: function (usuario, t) {
    const D = this.datos_(), X = this.dep_(D);
    if (X) return DepartamentoService.ve_(X, X.usuarioDe[usuario.id], t);
    const c = this.contacto_(D, usuario.id);
    if (!c) return false;
    if (bandejaDe_(t) === 'seguridad_vial') return D.especial.seguridad_vial[c.id] === true;
    if (t.respaldo === true && D.modelo === 'etiquetas' && D.especial.respaldo[c.id]) return true;
    const e = this.etiquetaDe_(D, t.tipo_id);
    return !!e && !!t.circuito_id && (D.filas[c.id] || []).some((f) => this.coincide_(f, e.id, t.circuito_id));
  },
  /** Consulta y roles de área. Seguridad Vial siempre requiere su etiqueta. Una alarma solo se ve si ya tiene un ticket visible. */
  puedeVer: function (usuario, item) {
    const sv = bandejaDe_(item) === 'seguridad_vial';
    if (sv && !this.tieneEspecial(usuario.id, 'seguridad_vial')) return false;
    const D = this.datos_();
    if (usuario.rol !== 'Consulta' && !D.acceso && D.modelo !== DepartamentoService.MODELO) return true;   // áreas: como antes, hasta la primera activación
    const t = item.folio ? item : item.ticket_id ? DB.table('tickets').find(item.ticket_id) : null;
    return !!t && this.cubre(usuario, t);
  },

  // ---------- A quién le llega ----------
  respaldos_: function (D) { return D.contactos.filter((c) => c.activo !== false && D.especial.respaldo[c.id]); },
  /**
   * q = { circuito_id, urgente, base }. base fija el modo (el de un ticket ya creado); sin base se usa la regla.
   * Devuelve { modo, regla, correos, personas: [{ id, nombre, email, modo, acceso, motivo, respaldo }], respaldo }.
   */
  resolverEtiqueta_: function (D, etiqueta, q) {
    const exc = D.reglas[etiqueta.id + '|' + q.circuito_id];
    const regla = exc || etiqueta.modo || 'correo';
    const modo = q.base || (q.urgente ? 'correo' : regla);
    const urgente = !!q.urgente && modo === 'correo';
    const porQue = urgente ? 'Urgente: siempre por correo' : q.base ? 'Modo del ticket' : exc ? 'Excepción del circuito' : 'Regla general';
    const personas = {};
    D.contactos.filter((c) => c.activo !== false).forEach((c) => {
      const filas = (D.filas[c.id] || []).filter((f) => this.coincide_(f, etiqueta.id, q.circuito_id));
      if (!filas.length) return;
      const correo = urgente || filas.some((f) => (f.modo === 'regla' ? modo : f.modo) === 'correo');
      const propia = !urgente && filas.some((f) => f.modo !== 'regla' && (f.modo === 'correo') === correo) && !filas.some((f) => f.modo === 'regla' && (modo === 'correo') === correo);
      personas[c.id] = this.persona_(D, c, correo ? 'correo' : 'ticket', propia ? 'Excepción del contacto' : porQue, false);
    });
    const lista = () => Object.keys(personas).map((k) => personas[k]);
    // Si nadie puede recibirlo por el medio del ticket, se agrega a Respaldo
    const falta = modo === 'correo' ? !lista().some((p) => p.modo === 'correo' && p.email) : !lista().some((p) => p.acceso);
    if (falta) {
      this.respaldos_(D).forEach((c) => {
        const previo = personas[c.id];
        personas[c.id] = this.persona_(D, c, modo === 'correo' || (previo && previo.modo === 'correo') ? 'correo' : 'ticket', 'Respaldo: nadie más puede recibirlo', true);
      });
    }
    return this.resultado_(modo, regla, lista(), falta);
  },
  persona_: function (D, c, modo, motivo, respaldo) {
    return { id: c.id, nombre: c.nombre || c.email || '?', email: this.correo_(c), modo: modo, acceso: this.accede_(D, c), motivo: motivo, respaldo: respaldo };
  },
  resultado_: function (modo, regla, personas, respaldo) {
    const correos = [];
    personas.forEach((p) => { if (p.modo === 'correo' && p.email && correos.indexOf(p.email) === -1) correos.push(p.email); });
    return { modo: modo, regla: regla, correos: correos, respaldo: respaldo, personas: personas.sort((a, b) => String(a.nombre).localeCompare(String(b.nombre))) };
  },

  urgente: function (tipoId, zona) {
    const t = this.datos_().tipos[tipoId];
    return zona === 'amenaza_inmediata' || !!(t && t.escalamiento_inmediato === true);
  },
  /**
   * Destino de un ticket de Monitoreo. q = { tipo_id, circuito_id, zona_riesgo, base }. Sin correos, queda como solo ticket.
   * Con el modelo de listas, o si el tipo no tiene etiqueta, se usan las listas y siempre es por correo (salvo base = 'ticket').
   */
  destino: function (q) {
    const D = this.datos_(), X = this.dep_(D);
    if (X) return DepartamentoService.destino_(X, q, (l) => this.vigentes(l));
    const e = D.modelo === 'etiquetas' ? this.etiquetaDe_(D, q.tipo_id) : null;
    if (!e) {
      const l = CatalogoService.destinatarios(q.circuito_id, q.tipo_id);
      return this.porCorreos_(q, l.correos, l.listas, l.respaldo && l.correos.length > 0);
    }
    const r = this.resolverEtiqueta_(D, e, { circuito_id: q.circuito_id, urgente: this.urgente(q.tipo_id, q.zona_riesgo), base: q.base });
    return Object.assign(r, { listas: ['Etiqueta: ' + e.nombre] });
  },
  /** Con correos se envía; sin correos, queda como solo ticket. q.base fija el modo de un ticket ya creado. */
  porCorreos_: function (q, correos, listas, respaldo) {
    const regla = correos.length ? 'correo' : 'ticket', modo = q.base || regla;
    return { modo: modo, regla: regla, correos: modo === 'correo' ? correos : [], listas: listas, respaldo: respaldo === true, personas: [], ven: 0 };
  },
  /**
   * Destino de un reporte de Seguridad Vial. Con departamentos usa las mismas reglas que Monitoreo. q = { tipo_id (conducta), circuito_id, base }.
   * Antes de aplicarlos: la etiqueta Seguridad Vial o, con listas, las de esa conducta y circuito; si no tienen correos, la lista general anterior.
   */
  destinoSV: function (q) {
    q = q || {};
    const D = this.datos_(), X = this.dep_(D);
    if (X) return DepartamentoService.destino_(X, q, (l) => this.vigentes(l));
    if (D.modelo === 'etiquetas') return this.porCorreos_(q, this.correosEspecial_(D, 'seguridad_vial'), ['Etiqueta: Seguridad Vial']);
    const propias = q.tipo_id && q.circuito_id ? CatalogoService.deListas_(CatalogoService.listasPara(q.circuito_id, q.tipo_id), null) : { correos: [], listas: [] };
    if (propias.correos.length) return this.porCorreos_(q, propias.correos, propias.listas);
    const l = DB.table('listas_distribucion').where((x) => x.es_seguridad_vial === true)[0];
    return this.porCorreos_(q, l ? this.vigentes(CatalogoService.correos_(l)) : [], l ? [l.nombre] : []);
  },
  correosEspecial_: function (D, especial) {
    const out = [];
    D.contactos.filter((c) => c.activo !== false && D.especial[especial][c.id]).forEach((c) => { const m = this.correo_(c); if (m && out.indexOf(m) === -1) out.push(m); });
    return out;
  },

  /** Destinatarios y permisos completos, para comprobar que nada cambia al separar los contactos. */
  foto_: function (D) {
    const orden = (l) => l.map((x) => JSON.stringify(x)).sort();
    const out = [];
    Object.keys(D.circuitos).sort().forEach((c) => this.normales_(D).forEach((e) => [{}, { base: 'correo' }, { base: 'ticket' }, { urgente: true }].forEach((q, i) => {
      const r = this.resolverEtiqueta_(D, e, Object.assign({ circuito_id: c }, q));
      out.push([c, e.id, i, r.modo, r.respaldo, r.correos.slice().sort(), orden(r.personas.map((p) => [p.id, p.modo, p.email, p.acceso]))]);
    })));
    const permisos = D.listaUsuarios.filter((u) => !esSoloContacto_(u)).map((u) => {
      const c = D.vinculo[u.id];
      const filas = (c && D.filas[c.id]) || [], resp = !!c && !!D.especial.respaldo[c.id], sv = !!c && !!D.especial.seguridad_vial[c.id];
      return [u.id, !!this.contacto_(D, u.id) && (filas.length > 0 || resp || sv), resp, sv, orden(filas.map((f) => [f.circuitos, f.etiquetas, f.modo]))];
    });
    return JSON.stringify([out, this.correosEspecial_(D, 'respaldo').sort(), this.correosEspecial_(D, 'seguridad_vial').sort(),
      this.respaldoValido_(D, ''), orden(permisos), Object.keys(this.bajas_(D)).sort()]);
  },

  /** Para el formulario del ticket: { etiquetas: {tipo: etiqueta}, destinos: {circuito|etiqueta: {...}} } o null con listas. */
  paraFormulario: function () {
    const D = this.datos_(), X = this.dep_(D);
    if (X) {
      const activos = (m) => Object.keys(m).filter((k) => m[k].activo !== false);
      const d = { departamentos: true, destinos: {} }, vig = (l) => this.vigentes(l);
      activos(D.circuitos).forEach((c) => activos(D.tipos).concat(activos(D.conductas)).forEach((t) => {
        const r = DepartamentoService.destino_(X, { circuito_id: c, tipo_id: t }, vig);
        d.destinos[c + '|' + t] = { modo: r.modo, correos: r.correos.length, ven: r.ven, listas: r.listas.length };
      }));
      return d;
    }
    if (D.modelo !== 'etiquetas') return null;
    const out = { etiquetas: {}, destinos: {} };
    Object.keys(D.tipos).forEach((id) => { const e = this.etiquetaDe_(D, id); if (e) out.etiquetas[id] = { id: e.id, nombre: e.nombre }; });
    Object.keys(D.circuitos).filter((c) => D.circuitos[c].activo !== false).forEach((c) => this.normales_(D).forEach((e) => {
      const r = this.resolverEtiqueta_(D, e, { circuito_id: c });
      out.destinos[c + '|' + e.id] = {
        modo: r.modo, correos: r.correos.length, ven: r.personas.filter((p) => p.acceso).length, respaldo: r.respaldo,
        si_envia: r.modo === 'correo' ? r.correos.length : this.resolverEtiqueta_(D, e, { circuito_id: c, base: 'correo' }).correos.length,
        urgente: this.resolverEtiqueta_(D, e, { circuito_id: c, urgente: true }).correos.length,
      };
    }));
    return out;
  },

  // ---------- Configuración (solo Admin) ----------
  log_: function (usuario, nota) { bitacora_('', '', usuario.login, 'distribucion', String(nota).slice(0, 5000)); this.olvidar(); },
  nombres_: function (ids, mapa) { return ids[0] === '*' ? 'Todos' : ids.map((i) => (mapa[i] || {}).nombre || '?').join(', '); },

  admin: function () {
    this.olvidar();
    const D = this.datos_();
    const ets = this.normales_(D);
    const nTipos = {};
    Object.keys(D.tipos).forEach((k) => { const e = D.tipos[k].etiqueta_id; if (e) nTipos[e] = (nTipos[e] || 0) + 1; });
    const circs = Object.keys(D.circuitos).map((k) => D.circuitos[k]).filter((c) => c.activo !== false).sort((a, b) => String(a.nombre).localeCompare(String(b.nombre)));
    const celdas = {};
    circs.forEach((c) => {
      celdas[c.id] = {};
      ets.forEach((e) => {
        const r = this.resolverEtiqueta_(D, e, { circuito_id: c.id });
        celdas[c.id][e.id] = {
          modo: r.modo, excepcion: !!D.reglas[e.id + '|' + c.id], correos: r.correos.length, ven: r.personas.filter((p) => p.acceso).length, respaldo: r.respaldo,
          sin_aviso: r.personas.filter((p) => !p.acceso && !(p.modo === 'correo' && p.email)).length,
        };
      });
    });
    const conEtiqueta = {};
    Object.keys(D.filas).concat(Object.keys(D.especial.respaldo), Object.keys(D.especial.seguridad_vial)).forEach((id) => { conEtiqueta[id] = true; });
    return {
      modelo: D.modelo, activado_antes: D.acceso, preparado: Object.keys(conEtiqueta).length > 0,
      etiquetas: ets.map((e) => ({ id: e.id, nombre: e.nombre, modo: e.modo || 'correo', tipos: nTipos[e.id] || 0 })),
      tipos: Object.keys(D.tipos).map((k) => D.tipos[k]).sort((a, b) => Number(a.orden || 0) - Number(b.orden || 0))
        .map((t) => ({ id: t.id, nombre: t.nombre, etiqueta_id: (this.etiquetaDe_(D, t.id) || {}).id || '', activo: t.activo !== false, inmediato: t.escalamiento_inmediato === true })),
      circuitos: circs.map((c) => ({ id: c.id, nombre: c.nombre })), celdas: celdas,
      contactos_listos: D.separado, contactos: D.contactos.filter((c) => c.activo !== false && conEtiqueta[c.id]).length,
      respaldo_ok: this.respaldoValido_(D, ''),
    };
  },

  exigirEtiqueta_: function (D, id) {
    const e = D.etiquetas[id];
    if (!e || e.activa === false) throw new Error('Etiqueta no encontrada.');
    return e;
  },
  exigirModo_: function (m) { if (this.MODOS.indexOf(m) === -1) throw new Error('Elige "Ticket y correo" o "Solo ticket".'); return m; },

  /** datos = { id?, nombre, modo, copiar_de? }. copiar_de: la etiqueta nueva empieza con sus contactos y excepciones por circuito. */
  guardarEtiqueta: function (datos, usuario) {
    this.exigirAnterior();
    const D = this.datos_();
    const repo = DB.table('etiquetas_tipo');
    const nombre = String(datos.nombre || '').trim().replace(/\s+/g, ' ');
    if (nombre.length < 2 || nombre.length > 40) throw new Error('El nombre de la etiqueta debe tener de 2 a 40 caracteres.');
    const K = (s) => CatalogoService.clave(s);
    if (['respaldo', 'seguridad_vial'].some((k) => K(this.ESPECIALES[k]) === K(nombre))) throw new Error('Ese nombre está reservado para una etiqueta especial.');
    if (this.normales_(D).some((e) => e.id !== datos.id && K(e.nombre) === K(nombre))) throw new Error('Ya existe una etiqueta con ese nombre.');
    const modo = this.exigirModo_(datos.modo);
    if (datos.id) {
      const e = this.exigirEtiqueta_(D, datos.id);
      const r = repo.update(e.id, { nombre: nombre, modo: modo, actualizado_en: new Date() });
      this.log_(usuario, 'Etiqueta ' + e.nombre + (e.nombre !== nombre ? ' → ' + nombre : '') + ': ' + this.textoModo_(e.modo) + (e.modo !== modo ? ' → ' + this.textoModo_(modo) : ''));
      return r;
    }
    const origen = datos.copiar_de ? this.exigirEtiqueta_(D, datos.copiar_de) : null;
    const r = repo.insert({ nombre: nombre, modo: modo, activa: true, orden: Object.keys(D.etiquetas).length + 1, actualizado_en: new Date() });
    if (origen) {
      const cambios = {};
      Object.keys(D.filas).forEach((u) => D.filas[u].forEach((f) => { if (f.etiquetas.indexOf(origen.id) !== -1) cambios[f.id] = { etiquetas: f.etiquetas.concat([r.id]).join(';') }; }));
      if (Object.keys(cambios).length) DB.table('asignaciones').updateMany(cambios);
      const reglas = DB.table('reglas_envio').where((x) => x.etiqueta_id === origen.id).map((x) => ({ etiqueta_id: r.id, circuito_id: x.circuito_id, modo: x.modo }));
      if (reglas.length) DB.table('reglas_envio').insertMany(reglas);
    }
    this.log_(usuario, 'Etiqueta nueva: ' + nombre + ' (' + this.textoModo_(modo) + ')' + (origen ? ', a partir de ' + origen.nombre : ''));
    return r;
  },
  textoModo_: function (m) { return m === 'ticket' ? 'Solo ticket' : m === 'correo' ? 'Ticket y correo' : 'Según la regla'; },

  /** Solo si ya no tiene tipos. Se quita de los renglones de los contactos; un renglón que se quede sin etiquetas se borra. */
  quitarEtiqueta: function (id, usuario) {
    this.exigirAnterior();
    const D = this.datos_();
    const e = this.exigirEtiqueta_(D, id);
    if (Object.keys(D.tipos).some((k) => D.tipos[k].etiqueta_id === e.id)) throw new Error('Primero mueve sus tipos de incidencia a otra etiqueta.');
    const cambios = {}, borrar = [];
    Object.keys(D.filas).forEach((u) => D.filas[u].forEach((f) => {
      if (f.etiquetas.indexOf(e.id) === -1) return;
      const quedan = f.etiquetas.filter((x) => x !== e.id);
      if (quedan.length) cambios[f.id] = { etiquetas: quedan.join(';') }; else borrar.push(f.id);
    }));
    DB.table('etiquetas_tipo').update(e.id, { activa: false, actualizado_en: new Date() });
    if (Object.keys(cambios).length) DB.table('asignaciones').updateMany(cambios);
    if (borrar.length) DB.table('asignaciones').removeMany(borrar);
    this.log_(usuario, 'Etiqueta eliminada: ' + e.nombre);
    return true;
  },

  /** Excepción de una etiqueta en un circuito. modo vacío = usar la regla general. */
  guardarRegla: function (etiquetaId, circuitoId, modo, usuario) {
    this.exigirAnterior();
    const D = this.datos_();
    const e = this.exigirEtiqueta_(D, etiquetaId);
    const c = D.circuitos[circuitoId];
    if (!c) throw new Error('Circuito no encontrado.');
    if (modo) this.exigirModo_(modo);
    const repo = DB.table('reglas_envio');
    const filas = repo.where((r) => r.etiqueta_id === e.id && r.circuito_id === c.id);
    if (!modo) { if (filas.length) repo.removeMany(filas.map((r) => r.id)); }
    else if (filas.length) repo.update(filas[0].id, { modo: modo });
    else repo.insert({ etiqueta_id: e.id, circuito_id: c.id, modo: modo });
    this.log_(usuario, e.nombre + ' en ' + c.nombre + ': ' + (modo ? this.textoModo_(modo) + ' (excepción)' : 'regla general'));
    return true;
  },

  asignarTipo: function (tipoId, etiquetaId, usuario) {
    this.exigirAnterior();
    const D = this.datos_();
    const t = D.tipos[tipoId];
    if (!t) throw new Error('Tipo no encontrado.');
    const e = this.exigirEtiqueta_(D, etiquetaId);
    const antes = this.etiquetaDe_(D, tipoId);
    DB.table('tipos_incidencia').update(t.id, { etiqueta_id: e.id });
    this.log_(usuario, 'Tipo ' + t.nombre + ': ' + (antes ? antes.nombre : 'sin etiqueta') + ' → ' + e.nombre);
    return true;
  },

  respaldoValido_: function (D, exceptoId) {
    return this.respaldos_(D).some((c) => c.id !== exceptoId && this.correo_(c) && this.accede_(D, c));
  },
  /**
   * Con las etiquetas activas, Respaldo siempre debe tener a alguien con correo y acceso.
   * cambio = cómo quedarían { usuario, contacto, asignaciones }. Se llama antes de guardar.
   */
  cuidarRespaldo: function (cambio) {
    this.olvidar();
    const D = this.datos_();
    if (D.modelo !== 'etiquetas' || !this.respaldoValido_(D, '')) return;
    const con = (l, x) => (!x ? l : l.filter((y) => y.id !== x.id).concat([x]));
    const R = Object.assign({}, D.R, { usuarios: con(D.R.usuarios, cambio.usuario), contactos: con(D.R.contactos, cambio.contacto), asignaciones: cambio.asignaciones || D.R.asignaciones });
    if (!this.respaldoValido_(this.armar_(R, D.separado), '')) throw new Error('Es la única persona de Respaldo con correo y acceso. Primero agrega a otra en Contactos de Alerta.');
  },
  /** El usuario tiene etiquetas que hoy aplican. */
  tieneEtiquetas: function (usuarioId) {
    const X = this.dep_(this.datos_());
    if (X) { const u = X.usuarioDe[usuarioId]; return !!DepartamentoService.deptoDe_(X, u) && this.partes_(u.circuitos).length > 0; }
    const c = this.contacto_(this.datos_(), usuarioId);
    return !!c && this.etiquetado(usuarioId).alguna;
  },
  /** Etiquetas de su contacto, aunque esté de baja (para los límites del Supervisor). */
  etiquetado: function (usuarioId) {
    if (this.dep_(this.datos_())) return { alguna: false, seguridad_vial: false };   // con departamentos no hay permisos por usuario
    const D = this.datos_(), c = D.vinculo[usuarioId];
    if (!c) return { alguna: false, seguridad_vial: false };
    const sv = D.especial.seguridad_vial[c.id] === true;
    return { alguna: !!(D.filas[c.id] || D.especial.respaldo[c.id] || sv), seguridad_vial: sv };
  },

  /** Quiénes dejarían de recibir correo si cambia el modo. No guarda nada. circuitoId vacío = regla general. */
  impacto: function (etiquetaId, circuitoId, modo) {
    this.exigirAnterior();
    const D = this.datos_();
    const e = this.exigirEtiqueta_(D, etiquetaId);
    if (modo) this.exigirModo_(modo);
    const reglas = Object.assign({}, D.reglas);
    let despues = e;
    if (circuitoId) { if (modo) reglas[e.id + '|' + circuitoId] = modo; else delete reglas[e.id + '|' + circuitoId]; } else despues = Object.assign({}, e, { modo: modo });
    const D2 = Object.assign({}, D, { reglas: reglas });
    const dejan = {}, empiezan = {};
    const circs = Object.keys(D.circuitos).filter((c) => D.circuitos[c].activo !== false && (!circuitoId || c === circuitoId));
    let cambian = 0;
    circs.forEach((c) => {
      const r0 = this.resolverEtiqueta_(D, e, { circuito_id: c }), r1 = this.resolverEtiqueta_(D2, despues, { circuito_id: c });
      if (r0.modo !== r1.modo) cambian++;
      const con = (r) => { const o = {}; r.personas.forEach((p) => { if (p.modo === 'correo' && p.email) o[p.id] = p; }); return o; };
      const a = con(r0), b = con(r1);
      Object.keys(a).filter((id) => !b[id]).forEach((id) => { (dejan[id] = dejan[id] || { nombre: a[id].nombre, email: a[id].email, acceso: a[id].acceso, circuitos: [] }).circuitos.push(D.circuitos[c].nombre); });
      Object.keys(b).filter((id) => !a[id]).forEach((id) => { empiezan[id] = true; });
    });
    const lista = Object.keys(dejan).map((k) => dejan[k]).sort((x, y) => (x.acceso ? 1 : 0) - (y.acceso ? 1 : 0) || String(x.nombre).localeCompare(String(y.nombre)));
    return {
      circuitos: cambian, dejan: lista, sin_aviso: lista.filter((p) => !p.acceso).length, empiezan: Object.keys(empiezan).length,
      urgentes: Object.keys(D.tipos).filter((k) => D.tipos[k].etiqueta_id === e.id && D.tipos[k].escalamiento_inmediato === true && D.tipos[k].activo !== false).map((k) => D.tipos[k].nombre),
    };
  },

  /** A quién le llegaría un ticket con las etiquetas, aunque todavía no estén activas. No envía nada. */
  probar: function (circuitoId, tipoId, zona, etiquetaId) {
    this.exigirAnterior();
    const D = this.datos_();
    const e = etiquetaId ? this.exigirEtiqueta_(D, etiquetaId) : this.etiquetaDe_(D, tipoId);
    if (!D.circuitos[circuitoId]) throw new Error('Elige el circuito.');
    if (!e) {
      if (!D.tipos[tipoId]) throw new Error('Elige el tipo de incidencia.');
      const l = CatalogoService.destinatarios(circuitoId, tipoId);
      return { etiqueta: '', modo: l.correos.length ? 'correo' : 'ticket', correos: l.correos, respaldo: l.respaldo && l.correos.length > 0, listas: l.listas, personas: [] };
    }
    return Object.assign(this.resolverEtiqueta_(D, e, { circuito_id: circuitoId, urgente: !etiquetaId && this.urgente(tipoId, zona) }), { etiqueta: e.nombre, listas: [] });
  },

  /** Para el inicio de Configuración. */
  resumen: function () {
    const D = this.datos_();
    if (D.modelo === DepartamentoService.MODELO) return { modelo: D.modelo };
    let huecos = 0;
    if (D.modelo === 'etiquetas') {
      Object.keys(D.circuitos).filter((c) => D.circuitos[c].activo !== false).forEach((c) => this.normales_(D).forEach((e) => {
        if (this.resolverEtiqueta_(D, e, { circuito_id: c }).respaldo) huecos++;
      }));
    }
    return {
      modelo: D.modelo, contactos: D.contactos.filter((c) => c.activo !== false && D.filas[c.id]).length, huecos: huecos, respaldo_ok: this.respaldoValido_(D, ''),
      sin_etiqueta: Object.keys(D.tipos).filter((t) => D.tipos[t].activo !== false && !this.etiquetaDe_(D, t)).map((t) => D.tipos[t].nombre),
      sv_sin_correos: D.modelo === 'etiquetas' && !this.correosEspecial_(D, 'seguridad_vial').length,
    };
  },

  // ---------- De listas a etiquetas ----------
  grupoDeLista_: function (l) {
    const k = CatalogoService.clave(l.nombre);
    const g = this.GRUPOS_.filter((x) => k.indexOf(x[1]) !== -1)[0];
    return g ? g[0] : '';
  },
  /**
   * Prepara etiquetas y contactos con las listas ACTUALES. No los vincula con usuarios: eso da permisos y lo decide el Admin.
   * No cambia los envíos, no manda invitaciones ni crea contraseñas.
   * Los renglones se guardan al final y juntos: si algo falla antes, se puede repetir sin duplicar.
   */
  convertir: function (usuario) {
    this.exigirAnterior();
    const D = this.datos_();
    if (D.modelo === 'etiquetas') throw new Error('Las etiquetas ya están activas.');
    if (!D.separado) throw new Error('Primero se deben pasar los datos a Contactos de Alerta.');
    if (D.asignaciones.length) throw new Error('Ya hay contactos con etiquetas. Puedes ajustarlas y comparar.');
    const K = (s) => CatalogoService.clave(s);
    const todas = DB.table('listas_distribucion').where((l) => l.activa !== false);
    const listas = todas.filter((l) => l.es_respaldo !== true && l.es_seguridad_vial !== true && l.circuito_id);

    // 1) Etiquetas (todas empiezan en Ticket y correo)
    const etq = {};
    this.normales_(D).forEach((e) => { etq[K(e.nombre)] = e; });
    this.GRUPOS_.forEach((g, i) => { if (!etq[K(g[0])]) etq[K(g[0])] = DB.table('etiquetas_tipo').insert({ nombre: g[0], modo: 'correo', activa: true, orden: i + 1, actualizado_en: new Date() }); });

    // 2) La etiqueta de cada tipo: el grupo en el que está en más listas; si no está en ninguna, según su clasificación
    const votos = {};
    listas.forEach((l) => { const g = this.grupoDeLista_(l); if (g) CatalogoService.tipoIds_(l).forEach((t) => { votos[t] = votos[t] || {}; votos[t][g] = (votos[t][g] || 0) + 1; }); });
    const mayor = (v) => Object.keys(v || {}).sort((a, b) => v[b] - v[a])[0] || '';
    const cambios = {}, grupoTipo = {}, sinEtiqueta = [];
    Object.keys(D.tipos).forEach((id) => {
      const t = D.tipos[id];
      const actual = this.etiquetaDe_(D, id);
      if (actual) { grupoTipo[id] = actual.nombre; return; }
      if (this.SIN_ETIQUETA_.indexOf(K(t.nombre)) !== -1) { sinEtiqueta.push(t.nombre); return; }
      grupoTipo[id] = mayor(votos[id]) || (t.clasificacion === 'Ocurrencia' ? 'Ocurrencias' : 'Incidencias');
      cambios[id] = { etiqueta_id: etq[K(grupoTipo[id])].id };
    });
    if (Object.keys(cambios).length) DB.table('tipos_incidencia').updateMany(cambios);

    // 3) Contactos: uno por correo
    const noReconocidas = [], asig = {}, esp = {};
    const bajas = this.bajas_();   // quien ya está de baja no se vuelve a crear
    listas.forEach((l) => {
      let g = this.grupoDeLista_(l);
      if (!g) { const v = {}; CatalogoService.tipoIds_(l).forEach((t) => { if (grupoTipo[t]) v[grupoTipo[t]] = (v[grupoTipo[t]] || 0) + 1; }); g = mayor(v); noReconocidas.push(l.nombre + (g ? ' → ' + g : ' (sin tipos: no se usó)')); }
      if (!g) return;
      const eid = etq[K(g)].id;
      CatalogoService.correos_(l).forEach((c) => {
        const m = c.toLowerCase();
        if (bajas[m]) return;
        asig[m] = asig[m] || {}; asig[m][l.circuito_id] = asig[m][l.circuito_id] || {}; asig[m][l.circuito_id][eid] = true;
      });
    });
    todas.filter((l) => l.es_respaldo === true || l.es_seguridad_vial === true).forEach((l) => CatalogoService.correos_(l).forEach((c) => {
      const m = c.toLowerCase();
      if (bajas[m]) return;
      esp[m] = esp[m] || {}; esp[m][l.es_respaldo === true ? 'respaldo' : 'seguridad_vial'] = true;
    }));
    const correos = Object.keys(asig).concat(Object.keys(esp).filter((c) => !asig[c]));
    const porCorreo = {}, usuarioCon = {};
    D.contactos.filter((x) => x.activo !== false && x.email).forEach((x) => { const c = this.correo_(x); if (!porCorreo[c]) porCorreo[c] = x; });
    D.listaUsuarios.filter((u) => this.puedeEntrar(u) && !D.vinculo[u.id]).forEach((u) => { const c = this.correo_(u); if (c) usuarioCon[c] = u; });
    const faltan = correos.filter((c) => !porCorreo[c]);
    const creados = faltan.length ? DB.table('contactos').insertMany(faltan.map((c) => ({
      nombre: (usuarioCon[c] || {}).nombre || c.split('@')[0], telefono: '', email: c, puesto: (usuarioCon[c] || {}).puesto || '', usuario_id: '', activo: true,
      creado_por: usuario.login, creado_en: new Date(), actualizado_en: new Date(),
    }))) : [];
    creados.forEach((x) => { porCorreo[this.correo_(x)] = x; });

    // 4) Renglones: los circuitos con las mismas etiquetas se juntan en uno
    const filas = [], ahora = new Date();
    const fila = (c, circuitos, etiquetas, especial) => filas.push({ contacto_id: porCorreo[c].id, circuitos: circuitos, etiquetas: etiquetas, modo: 'regla', especial: especial, creado_por: usuario.login, creado_en: ahora });
    correos.forEach((c) => {
      const grupos = {};
      Object.keys(asig[c] || {}).forEach((circ) => { const k = Object.keys(asig[c][circ]).sort().join(';'); (grupos[k] = grupos[k] || []).push(circ); });
      Object.keys(grupos).forEach((k) => fila(c, grupos[k].join(';'), k, ''));
      Object.keys(esp[c] || {}).forEach((k) => fila(c, '*', '', k));
    });
    if (DB.table('asignaciones').all().length) throw new Error('Otra persona ya preparó las etiquetas. Actualiza la pantalla.');
    if (filas.length) DB.table('asignaciones').insertMany(filas);
    this.log_(usuario, 'Se prepararon las etiquetas con las listas actuales: ' + correos.length + ' contactos (' + creados.length + ' nuevos) y ' + filas.length + ' renglones. Los envíos no cambiaron.');
    return { contactos: correos.length, nuevos: creados.length, por_vincular: correos.filter((c) => usuarioCon[c] && !porCorreo[c].usuario_id).length, filas: filas.length, sin_etiqueta: sinEtiqueta, no_reconocidas: noReconocidas };
  },

  /**
   * Compara, para cada circuito y tipo, quién recibe hoy el correo (listas) y quién lo recibiría con las etiquetas si se envía.
   * `huella` identifica exactamente esta comparación: solo se activa la que el Admin revisó.
   */
  comparar: function () {
    this.exigirAnterior();
    const D = this.datos_();
    const listas = DB.table('listas_distribucion').where((l) => l.activa !== false);
    const normales = listas.filter((l) => l.es_respaldo !== true), resp = DB.table('listas_distribucion').where((l) => l.es_respaldo === true)[0];
    const limpio = (l) => { const o = {}; l.forEach((c) => { o[String(c).trim().toLowerCase()] = true; }); return Object.keys(o).sort(); };
    const difs = [];
    let total = 0;
    const comparar = (circuito, tipo, antes, despues, nota) => {
      total++;
      const a = limpio(antes), b = limpio(despues);
      const dejan = a.filter((c) => b.indexOf(c) === -1), agregan = b.filter((c) => a.indexOf(c) === -1);
      if (dejan.length || agregan.length) difs.push({ circuito: circuito, tipo: tipo, dejan: dejan, agregan: agregan, nota: nota || '' });
    };
    Object.keys(D.circuitos).filter((c) => D.circuitos[c].activo !== false).forEach((c) => Object.keys(D.tipos).filter((t) => D.tipos[t].activo !== false).forEach((t) => {
      const e = this.etiquetaDe_(D, t);
      if (!e) { total++; return; }   // sin etiqueta: sigue con las listas
      const ls = CatalogoService.listasPara(c, t, normales);
      const antes = CatalogoService.deListas_(ls, resp);
      comparar(D.circuitos[c].nombre, D.tipos[t].nombre, antes.correos, this.resolverEtiqueta_(D, e, { circuito_id: c, base: 'correo' }).correos, antes.respaldo ? 'Hoy va a la lista de respaldo' : '');
    }));
    comparar('(Todos)', 'Respaldo', resp ? this.vigentes(CatalogoService.correos_(resp)) : [], this.correosEspecial_(D, 'respaldo'));
    const sv = listas.filter((l) => l.es_seguridad_vial === true)[0];
    comparar('(Todos)', 'Seguridad Vial', sv ? this.vigentes(CatalogoService.correos_(sv)) : [], this.correosEspecial_(D, 'seguridad_vial'));
    return {
      total: total, iguales: total - difs.length, diferencias: difs, huella: Crypto.sha256Hex(JSON.stringify(difs)).slice(0, 24),
      sin_etiqueta: Object.keys(D.tipos).filter((t) => D.tipos[t].activo !== false && !this.etiquetaDe_(D, t)).map((t) => D.tipos[t].nombre),
      respaldo_ok: this.respaldoValido_(D, ''),
    };
  },

  activar: function (huella, usuario) {
    const c = this.comparar();
    const D = this.datos_();
    if (D.modelo === 'etiquetas') throw new Error('Las etiquetas ya están activas.');
    if (!D.separado) throw new Error('Primero se deben pasar los datos a Contactos de Alerta.');
    if (!Object.keys(D.filas).length) throw new Error('Primero prepara los contactos y sus etiquetas.');
    if (!c.respaldo_ok) throw new Error('Respaldo necesita al menos un contacto con correo, vinculado con un usuario que pueda entrar.');
    if (huella !== c.huella) throw new Error('La configuración cambió después de la comparación. Compara otra vez antes de activar.');
    if (!D.acceso) {
      const ticket = this.normales_(D).filter((e) => e.modo === 'ticket').map((e) => e.nombre);
      const propias = Object.keys(D.filas).some((u) => D.filas[u].some((f) => f.modo === 'ticket'));
      if (ticket.length || propias || Object.keys(D.reglas).some((k) => D.reglas[k] === 'ticket')) {
        throw new Error('La primera activación debe empezar con todo en "Ticket y correo", como hoy. Cambia lo que esté en "Solo ticket" y configúralo después de activar.');
      }
    }
    Parametros.set(this.P_ACCESO, 'si');   // primero se limita el acceso; después cambian los envíos
    Parametros.set(this.P_MODELO, 'etiquetas');
    this.log_(usuario, 'SE ACTIVARON LAS ETIQUETAS (' + c.diferencias.length + ' diferencia(s) aceptada(s) con las listas)');
    return true;
  },
  /** Los siguientes correos vuelven a usar las listas, que no se modifican mientras las etiquetas están activas. El acceso no cambia. */
  volver: function (usuario) {
    this.exigirAnterior();
    if (this.modelo() !== 'etiquetas') throw new Error('Las listas ya están activas.');
    Parametros.set(this.P_MODELO, 'listas');
    this.log_(usuario, 'SE VOLVIÓ A LAS LISTAS para los siguientes correos. El acceso por etiquetas se conserva.');
    return true;
  },

  // ---------- Mis tickets ----------
  vistos_: function (usuario) {
    try { return JSON.parse(Parametros.get('vistos.' + usuario.id) || '') || null; } catch (e) { return null; }
  },
  /** Tickets recientes que le corresponden por sus etiquetas. La primera vez nada aparece como nuevo. */
  misTickets: function (usuario) {
    let v = this.vistos_(usuario);
    if (!v) { v = { desde: new Date().toISOString(), ids: [] }; Parametros.set('vistos.' + usuario.id, JSON.stringify(v)); }
    if (!this.tieneEtiquetas(usuario.id)) return { tickets: [], nuevos: 0, dias: this.DIAS_MIS_TICKETS, con_etiquetas: false };
    const ahora = Date.now();
    const limiteNuevo = Math.max(new Date(v.desde).getTime(), ahora - this.DIAS_NUEVO * 864e5);
    const tickets = DB.table('tickets').where((t) => ahora - new Date(t.creado_en).getTime() <= this.DIAS_MIS_TICKETS * 864e5 && this.cubre(usuario, t))
      .sort((a, b) => new Date(b.creado_en) - new Date(a.creado_en)).slice(0, 300)
      .map((t) => ({
        id: t.id, folio: t.folio, creado_en: t.creado_en, fecha_ocurrencia: t.fecha_ocurrencia, unidad_id: t.unidad_id, operador: t.operador || '', tipo: t.tipo_evento || t.categoria,
        clasificacion: t.clasificacion || '', circuito: t.circuito || '', lugar: t.lugar || '', estatus: t.estatus, bandeja: bandejaDe_(t), version: Number(t.version || 0),
        nuevo: new Date(t.creado_en).getTime() > limiteNuevo && v.ids.indexOf(String(t.id).slice(0, 13)) === -1,
      }));
    return { tickets: tickets, nuevos: tickets.filter((t) => t.nuevo).length, dias: this.DIAS_MIS_TICKETS, con_etiquetas: true };
  },
  /** Quita la marca "Nuevo" al abrir el ticket. Nunca impide abrirlo. */
  marcarVisto: function (usuario, t) {
    try {
      const v = this.vistos_(usuario);
      const id = String(t.id).slice(0, 13);
      if (!v || v.ids.indexOf(id) !== -1 || new Date(t.creado_en).getTime() <= Math.max(new Date(v.desde).getTime(), Date.now() - this.DIAS_NUEVO * 864e5)) return;
      v.ids = [id].concat(v.ids).slice(0, 2500);
      Parametros.set('vistos.' + usuario.id, JSON.stringify(v));
    } catch (e) { console.warn('Marcar visto: ' + e.message); }
  },
};
