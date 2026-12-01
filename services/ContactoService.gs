/**
 * Contactos de Alerta: quién recibe los tickets (nombre, teléfono, correo, circuitos y etiquetas). Solo Admin.
 * Usuarios = quién entra al sistema. Si alguien hace las dos cosas, su contacto se vincula con su usuario (uno a uno):
 * el nombre, el puesto y el correo se editan en el contacto y se copian al usuario. Nunca se vincula solo por el correo.
 * Reglas en docs/etiquetas-y-envio.md
 */
const ContactoService = {
  P_LISTOS: 'contactos_listos', P_ERROR: 'contactos_error',

  correo_: function (x) { return String((x && x.email) || '').trim().toLowerCase(); },
  texto_: function (v) { return String(v === null || v === undefined ? '' : v).trim().replace(/\s+/g, ' '); },
  nombre_: function (x) { return x.nombre || x.usuario || x.email || '?'; },

  datos_: function () {
    DistribucionService.exigirAnterior();
    const D = DistribucionService.datos_();
    if (!D.separado) throw new Error('Primero se deben pasar los datos a Contactos de Alerta. Abre esa sección para ver el avance.');
    return D;
  },
  buscar_: function (D, id) {
    const c = D.contactos.filter((x) => x.id === id)[0];
    if (!c) throw new Error('Contacto no encontrado.');
    return c;
  },

  listar: function () {
    DistribucionService.olvidar();
    const D = DistribucionService.datos_();
    const DS = DistribucionService;
    const base = {
      listo: D.separado, error: Parametros.get(this.P_ERROR) || '', modelo: D.modelo, activado_antes: D.acceso,
      etiquetas: DS.normales_(D).map((e) => ({ id: e.id, nombre: e.nombre, modo: e.modo || 'correo' })),
      circuitos: Object.keys(D.circuitos).map((k) => D.circuitos[k]).filter((c) => c.activo !== false)
        .sort((a, b) => String(a.nombre).localeCompare(String(b.nombre))).map((c) => ({ id: c.id, nombre: c.nombre })),
    };
    if (!D.separado) return Object.assign(base, { contactos: [], usuarios: [] });
    const usuarios = D.listaUsuarios.filter((u) => !esSoloContacto_(u));
    const libres = {};
    usuarios.filter((u) => DS.puedeEntrar(u) && !D.vinculo[u.id]).forEach((u) => { const m = this.correo_(u); if (m) libres[m] = u.id; });
    return Object.assign(base, {
      contactos: D.contactos.map((c) => {
        const u = D.usuarioDe[c.usuario_id];
        return {
          id: c.id, nombre: this.nombre_(c), telefono: this.texto_(c.telefono), email: this.correo_(c), puesto: c.puesto || '', activo: c.activo !== false,
          usuario_id: u ? u.id : '', usuario: u ? u.usuario : '', perfil: u ? PerfilService.nombre(u) : '', usuario_activo: !!u && u.activo !== false, acceso: DS.accede_(D, c),
          filas: (D.filas[c.id] || []).map((f) => ({ id: f.id, circuitos: f.circuitos, etiquetas: f.etiquetas, modo: f.modo })),
          respaldo: D.especial.respaldo[c.id] === true, seguridad_vial: D.especial.seguridad_vial[c.id] === true,
          sugerido: !u && c.activo !== false ? libres[this.correo_(c)] || '' : '',
        };
      }).sort((a, b) => String(a.nombre).localeCompare(String(b.nombre))),
      usuarios: usuarios.map((u) => ({
        id: u.id, usuario: u.usuario, nombre: u.nombre || u.usuario, puesto: u.puesto || '', email: this.correo_(u), perfil: PerfilService.nombre(u), personal: !soloPorEtiquetas_(u), acceso: DS.puedeEntrar(u),
        contacto_id: (D.vinculo[u.id] || {}).id || '',
      })).sort((a, b) => String(a.nombre).localeCompare(String(b.nombre))),
    });
  },

  /** Para el inicio de Configuración. */
  resumen: function () {
    const l = this.listar();
    const activos = l.contactos.filter((c) => c.activo);
    return {
      listo: l.listo, error: l.error, activos: activos.length, sin_correo: activos.filter((c) => !c.email).length,
      sin_etiquetas: activos.filter((c) => !c.filas.length && !c.respaldo && !c.seguridad_vial).length, por_vincular: activos.filter((c) => c.sugerido).length,
    };
  },

  /**
   * Alta o cambio, todo en un paso.
   * datos = { id?, nombre, telefono, email, puesto, usuario_id, filas: [{ circuitos, etiquetas, modo }], respaldo, seguridad_vial, previas: [ids] }
   * previas detecta cambios de otro Admin.
   */
  guardar: function (datos, admin) {
    const D = this.datos_();
    const DS = DistribucionService;
    datos = datos || {};
    const c = datos.id ? this.buscar_(D, datos.id) : null;
    if (c && c.activo === false) throw new Error('Este contacto está dado de baja. Reactívalo antes de editarlo.');

    // 1) Datos
    const nombre = this.texto_(datos.nombre), email = this.texto_(datos.email), telefono = this.texto_(datos.telefono);
    let puesto = this.texto_(datos.puesto).slice(0, 100);
    if (nombre.length < 2 || nombre.length > 150) throw new Error('El nombre debe tener de 2 a 150 caracteres.');
    if (!email) throw new Error('El correo es obligatorio.');
    if (email.length > 200 || !/^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/.test(email)) throw new Error('El correo no es válido.');
    if (telefono) {
      const n = telefono.replace(/[^0-9]/g, '').length;
      if (telefono.length > 40 || n < 7 || n > 20 || !/^\+?[0-9 ().-]+( ?ext\.? ?[0-9]+)?$/i.test(telefono)) throw new Error('El teléfono no es válido. Ejemplo: 55 1234 5678 o +52 55 1234 5678 ext. 12.');
    }
    const cambioCorreo = email.toLowerCase() !== this.correo_(c);
    if (cambioCorreo) this.exigirCorreoLibre_(D, email, c ? c.id : '');

    // 2) Usuario vinculado
    const usuarioId = String(datos.usuario_id || '');
    const previoId = c ? String(c.usuario_id || '') : '';
    const u = usuarioId ? D.usuarioDe[usuarioId] : null;
    if (usuarioId && (!u || esSoloContacto_(u))) throw new Error('Usuario no encontrado.');
    if (u && usuarioId !== previoId) {
      const otro = D.vinculo[u.id];
      if (otro && (!c || otro.id !== c.id)) throw new Error('El usuario ' + u.usuario + ' ya está vinculado con ' + this.nombre_(otro) + (otro.activo === false ? ' (dado de baja). Reactiva ese contacto.' : '.'));
      if (!DS.puedeEntrar(u)) throw new Error('El usuario ' + u.usuario + ' no tiene acceso al sistema. Dale acceso en Usuarios y después vincúlalo.');
      if (!puesto) puesto = this.texto_(u.puesto).slice(0, 100);
    }
    if (u && this.correo_(u) !== email.toLowerCase()) {
      const dueno = D.listaUsuarios.filter((x) => x.id !== u.id && x.activo !== false && !esSoloContacto_(x) && this.correo_(x) === email.toLowerCase())[0];
      if (dueno && u.activo !== false) throw new Error('Ese correo ya es del usuario ' + dueno.usuario + '. Vincula a ese usuario o cambia el correo.');
    }

    // 3) Circuitos y etiquetas
    if (!Array.isArray(datos.filas) || datos.filas.length > 40) throw new Error('Los renglones no son válidos (máximo 40).');
    const actuales = (c ? D.filas[c.id] || [] : []).map((f) => f.id).sort().join();
    if (c && (!Array.isArray(datos.previas) || datos.previas.slice().sort().join() !== actuales)) throw new Error('Otra persona cambió estas etiquetas. Vuelve a abrir el contacto.');
    const ids = (l, mapa, que) => {
      if (!Array.isArray(l) || !l.length) throw new Error('Elige al menos ' + que + ' en cada renglón.');
      if (l.indexOf('*') !== -1) return '*';
      l.forEach((x) => { if (!mapa[x] || mapa[x].activa === false) throw new Error('Hay ' + que + ' que ya no existe.'); });
      return l.map(String).filter((x, i, a) => a.indexOf(x) === i).join(';');
    };
    const ahora = new Date();
    const id = c ? c.id : newId_();
    const nuevas = datos.filas.map((f) => {
      if (DS.MODOS_FILA.indexOf(f.modo) === -1) throw new Error('Elige cómo lo recibe en cada renglón.');
      return { contacto_id: id, circuitos: ids(f.circuitos, D.circuitos, 'un circuito'), etiquetas: ids(f.etiquetas, D.etiquetas, 'una etiqueta'), modo: f.modo, especial: '', creado_por: admin.login, creado_en: ahora };
    });
    const especiales = ['respaldo', 'seguridad_vial'].filter((k) => datos[k] === true);
    especiales.forEach((k) => nuevas.push({ contacto_id: id, circuitos: '*', etiquetas: '', modo: 'regla', especial: k, creado_por: admin.login, creado_en: ahora }));
    const viejas = c ? this.deContacto_(D, c.id) : [];
    const campos = { nombre: nombre, telefono: telefono, email: email, puesto: puesto, usuario_id: usuarioId, actualizado_en: ahora };
    DS.cuidarRespaldo({ contacto: Object.assign({ activo: true }, c, campos, { id: id }), asignaciones: this.sin_(D, viejas).concat(nuevas) });
    const avisos = [];
    if (cambioCorreo) {
      const a = AuthService.avisoDominio_(email);
      if (a) avisos.push(a);
      if (DS.bajas_()[email.toLowerCase()]) avisos.push('Ese correo es de un usuario dado de baja: volverá a recibir correos de tickets.');
    }

    // 4) Primero se agregan los renglones nuevos y después se quitan los anteriores: si algo falla, no se queda sin etiquetas
    const repo = DB.table('contactos');
    const r = c ? repo.update(c.id, campos) : repo.insert(Object.assign({ id: id, activo: true, creado_por: admin.login, creado_en: ahora }, campos));
    const clave = (x) => [x.circuitos, x.etiquetas || '', x.modo || 'regla', x.especial || ''].join('|');
    const cambiaron = viejas.map(clave).sort().join('\n') !== nuevas.map(clave).sort().join('\n');
    if (cambiaron) {
      if (nuevas.length) DB.table('asignaciones').insertMany(nuevas);
      if (viejas.length) DB.table('asignaciones').removeMany(viejas.map((a) => a.id));
    }
    if (u) this.copiarAUsuario_(u, campos, admin);

    // 5) Bitácora (el teléfono solo lo ve el Admin: no se escribe)
    const cambios = !c ? ['alta', email].concat(puesto ? [puesto] : []) : ['nombre', 'puesto', 'email'].filter((k) => this.texto_(c[k]) !== campos[k]).map((k) => k + ': ' + (c[k] || '—') + ' → ' + (campos[k] || '—'));
    if (c && this.texto_(c.telefono) !== telefono) cambios.push('teléfono actualizado');
    if (usuarioId !== previoId) cambios.push(u ? 'vinculado con el usuario ' + u.usuario : 'ya no está vinculado con ' + ((D.usuarioDe[previoId] || {}).usuario || 'un usuario'));
    if (cambios.length) DS.log_(admin, 'Contacto ' + nombre + ': ' + cambios.join(' · '));
    if (c === null || cambioCorreo) DepartamentoService.permitir(email, admin);
    if (cambiaron) DS.log_(admin, 'Etiquetas de ' + nombre + ': ' + this.resumenFilas_(D, nuevas));
    DS.olvidar();
    return { id: r.id, aviso: avisos.join(' ') };
  },
  exigirCorreoLibre_: function (D, email, exceptoId) {
    const dueno = D.contactos.filter((x) => x.id !== exceptoId && this.correo_(x) === email.toLowerCase()).sort((a, b) => (b.activo !== false ? 1 : 0) - (a.activo !== false ? 1 : 0))[0];
    if (!dueno) return;
    throw new Error(dueno.activo === false ? 'Ese correo es de ' + this.nombre_(dueno) + ', que está de baja. Busca ese contacto en "Dados de baja" y reactívalo.' : 'Ese correo ya es de ' + this.nombre_(dueno) + '.');
  },
  resumenFilas_: function (D, filas) {
    const DS = DistribucionService;
    const especiales = filas.filter((f) => f.especial).map((f) => DS.ESPECIALES[f.especial]);
    return (filas.filter((f) => !f.especial).map((f) => DS.nombres_(DS.partes_(f.circuitos), D.circuitos) + ' → ' + DS.nombres_(DS.partes_(f.etiquetas), D.etiquetas) +
      ' (' + DS.textoModo_(f.modo) + ')').join(' | ') || 'ninguna') + (especiales.length ? ' · ' + especiales.join(', ') : '');
  },
  deContacto_: function (D, id) { return D.asignaciones.filter((a) => DistribucionService.dueno_(a) === id); },
  sin_: function (D, filas) { const q = {}; filas.forEach((a) => { q[a.id] = true; }); return D.asignaciones.filter((a) => !q[a.id]); },
  /** El usuario vinculado conserva una copia del nombre, el puesto y el correo de su contacto. */
  copiarAUsuario_: function (u, campos, admin) {
    const nuevo = { nombre: campos.nombre, puesto: campos.puesto, email: campos.email };
    const cambios = Object.keys(nuevo).filter((k) => this.texto_(u[k]) !== nuevo[k]).map((k) => k + ': ' + (u[k] || '—') + ' → ' + (nuevo[k] || '—'));
    if (!cambios.length) return;
    DB.table('usuarios').update(u.id, nuevo);
    bitacora_('', '', admin.login, 'usuario_cambio', u.usuario + ' · desde su contacto · ' + cambios.join(' · '));
  },

  // ---------- Reemplazo, baja y reactivación ----------
  /** Cómo quedarían los renglones al pasar las etiquetas de `de` a `a`. No guarda nada. */
  reemplazo_: function (D, de, a, admin) {
    if (de.id === a.id) throw new Error('Elige dos contactos distintos.');
    if (a.activo === false) throw new Error('El contacto nuevo está dado de baja.');
    if (!this.correo_(a)) throw new Error('El contacto nuevo no tiene correo. Complétalo primero.');
    const suyas = this.deContacto_(D, de.id);
    if (!suyas.length) throw new Error('Ese contacto no tiene etiquetas.');
    const clave = (x) => [x.circuitos, x.etiquetas, x.modo, x.especial || ''].join('|');
    const tiene = {};
    this.deContacto_(D, a.id).forEach((x) => { tiene[clave(x)] = true; });
    const nuevas = suyas.filter((x) => !tiene[clave(x)])
      .map((x) => ({ contacto_id: a.id, circuitos: x.circuitos, etiquetas: x.etiquetas, modo: x.modo, especial: x.especial || '', creado_por: admin.login, creado_en: new Date() }));
    return { suyas: suyas, nuevas: nuevas, quedan: this.sin_(D, suyas).concat(nuevas) };
  },
  aplicarReemplazo_: function (de, a, r, admin) {
    if (r.nuevas.length) DB.table('asignaciones').insertMany(r.nuevas);
    DB.table('asignaciones').removeMany(r.suyas.map((x) => x.id));
    DistribucionService.log_(admin, 'Se reemplazó a ' + this.nombre_(de) + ' por ' + this.nombre_(a) + ' (' + r.suyas.length + ' renglón(es))');
  },
  /** Pasa las etiquetas de un contacto a otro (cambio de puesto). */
  reemplazar: function (deId, aId, admin) {
    const D = this.datos_();
    const de = this.buscar_(D, deId), a = this.buscar_(D, aId);
    const r = this.reemplazo_(D, de, a, admin);
    DistribucionService.cuidarRespaldo({ asignaciones: r.quedan });
    this.aplicarReemplazo_(de, a, r, admin);
    return true;
  },

  /** Lo que hay que saber antes de dar de baja un contacto. No guarda nada. */
  antesDeBaja: function (id, admin) {
    const D = this.datos_();
    const DS = DistribucionService;
    const c = this.buscar_(D, id);
    const u = D.usuarioDe[c.usuario_id];
    const m = this.correo_(c);
    const compartido = !!m && D.contactos.some((x) => x.id !== c.id && x.activo !== false && this.correo_(x) === m);
    const listas = !m ? [] : DB.table('listas_distribucion').where((l) => l.activa !== false).map((l) => ({ nombre: l.nombre, correos: DS.vigentes(CatalogoService.correos_(l)).map((x) => x.toLowerCase()) }))
      .filter((l) => l.correos.indexOf(m) !== -1);
    return {
      modelo: D.modelo, listas: listas.map((l) => ({ nombre: l.nombre, unico: !compartido && l.correos.every((x) => x === m) })),
      compartido: compartido,
      respaldo_unico: D.modelo === 'etiquetas' && D.especial.respaldo[c.id] === true && !DS.respaldoValido_(D, c.id),
      sv_unico: D.especial.seguridad_vial[c.id] === true && !!m && DS.correosEspecial_(D, 'seguridad_vial').every((x) => x === m),
      usuario: u && u.activo !== false ? { usuario: u.usuario, personal: !soloPorEtiquetas_(u), soy_yo: u.id === admin.id } : null,
      turno: !!u && DB.table('turnos').where((t) => t.usuario_id === u.id && t.estatus === 'activo').length > 0,
    };
  },
  /**
   * Da de baja un contacto: deja de recibir correos de tickets. El historial se conserva.
   * opciones = { a: contacto que recibe sus etiquetas (vacío = se quitan), quitar_acceso: también da de baja su usuario }
   */
  darDeBaja: function (id, opciones, admin) {
    const D = this.datos_();
    const o = opciones || {};
    const c = this.buscar_(D, id);
    if (c.activo === false) throw new Error('Este contacto ya está dado de baja.');
    const u = D.usuarioDe[c.usuario_id];
    const quitar = o.quitar_acceso === true && !!u && u.activo !== false;
    if (quitar && u.id === admin.id) throw new Error('No puedes quitarte el acceso.');
    const a = o.a ? this.buscar_(D, o.a) : null;
    const r = a ? this.reemplazo_(D, c, a, admin) : null;
    const suyas = this.deContacto_(D, c.id);
    // Todo se revisa antes de guardar: si algo no es válido, no cambia nada
    DistribucionService.cuidarRespaldo({
      contacto: Object.assign({}, c, { activo: false }), usuario: quitar ? Object.assign({}, u, { activo: false }) : null,
      asignaciones: r ? r.quedan : this.sin_(D, suyas),
    });
    if (r) this.aplicarReemplazo_(c, a, r, admin);
    this.marcar_(c, false, admin, '');
    if (quitar) AuthService.darDeBaja(u.id, admin);
    if (!r && suyas.length) {
      DB.table('asignaciones').removeMany(suyas.map((x) => x.id));
      DistribucionService.log_(admin, 'Se quitaron las etiquetas de ' + this.nombre_(c) + ' por baja (' + suyas.length + ' renglón(es))');
    }
    DistribucionService.olvidar();
    return true;
  },
  /** Vuelve a recibir correos. Su usuario, si tiene, se reactiva aparte en Usuarios. */
  reactivar: function (id, admin) {
    const D = this.datos_();
    const c = this.buscar_(D, id);
    if (c.activo !== false) throw new Error('Este contacto ya está activo.');
    const m = this.correo_(c);
    const dueno = m && D.contactos.filter((x) => x.id !== c.id && x.activo !== false && this.correo_(x) === m)[0];
    if (dueno) throw new Error('Ese correo ya lo usa ' + this.nombre_(dueno) + '. Cambia el correo de ese contacto antes de reactivar.');
    this.marcar_(c, true, admin, '');
    return true;
  },
  marcar_: function (c, activo, admin, nota) {
    if (activo) DepartamentoService.permitir(c.email, admin);
    DB.table('contactos').update(c.id, { activo: activo, actualizado_en: new Date() });
    DistribucionService.log_({ login: admin.login || 'sistema' }, 'Contacto ' + this.nombre_(c) + ': ' + (activo ? 'reactivado' : 'BAJA') + nota);
  },

  // ---------- De personas a contactos (una sola vez) ----------
  listos: function () { return !!Parametros.get(this.P_LISTOS); },
  /** Falta pasar los datos y el último intento no encontró diferencias. */
  pendiente: function () { return !this.listos() && !Parametros.get(this.P_ERROR) && !DepartamentoService.activo(); },
  /**
   * Los contactos salen de los usuarios anteriores y conservan el mismo id:
   *  - solo correo -> contacto sin usuario (si tenía un usuario propio y se le quitó el acceso, se conserva el vínculo);
   *  - con etiquetas -> contacto vinculado con su usuario;
   *  - con el mismo correo que una baja, pero activo -> contacto vinculado, para que siga recibiendo.
   */
  plan_: function (R) {
    const con = {}, bajas = {};
    R.asignaciones.forEach((a) => { con[DistribucionService.dueno_(a)] = true; });
    const pasa = (u) => u.acceso === false || con[u.id] === true;
    R.usuarios.filter((u) => u.activo === false && pasa(u)).forEach((u) => { bajas[this.correo_(u)] = true; });
    return R.usuarios.filter((u) => pasa(u) || (u.activo !== false && !!this.correo_(u) && bajas[this.correo_(u)] === true)).map((u) => ({
      id: u.id, nombre: this.texto_(u.nombre || u.usuario), telefono: '', email: this.texto_(u.email), puesto: this.texto_(u.puesto),
      usuario_id: esSoloContacto_(u) ? '' : u.id, activo: u.activo !== false,
    }));
  },
  firma_: function (contactos) {
    return contactos.map((c) => [c.id, this.texto_(c.nombre), this.texto_(c.email), this.texto_(c.puesto), c.usuario_id || '', c.activo !== false].join('|')).sort().join('\n');
  },
  /**
   * Pasa los datos y solo empieza a usarlos si destinatarios y permisos quedan iguales. No borra usuarios.
   * Se compara antes de guardar y otra vez con lo guardado. Solo debe correr una a la vez (pasarContactos_).
   * Devuelve { ok, contactos, vinculados } o { ok: false, error }. Si algo cambió mientras se pasaba, lanza error y se reintenta.
   */
  pasar: function (admin) {
    const DS = DistribucionService;
    DS.exigirAnterior();
    if (this.listos()) return { ok: true, ya: true };
    const R = DS.leer_();
    const plan = this.plan_(R);
    const iguales = (x, contactos) => DS.foto_(DS.armar_(x, false)) === DS.foto_(DS.armar_(Object.assign({}, x, { contactos: contactos }), true));
    if (!iguales(R, plan)) return this.falla_(admin);

    const repo = DB.table('contactos'), ahora = new Date();
    const limpiar = () => { const ids = repo.all().map((c) => c.id); if (ids.length) repo.removeMany(ids); };
    limpiar();   // restos de un intento anterior: todavía no se usan
    if (plan.length) repo.insertMany(plan.map((c) => Object.assign({ creado_por: admin.login, creado_en: ahora, actualizado_en: ahora }, c)));
    const cambios = {};
    R.asignaciones.filter((a) => !a.contacto_id).forEach((a) => { cambios[a.id] = { contacto_id: a.usuario_id }; });
    if (Object.keys(cambios).length) DB.table('asignaciones').updateMany(cambios);

    const R2 = DS.leer_();   // se vuelve a leer todo: lo guardado y cualquier cambio hecho mientras tanto
    if (this.firma_(this.plan_(R2)) !== this.firma_(R2.contactos)) {
      limpiar();
      throw new Error('Los usuarios cambiaron mientras se pasaban los datos. Se intentará otra vez.');
    }
    if (!iguales(R2, R2.contactos)) { limpiar(); return this.falla_(admin); }
    Parametros.set(this.P_LISTOS, ahora.toISOString());
    Parametros.set(this.P_ERROR, '');
    const vinculados = plan.filter((c) => c.usuario_id).length;
    DS.log_(admin, 'Se separaron los Contactos de Alerta de los usuarios: ' + plan.length + ' contactos (' + vinculados + ' vinculados con su usuario). Destinatarios y permisos iguales.');
    return { ok: true, contactos: plan.length, vinculados: vinculados };
  },
  falla_: function (admin) {
    const error = 'Los destinatarios o permisos no quedaron iguales. Se siguen usando los datos actuales.';
    Parametros.set(this.P_ERROR, error);
    DistribucionService.log_(admin, 'No se pasaron los datos a Contactos de Alerta: ' + error);
    return { ok: false, error: error };
  },
};
