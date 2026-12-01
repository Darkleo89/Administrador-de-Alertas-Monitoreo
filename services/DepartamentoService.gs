/**
 * Listas con departamentos: quién ve cada ticket y a qué correos se manda copia. Reglas en docs/listas-y-departamentos.md
 *
 *   lista (circuito + tipos de Monitoreo o conductas de Seguridad Vial) -> departamentos que la ven + copia por correo (opcional)
 *   Sin lista, sin copia o sin correos: solo ticket. No hay lista de respaldo.
 *   usuario -> un departamento + sus circuitos
 *   Ve el ticket si la lista incluye su departamento Y el circuito del ticket es uno de los suyos.
 *
 * dist_modelo = 'departamentos' cuando el Admin lo aplica (revisar -> aplicar). Antes, todo esto se prepara sin cambiar envíos ni accesos.
 */
const DepartamentoService = {
  MODELO: 'departamentos',

  activo: function () { return DistribucionService.modelo() === this.MODELO; },
  partes_: function (s) { return DistribucionService.partes_(s); },
  correo_: function (c) { return String(c || '').trim().toLowerCase(); },
  log_: function (usuario, nota) { bitacora_('', '', usuario.login || 'sistema', 'distribucion', String(nota).slice(0, 5000)); DistribucionService.olvidar(); },

  // ---------- Departamentos ----------
  /** Son los perfiles que ven los tickets de sus listas y circuitos. Se crean y editan en PerfilService. */
  lista_: function () { return PerfilService.lista_().filter((p) => p.alcance === 'listas' && !p.oculto); },
  listar: function () {
    return this.lista_().filter((d) => d.activo).map((d) => ({ id: d.id, nombre: d.nombre, rol: d.rol, base: d.base }))
      .sort((a, b) => (b.base ? 1 : 0) - (a.base ? 1 : 0) || String(a.nombre).localeCompare(String(b.nombre)));
  },

  // ---------- Cálculo ----------
  /** X = lo necesario para calcular. Se arma una vez por petición (DistribucionService.dep_). */
  armar_: function (usuarios, listas, deptos) {
    const X = { usuarios: usuarios, usuarioDe: {}, deptos: {}, porRol: {}, listas: listas, porClave: {}, ven: {} };
    deptos.forEach((d) => { if (d.activo) { X.deptos[d.id] = d; if (d.base && d.rol !== 'Consulta') X.porRol[d.rol] = d; } });
    usuarios.forEach((u) => { X.usuarioDe[u.id] = u; });
    listas.forEach((l) => {
      if (l.activa === false || l.es_respaldo === true || l.es_seguridad_vial === true) return;
      CatalogoService.tipoIds_(l).forEach((t) => { const k = l.circuito_id + '|' + t; (X.porClave[k] = X.porClave[k] || []).push(l); });
    });
    return X;
  },
  leer_: function (usuarios) { return this.armar_(usuarios || DB.table('usuarios').all(), DB.table('listas_distribucion').all(), this.lista_()); },

  /** Departamento del usuario. Monitorista, Supervisor, Seguridad Vial y Admin no tienen. Los roles de área ya equivalen a uno. */
  deptoDe_: function (X, u) {
    if (!u || esSoloContacto_(u) || !soloPorEtiquetas_(u)) return null;
    return X.deptos[u.departamento_id] || X.porRol[u.rol] || null;
  },
  cubreCircuito_: function (u, circuitoId) {
    const c = this.partes_(u.circuitos);
    return !!circuitoId && (c[0] === '*' || c.indexOf(String(circuitoId)) !== -1);
  },
  conCopia_: function (l) { return l.copia === true || (l.copia !== false && CatalogoService.correos_(l).length > 0); },
  /** Usuarios que pueden entrar y verían esa lista. */
  venLista_: function (X, l, deptos, circuitoId) {
    const ids = deptos || this.partes_(l.departamentos), c = circuitoId || l.circuito_id;
    const k = ids.slice().sort().join(';') + '|' + c;
    if (!X.ven[k]) {
      X.ven[k] = !ids.length ? [] : X.usuarios.filter((u) => {
        const d = this.deptoDe_(X, u);
        return !!d && ids.indexOf(d.id) !== -1 && this.cubreCircuito_(u, c) && DistribucionService.puedeEntrar(u);
      });
    }
    return X.ven[k];
  },
  /** ¿El usuario puede ver este ticket? */
  ve_: function (X, u, t) {
    const d = this.deptoDe_(X, u);
    if (!d) return false;
    if (!t.tipo_id || !this.cubreCircuito_(u, t.circuito_id)) return false;
    return (X.porClave[t.circuito_id + '|' + t.tipo_id] || []).some((l) => this.partes_(l.departamentos).indexOf(d.id) !== -1);
  },
  /** ¿Alguna lista con conductas de Seguridad Vial incluye su departamento y uno de sus circuitos? */
  veSV_: function (X, u, conductas) {
    const d = this.deptoDe_(X, u);
    if (!d) return false;
    return Object.keys(X.porClave).some((k) => {
      const p = k.split('|');
      return !!conductas[p[1]] && this.cubreCircuito_(u, p[0]) && X.porClave[k].some((l) => this.partes_(l.departamentos).indexOf(d.id) !== -1);
    });
  },
  /**
   * q = { tipo_id, circuito_id, base }. base fija el modo de un ticket ya creado.
   * Solo se envía a los correos que escribió el usuario en la lista. Sin lista, sin copia o si todos son de bajas: solo ticket.
   */
  destino_: function (X, q, vigentes) {
    const ls = X.porClave[q.circuito_id + '|' + q.tipo_id] || [];
    const correos = [];
    vigentes([].concat.apply([], ls.filter((l) => this.conCopia_(l)).map((l) => CatalogoService.correos_(l)))).forEach((c) => { const m = this.correo_(c); if (correos.indexOf(m) === -1) correos.push(m); });
    const vistos = {};
    ls.forEach((l) => this.venLista_(X, l).forEach((u) => { vistos[u.id] = true; }));
    return Object.assign(DistribucionService.porCorreos_(q, correos, ls.map((l) => l.nombre)), { ven: Object.keys(vistos).length });
  },

  /** Filtro por circuito para Citas / ETA y Unidades detenidas. null = sin límite. */
  filtroUnidades: function (usuario) {
    if (!this.activo() || !soloPorEtiquetas_(usuario)) return null;
    const u = DistribucionService.datos_().usuarioDe[usuario.id];
    if (!u || this.partes_(u.circuitos)[0] === '*') return u ? null : () => false;
    const ok = {};
    DB.table('unidades').all().forEach((x) => {
      const suyos = this.partes_(x.circuitos_ids);
      if (!(suyos.length ? suyos : [x.circuito_id]).some((c) => this.cubreCircuito_(u, c))) return;
      ok[String(x.id)] = true; ok[String(x.economico)] = true;
    });
    return (unidadId) => ok[String(unidadId)] === true;
  },

  // ---------- Usuarios ----------
  circuitosValidos_: function (l) {
    if (!Array.isArray(l) || !l.length) throw new Error('Elige al menos un circuito. Para que vea todos, marca "Todos".');
    if (l.indexOf('*') !== -1) return '*';
    const hay = {};
    DB.table('circuitos').all().forEach((c) => { hay[c.id] = true; });
    l.forEach((c) => { if (!hay[c]) throw new Error('Hay un circuito que ya no existe.'); });
    return l.map(String).filter((x, i, a) => a.indexOf(x) === i).join(';');
  },
  /**
   * Perfil, departamento y circuitos de un usuario. Devuelve los datos con su rol.
   * datos.perfil_id = el perfil elegido (también los departamentos). Sin él, se usan rol, area y departamento_id.
   * Antes de aplicar, el rol no cambia y los usuarios nuevos quedan en Consulta (no ven tickets): así nadie gana acceso antes de tiempo.
   */
  prepararUsuario: function (datos, actual, admin) {
    const esAdmin = PerfilService.esAdmin(admin), activo = this.activo();
    if (datos.perfil_id) {
      const p = PerfilService.por(datos.perfil_id);
      if (!p || p.oculto) throw new Error('Elige un perfil válido.');
      datos = Object.assign({}, datos, p.alcance === 'listas' ? { departamento_id: p.id, perfil_id: '', rol: '' }
        : { departamento_id: '', rol: p.rol, area: p.area, perfil_id: p.rol === PerfilService.ROL ? p.id : '' });
    } else {
      datos = Object.assign({}, datos, { perfil_id: datos.rol === PerfilService.ROL && actual && actual.rol === PerfilService.ROL ? actual.perfil_id : '' });
      if (datos.rol === PerfilService.ROL && !datos.perfil_id && !datos.departamento_id) throw new Error('Elige un perfil válido.');
    }
    if (datos.departamento_id) datos.perfil_id = '';
    const d = Object.assign({}, datos);
    const X = this.leer_([]);
    const previo = this.deptoDe_(X, actual);
    let depto = null;
    if (d.departamento_id) {
      depto = X.deptos[d.departamento_id];
      if (!depto) throw new Error('Elige un departamento válido.');
      const rolFinal = depto.rol;
      if (activo) d.rol = rolFinal;
      else {
        if (!esAdmin && (!previo || previo.id !== depto.id)) throw new Error('Mientras se preparan los departamentos, solo Admin puede asignarlos.');
        d.rol = actual && soloPorEtiquetas_(actual) ? actual.rol : 'Consulta';
      }
    } else if (d.rol && soloPorEtiquetas_(d)) {
      depto = previo && actual.rol === d.rol ? previo : X.porRol[d.rol] || null;
      if (activo && !depto) throw new Error('Elige el departamento.');
      if (activo) d.rol = depto.rol;
    }
    const antes = actual ? String(actual.circuitos || '') : '';
    if (!depto) {
      d.departamento_id = ''; d.circuitos = '';
      return d;
    }
    const explicito = !!datos.departamento_id || (actual && !!actual.departamento_id);
    d.departamento_id = explicito || activo ? depto.id : '';
    if (!activo && !esAdmin) d.circuitos = antes;
    else if (d.circuitos !== undefined) d.circuitos = this.circuitosValidos_(d.circuitos);
    else d.circuitos = antes;
    if (!d.circuitos && (activo || (esAdmin && datos.departamento_id))) throw new Error('Elige al menos un circuito. Para que vea todos, marca "Todos".');
    return d;
  },
  textoCircuitos_: function (v, circuitos) {
    const ids = this.partes_(v);
    return !ids.length ? '—' : ids[0] === '*' ? 'Todos' : ids.map((c) => (circuitos[c] || {}).nombre || '?').join(', ');
  },
  /** Cambios de departamento y circuitos, para la bitácora. */
  cambiosUsuario: function (antes, despues) {
    const X = this.leer_([]), circ = {}, out = [];
    DB.table('circuitos').all().forEach((c) => { circ[c.id] = c; });
    const n = (u) => (X.deptos[u.departamento_id] || {}).nombre || '—';
    if (String(antes.departamento_id || '') !== String(despues.departamento_id || '')) out.push('departamento: ' + n(antes) + ' → ' + n(despues));
    if (String(antes.circuitos || '') !== String(despues.circuitos || '')) out.push('circuitos: ' + this.textoCircuitos_(antes.circuitos, circ) + ' → ' + this.textoCircuitos_(despues.circuitos, circ));
    return out;
  },
  /** Datos para mostrar a los usuarios en Configuración. */
  publico: function (X, u) {
    const d = this.deptoDe_(X, u);
    return {
      departamento_id: d ? d.id : '', departamento: d ? d.nombre : '', circuitos: this.partes_(u.circuitos), por_listas: soloPorEtiquetas_(u),
    };
  },

  // ---------- Correos que ya no reciben tickets ----------
  bloqueado_: function (correo) { return DB.table('correos_baja').where((x) => this.correo_(x.correo) === this.correo_(correo)); },
  /** Deja de recibir cualquier correo de tickets. No se bloquea si lo usa un usuario activo. */
  bloquear: function (correo, usuario) {
    const m = this.correo_(correo);
    if (!m || DB.table('usuarios').where((u) => u.activo !== false && !esSoloContacto_(u) && this.correo_(u.email) === m).length) return false;
    if (!this.bloqueado_(m).length) {
      DB.table('correos_baja').insert({ correo: m, creado_por: usuario.login || 'sistema', creado_en: new Date() });
      this.log_(usuario, 'Ya no recibe correos de tickets: ' + m);
    }
    DistribucionService.olvidar();
    return true;
  },
  permitir: function (correo, usuario) {
    const filas = this.bloqueado_(correo);
    if (!filas.length) return false;
    DB.table('correos_baja').removeMany(filas.map((x) => x.id));
    this.log_(usuario, 'Puede volver a recibir correos de tickets: ' + this.correo_(correo));
    return true;
  },
  // ---------- Listas ----------
  /** Lo que se agrega a cada lista en la pantalla. */
  datosLista: function (X, l) {
    const esp = l.es_respaldo === true || l.es_seguridad_vial === true, correos = CatalogoService.correos_(l);
    const copia = esp || this.conCopia_(l);
    return {
      departamentos: esp ? [] : this.partes_(l.departamentos).filter((d) => X.deptos[d]), copia: copia, ven: esp ? 0 : this.venLista_(X, l).length,
      aviso: !esp && l.activa !== false && copia && !DistribucionService.vigentes(correos).length ? (correos.length ? 'Todos sus correos son de bajas' : 'Sin correos') : '',
    };
  },
  /** Para quien solo consulta: sin los correos de los usuarios, las bajas ni los pendientes. Las conductas y listas de Seguridad Vial, solo si ve esa área. */
  soloLectura: function (d, areas) {
    const sv = {}, conSV = areas.indexOf('seguridad_vial') !== -1;
    d.tipos.forEach((t) => { if (CatalogoService.esSV_(t)) sv[t.id] = true; });
    const out = Object.assign({}, d, {
      listas: d.listas.filter((l) => !l.es_seguridad_vial), solo_lectura: true, estado: { aplicado: d.estado.aplicado, modelo: d.estado.modelo, bajas: [] },
      departamentos: d.departamentos.map((x) => Object.assign({}, x, { usuarios: x.usuarios.map((u) => ({ nombre: u.nombre, puesto: u.puesto, circuitos: u.circuitos })) })),
    });
    if (conSV) return out;
    const nombres = {};
    d.tipos.forEach((t) => { nombres[t.id] = t.nombre; });
    out.tipos = d.tipos.filter((t) => !sv[t.id]);
    // Una lista que solo tiene conductas no se muestra; si es mixta, se muestra sin ellas
    out.listas = out.listas.filter((l) => !l.tipo_ids.length || l.tipo_ids.some((t) => !sv[t]))
      .map((l) => { const ids = l.tipo_ids.filter((t) => !sv[t]); return Object.assign({}, l, { tipo_ids: ids, tipos: ids.map((t) => nombres[t]).filter(Boolean) }); });
    const celdas = {};
    Object.keys(d.cobertura.celdas).forEach((c) => { celdas[c] = {}; Object.keys(d.cobertura.celdas[c]).forEach((t) => { if (!sv[t]) celdas[c][t] = d.cobertura.celdas[c][t]; }); });
    out.cobertura = Object.assign({}, d.cobertura, { tipos: d.cobertura.tipos.filter((t) => !sv[t.id]), celdas: celdas });
    return out;
  },
  /** Departamentos con sus usuarios activos, para ver quién vería cada lista antes de guardar. */
  paraListas: function () {
    const X = this.leer_();
    const por = {};
    X.usuarios.filter((u) => DistribucionService.puedeEntrar(u)).forEach((u) => {
      const d = this.deptoDe_(X, u);
      if (d) (por[d.id] = por[d.id] || []).push({ nombre: u.nombre || u.usuario, puesto: u.puesto || '', email: this.correo_(u.email), circuitos: this.partes_(u.circuitos) });
    });
    return this.listar().map((d) => ({ id: d.id, nombre: d.nombre, usuarios: (por[d.id] || []).sort((a, b) => String(a.nombre).localeCompare(String(b.nombre))) }));
  },
  /**
   * Valida los departamentos y la copia de una lista normal. l = cómo quedaría { circuito_id, activa }.
   * Si no vienen (datos.departamentos / datos.copia), se conservan los de la lista.
   */
  validarLista: function (datos, actual, l, correos) {
    const X = this.leer_();
    let deptos = this.partes_(actual && actual.departamentos);
    if (datos.departamentos !== undefined) {
      if (!Array.isArray(datos.departamentos)) throw new Error('Los departamentos no son válidos.');
      deptos = datos.departamentos.map(String).filter((x, i, a) => a.indexOf(x) === i);
      deptos.forEach((d) => { if (!X.deptos[d]) throw new Error('Hay un departamento que ya no existe. Actualiza la pantalla.'); });
    }
    const copia = datos.copia !== undefined ? datos.copia === true : datos.departamentos === undefined ? actual && actual.copia === false ? false : true : correos.length > 0;
    if (copia && !correos.length) throw new Error(datos.copia === undefined ? 'La lista necesita al menos un correo.' : 'Escribe al menos un correo o desmarca "Enviar copia por correo".');
    if (!copia && l.activa && !deptos.length) throw new Error('Elige al menos un departamento o marca "Enviar copia por correo".');
    return { departamentos: deptos.join(';'), copia: copia };
  },
  /** Agrega un departamento a varias listas a la vez. */
  agregarAListas: function (deptoId, listaIds, usuario) {
    const X = this.leer_([]), d = X.deptos[deptoId];
    if (!d) throw new Error('Elige el departamento.');
    if (!Array.isArray(listaIds) || !listaIds.length) throw new Error('Elige al menos una lista.');
    const cambios = {}, nombres = [];
    listaIds.forEach((id) => {
      const l = X.listas.filter((x) => x.id === id)[0];
      if (!l || l.es_respaldo === true || l.es_seguridad_vial === true) throw new Error('Hay una lista que no es válida. Actualiza la pantalla.');
      const suyos = this.partes_(l.departamentos);
      if (suyos.indexOf(d.id) !== -1) return;
      cambios[l.id] = { departamentos: suyos.concat([d.id]).join(';'), actualizado_en: new Date() };
      nombres.push(l.nombre);
    });
    if (nombres.length) {
      DB.table('listas_distribucion').updateMany(cambios);
      this.log_(usuario, d.nombre + ' se agregó a: ' + nombres.join(', '));
    }
    return nombres.length;
  },

  /** Listas que tienen un correo y qué pasaría al quitarlo. No guarda nada. */
  buscarCorreo: function (correo) {
    const m = this.correo_(correo);
    if (!AreaService.EMAIL_RE.test(m)) throw new Error('Escribe el correo completo.');
    const X = this.leer_();
    return {
      correo: m, bloqueado: this.bloqueado_(m).length > 0,
      usuario: X.usuarios.some((u) => u.activo !== false && !esSoloContacto_(u) && this.correo_(u.email) === m),
      listas: X.listas.filter((l) => CatalogoService.correos_(l).some((c) => this.correo_(c) === m)).map((l) => {
        const esp = l.es_respaldo === true || l.es_seguridad_vial === true;
        return { id: l.id, nombre: l.nombre, copia: esp || this.conCopia_(l), activa: l.activa !== false, ven: esp ? 0 : this.venLista_(X, l).length,
          unico: !DistribucionService.vigentes(CatalogoService.correos_(l)).some((c) => this.correo_(c) !== m) };
      }),
    };
  },
  /**
   * Quita o reemplaza un correo en todas las listas. datos = { correo, nuevo, solo_usuarios, bloquear }
   * solo_usuarios: el Admin acepta que las listas que se queden sin correos sean solo ticket.
   */
  cambiarCorreo: function (datos, usuario) {
    const b = this.buscarCorreo(datos.correo), m = b.correo, nuevo = this.correo_(datos.nuevo);
    if (nuevo && (nuevo === m || !AreaService.EMAIL_RE.test(nuevo))) throw new Error('El correo nuevo no es válido.');
    if (nuevo && !DistribucionService.vigentes([nuevo]).length) throw new Error('El correo nuevo es de una baja. Primero permite que vuelva a recibir correos.');
    if (!b.listas.length && datos.bloquear !== true) throw new Error('Ese correo no está en ninguna lista.');
    const solas = nuevo ? [] : b.listas.filter((l) => l.unico);
    const aUsuarios = solas.filter((l) => l.activa && l.copia);
    if (aUsuarios.length && datos.solo_usuarios !== true) throw new Error('Confirma que estas listas ya no manden correo (solo ticket): ' + aUsuarios.map((l) => l.nombre).join(', ') + '.');
    const deUsuarios = {}, cambios = {};
    solas.forEach((l) => { deUsuarios[l.id] = true; });
    b.listas.forEach((x) => {
      const l = DB.table('listas_distribucion').find(x.id), out = [];
      CatalogoService.correos_(l).forEach((c) => { const v = this.correo_(c) === m ? nuevo : c; if (v && !out.some((y) => this.correo_(y) === this.correo_(v))) out.push(v); });
      cambios[l.id] = Object.assign({ correos: out.join(', '), actualizado_en: new Date() }, deUsuarios[l.id] ? { copia: false } : {});
    });
    if (b.listas.length) {
      DB.table('listas_distribucion').updateMany(cambios);
      this.log_(usuario, m + (nuevo ? ' → ' + nuevo : ': se quitó') + ' en: ' + b.listas.map((l) => l.nombre).join(', ') + (aUsuarios.length ? ' · Ahora son solo ticket: ' + aUsuarios.map((l) => l.nombre).join(', ') : ''));
    }
    return { listas: b.listas.length, bloqueado: datos.bloquear === true && this.bloquear(m, usuario) };
  },

  // ---------- Revisar y aplicar (una sola vez) ----------
  estado: function () {
    const X = this.leer_();
    const activas = X.listas.filter((l) => l.activa !== false && l.es_respaldo !== true && l.es_seguridad_vial !== true);
    return {
      aplicado: this.activo(), modelo: DistribucionService.modelo(), faltan: this.faltan_(X).length, listas: activas.length,
      sin_departamento: activas.filter((l) => !this.partes_(l.departamentos).some((d) => X.deptos[d])).length,
      con_aviso: X.listas.filter((l) => this.datosLista(X, l).aviso).length,
      bajas: DB.table('correos_baja').all().map((x) => this.correo_(x.correo)).sort(),
    };
  },
  /** Usuarios con acceso a los que les falta el departamento o los circuitos. */
  faltan_: function (X) {
    return X.usuarios.filter((u) => !esSoloContacto_(u) && soloPorEtiquetas_(u) && DistribucionService.puedeEntrar(u) && (!this.deptoDe_(X, u) || !this.partes_(u.circuitos).length));
  },
  /**
   * Compara lo que se usa hoy con las listas y los departamentos. No guarda nada.
   * huella identifica lo que revisó el Admin: solo se aplica si nada cambió después.
   */
  revisar: function () {
    DistribucionService.olvidar();
    if (this.activo()) throw new Error('Los departamentos ya están en uso.');
    const DS = DistribucionService, D = DS.datos_(), X = this.leer_(D.listaUsuarios);
    const vig = (l) => DS.vigentes(l);
    const limpio = (l) => l.map((c) => this.correo_(c)).filter((c, i, a) => c && a.indexOf(c) === i).sort();

    // 1) Correos: cada circuito con cada tipo y conducta. Con etiquetas, los urgentes hoy siempre se envían: también se comparan
    const correos = [];
    let total = 0;
    const comparar = (circuito, tipo, a, b, nota) => {
      total++;
      const x = limpio(a.correos), y = limpio(b.correos);
      const dejan = x.filter((c) => y.indexOf(c) === -1), agregan = y.filter((c) => x.indexOf(c) === -1);
      if (dejan.length || agregan.length || a.modo !== b.modo) correos.push({ circuito: circuito, tipo: tipo, antes: a.modo, despues: b.modo, dejan: dejan, agregan: agregan, nota: nota });
    };
    const activos = (m) => Object.keys(m).filter((k) => m[k].activo !== false);
    activos(D.circuitos).forEach((c) => {
      const circ = D.circuitos[c].nombre;
      activos(D.tipos).forEach((t) => {
        const q = { circuito_id: c, tipo_id: t }, urg = DS.urgente(t, 'segura'), b = this.destino_(X, q, vig);
        comparar(circ, D.tipos[t].nombre, DS.destino(Object.assign({ zona_riesgo: 'segura' }, q)), b, urg ? 'Urgente' : '');
        if (D.modelo === 'etiquetas' && !urg) comparar(circ, D.tipos[t].nombre, DS.destino(Object.assign({ zona_riesgo: 'amenaza_inmediata' }, q)), b, 'Con amenaza inmediata');
      });
      activos(D.conductas).forEach((t) => { const q = { circuito_id: c, tipo_id: t }; comparar(circ, D.conductas[t].nombre, DS.destinoSV(q), this.destino_(X, q, vig), 'Seguridad Vial'); });
    });

    // 2) Accesos: cada usuario que depende de su departamento y quienes hoy ven tickets por sus etiquetas
    const tickets = DB.table('tickets').all();
    const accesos = [];
    D.listaUsuarios.filter((u) => !esSoloContacto_(u) && DS.puedeEntrar(u)).forEach((u) => {
      const porDepto = soloPorEtiquetas_(u), d = this.deptoDe_(X, u);
      if (!porDepto && !DS.tieneEtiquetas(u.id)) return;
      const yo = Object.assign({}, u, { login: u.usuario });
      let antes = 0, despues = 0, gana = 0, pierde = 0;
      tickets.forEach((t) => {
        const propio = !porDepto && puedeVer_(yo, t);
        const a = propio || (porDepto && puedeVer_(yo, t)) || DS.cubre(u, t), b = propio || this.ve_(X, u, t);
        if (a) antes++;
        if (b) despues++;
        if (a && !b) pierde++;
        if (b && !a) gana++;
      });
      const svAntes = porDepto && DS.tieneEspecial(u.id, 'seguridad_vial'), svDespues = porDepto && this.veSV_(X, u, D.conductas);
      accesos.push({
        nombre: u.nombre || u.usuario, usuario: u.usuario, departamento: d ? d.nombre : porDepto ? '' : PerfilService.nombre(u), circuitos: porDepto ? this.textoCircuitos_(u.circuitos, D.circuitos) : '',
        antes: antes, despues: despues, gana: gana, pierde: pierde, funciones: d && d.permisos.slice().sort().join() !== ((PerfilService.de(u) || {}).permisos || []).slice().sort().join() ? (d.permisos.length ? 'Las de ' + d.nombre : 'Solo consulta') : '',
        sv: svAntes === svDespues ? '' : svDespues ? 'gana' : 'pierde', falta: porDepto && (!d || !this.partes_(u.circuitos).length),
      });
    });
    accesos.sort((a, b) => (b.falta ? 1 : 0) - (a.falta ? 1 : 0) || b.pierde + b.gana - a.pierde - a.gana || String(a.nombre).localeCompare(String(b.nombre)));

    const e = this.estado();
    const firma = {
      modelo: D.modelo, correos: correos, bajas: Object.keys(DS.bajas_()).sort(), deptos: this.lista_().map((d) => [d.id, d.activo, d.permisos.join()]).sort(),
      usuarios: D.listaUsuarios.map((u) => [u.id, u.rol, u.departamento_id || '', u.circuitos || '', DS.puedeEntrar(u)].join('|')).sort(),
      listas: X.listas.map((l) => [l.id, l.circuito_id || '', l.tipo_ids || '', l.departamentos || '', this.conCopia_(l), l.correos || '', l.activa !== false].join('|')).sort(),
    };
    return {
      modelo: D.modelo, total: total, correos: correos, accesos: accesos, sin_departamento: e.sin_departamento, listas: e.listas,
      avisos: X.listas.map((l) => ({ nombre: l.nombre, aviso: this.datosLista(X, l).aviso })).filter((l) => l.aviso),
      puede: !accesos.some((a) => a.falta), huella: Crypto.sha256Hex(JSON.stringify(firma)).slice(0, 24),
    };
  },
  /**
   * Orden seguro: 1) correos de las bajas y departamento (todavía no se usan); 2) se cambia el modelo; 3) los roles.
   * Si se corta antes del paso 3, nadie tiene permisos de más; al repetirlo se completa.
   */
  aplicar: function (huella, usuario) {
    DistribucionService.olvidar();
    if (this.activo()) { this.ajustarRoles_(); return true; }
    const r = this.revisar();
    if (!r.puede) throw new Error('Asigna el departamento y los circuitos que faltan en Usuarios.');
    if (huella !== r.huella) throw new Error('Algo cambió después de la revisión. Revisa otra vez antes de aplicar.');
    const DS = DistribucionService, D = DS.datos_(), X = this.leer_(D.listaUsuarios);
    const ya = {};
    DB.table('correos_baja').all().forEach((x) => { ya[this.correo_(x.correo)] = true; });
    const nuevas = Object.keys(DS.bajas_()).filter((c) => !ya[c]).map((c) => ({ correo: c, creado_por: usuario.login, creado_en: new Date() }));
    if (nuevas.length) DB.table('correos_baja').insertMany(nuevas);
    const cambios = {};
    D.listaUsuarios.forEach((u) => { const d = this.deptoDe_(X, u); if (d) cambios[u.id] = { departamento_id: d.id }; });
    if (Object.keys(cambios).length) DB.table('usuarios').updateMany(cambios);
    Parametros.set(DS.P_MODELO, this.MODELO);
    DS.olvidar(); PerfilService.olvidar();
    this.ajustarRoles_();
    this.log_(usuario, 'SE APLICARON LAS LISTAS CON DEPARTAMENTOS (antes: ' + r.modelo + '). Correos con cambios: ' + r.correos.length + '. Usuarios que ganan o pierden acceso: ' + r.accesos.filter((a) => a.gana || a.pierde || a.sv).length);
    return true;
  },
  ajustarRoles_: function () {
    const X = this.leer_(), cambios = {};
    X.usuarios.forEach((u) => { const d = this.deptoDe_(X, u); if (d && u.rol !== d.rol) cambios[u.id] = { rol: d.rol }; });
    if (Object.keys(cambios).length) DB.table('usuarios').updateMany(cambios);
    DistribucionService.olvidar();
  },
};
