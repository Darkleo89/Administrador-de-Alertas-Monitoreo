/**
 * Perfiles: qué tickets ve cada tipo de usuario y qué puede hacer. Solo el Admin los crea y edita. Reglas en docs/perfiles.md
 *
 *   alcance: estacion (los de su estación, con turno) | area (todos los de sus áreas) | listas (los de sus listas y circuitos)
 *   Los de alcance "listas" son los departamentos (DepartamentoService).
 *
 * Todos se guardan en la tabla `departamentos` (asegurar() agrega los de base que falten). CONFIG define los ids y los permisos iniciales.
 * Los de Admin siempre salen del código: su fila es solo informativa.
 * Un perfil que no existe o está desactivado no da ningún permiso.
 */
const PerfilService = {
  ADMIN: 'fe9a0000-0000-4000-8000-000000000001',
  SUP_MONITOREO: 'fe9a0000-0000-4000-8000-000000000003',
  CONSULTA: 'fe9a0000-0000-4000-8000-000000000008',
  ROL: 'Perfil',   // rol de quienes usan un perfil propio: no coincide con ningún rol anterior
  ALCANCES: { estacion: 'Los de su estación, con turno', area: 'Todos los de sus áreas', listas: 'Solo los de sus listas y circuitos' },
  /** en: alcances que lo permiten. requiere: se agrega solo. area: necesita esa área. gestion: función de administración.
   *  sin_pantalla: todavía no tiene botón; no se ofrece, pero se conserva al editar o copiar un perfil. */
  PERMISOS: [
    { k: 'atender', grupo: 'Alarmas y tickets', t: 'Atender alarmas, y crear y corregir tickets', en: ['estacion', 'area'], requiere: ['notas'] },
    { k: 'supervisar', grupo: 'Alarmas y tickets', t: 'Ver las alarmas que atiende su equipo y reasignarlas', en: ['area'], requiere: ['atender'], gestion: true },
    { k: 'correcciones', grupo: 'Alarmas y tickets', t: 'Pedir correcciones y corregir tickets sin límite de días', en: ['area'], requiere: ['atender'], gestion: true },
    { k: 'reabrir', grupo: 'Alarmas y tickets', t: 'Reabrir tickets anteriores, con motivo', en: ['area'], requiere: ['atender'], gestion: true },
    { k: 'notas', grupo: 'Alarmas y tickets', t: 'Ver el historial de los tickets y agregar notas', en: ['estacion', 'area', 'listas'] },
    { k: 'eta', grupo: 'Otras pantallas', t: 'Ver Citas / ETA', en: ['estacion', 'area', 'listas'] },
    { k: 'inactivas', grupo: 'Otras pantallas', t: 'Ver Unidades detenidas', en: ['estacion', 'area', 'listas'] },
    { k: 'clasificar', grupo: 'Otras pantallas', t: 'Registrar la causa y el responsable de las unidades detenidas', en: ['estacion', 'area', 'listas'], requiere: ['inactivas'], sin_pantalla: true },
    { k: 'capacitacion', grupo: 'Otras pantallas', t: 'Ver Capacitación', en: ['estacion', 'area', 'listas'] },
    // Qué datos ve sale de su alcance: equipo (con 'desempeno'), sus tickets (departamentos) o sus propios casos (los demás)
    { k: 'tablero', grupo: 'Otras pantallas', t: 'Ver el tablero y analizar sus tickets', en: ['estacion', 'area', 'listas'] },
    { k: 'turnos', grupo: 'Equipo', t: 'Ver los turnos y cerrarlos', en: ['area'], gestion: true },
    { k: 'desempeno', grupo: 'Equipo', t: 'Ver el desempeño del equipo, también en el tablero y el análisis', en: ['area'], requiere: ['tablero'], gestion: true },
    { k: 'usuarios', grupo: 'Configuración', t: 'Crear y editar usuarios que no administran', en: ['area'], gestion: true },
    { k: 'supervisores', grupo: 'Configuración', t: 'Crear y editar supervisores de Monitoreo', en: ['area'], requiere: ['usuarios'], area: 'monitoreo', gestion: true },
    { k: 'catalogos', grupo: 'Configuración', t: 'Administrar catálogos, sincronizar estaciones y ver la bitácora', en: ['area'], gestion: true },
    { k: 'listas', grupo: 'Configuración', t: 'Consultar Listas y cobertura, sin editar', en: ['area'], area: 'monitoreo', gestion: true },
  ],

  // ---------- Datos (se leen una vez por petición) ----------
  cache_: null, modelo_: null,
  olvidar: function () { this.cache_ = null; this.modelo_ = null; },
  partes_: function (s) { return String(s || '').split(';').map((x) => x.trim()).filter(Boolean); },
  permiso_: function (k) { return this.PERMISOS.filter((p) => p.k === k)[0] || null; },
  /** Todos, también los desactivados y el de Consulta (interno). */
  lista_: function () {
    if (this.cache_) return this.cache_;
    const filas = {}, out = [], usados = {};
    DB.table('departamentos').all().forEach((d) => { if (!filas[d.id]) filas[d.id] = d; });   // si se repite un id, cuenta la primera fila (la que se edita)
    // Quien ve el desempeño del equipo siempre tiene el tablero (los perfiles guardados antes de existir ese permiso no lo tienen)
    const conRequeridos = (l) => (l.indexOf('desempeno') !== -1 && l.indexOf('tablero') === -1 ? l.concat(['tablero']) : l);
    const guardados = (f, defecto) => conRequeridos(f && f.permisos ? this.partes_(f.permisos).filter((k) => this.permiso_(k)) : defecto);
    const base = CONFIG.PERFILES_BASE.concat(CONFIG.DEPARTAMENTOS_BASE.map((d) => Object.assign({ alcance: 'listas' }, d)));
    const deBase = {};
    base.forEach((b) => { deBase[b.id] = true; });
    Object.keys(filas).filter((id) => !deBase[id] && filas[id].activo !== false).forEach((id) => { usados[CatalogoService.clave(filas[id].nombre)] = true; });
    base.forEach((b) => {
      const f = b.id === this.ADMIN || b.id === this.CONSULTA ? null : filas[b.id];
      const permisos = b.id === this.ADMIN ? this.PERMISOS.map((p) => p.k) : guardados(f, b.permisos);
      const nombre = (f && f.nombre) || b.nombre;
      out.push({
        // Si ya existía un departamento con ese nombre, se distinguen
        id: b.id, nombre: b.alcance !== 'listas' && !(f && f.nombre) && usados[CatalogoService.clave(nombre)] ? nombre + ' (perfil)' : nombre,
        alcance: b.alcance, areas: (b.areas || []).slice(), permisos: permisos.slice(), rol: b.rol, area: b.area || '', base: true, activo: true,
        oculto: b.id === this.CONSULTA, version: this.version_(f), plantilla: (f && f.tablero_plantilla) || '',
        modificado: permisos.slice().sort().join() !== b.permisos.slice().sort().join() && b.id !== this.ADMIN,
      });
    });
    Object.keys(filas).filter((id) => !deBase[id]).forEach((id) => {
      const f = filas[id], alcance = this.ALCANCES[f.alcance] ? f.alcance : 'listas';
      out.push({
        id: id, nombre: f.nombre, alcance: alcance, areas: alcance === 'area' ? this.partes_(f.areas).filter((a) => CONFIG.BANDEJAS[a]) : alcance === 'estacion' ? ['monitoreo'] : [],
        permisos: guardados(f, []).filter((k) => this.permiso_(k).en.indexOf(alcance) !== -1), rol: alcance === 'listas' ? 'Consulta' : this.ROL, area: '',
        base: false, activo: f.activo !== false, oculto: false, version: this.version_(f), modificado: true, plantilla: f.tablero_plantilla || '',
      });
    });
    this.cache_ = out;
    return out;
  },
  /** Guarda en la base los perfiles de base que falten, con los permisos que ya tienen. No cambia los que ya están. Lo llama el ciclo automático. */
  asegurar: function () {
    this.olvidar();
    const hay = {};
    DB.table('departamentos').all().forEach((d) => { hay[d.id] = true; });
    const faltan = this.lista_().filter((p) => p.base && !p.oculto && !hay[p.id])
      .map((p) => ({ id: p.id, nombre: p.nombre, activo: true, alcance: p.alcance, areas: p.areas.join(';'), permisos: p.permisos.join(';') || '-', actualizado_en: '' }));
    if (faltan.length) DB.table('departamentos').insertMany(faltan);
    this.olvidar(); DistribucionService.olvidar();
    return faltan.length;
  },
  version_: function (f) { return f && f.actualizado_en ? String(new Date(f.actualizado_en).getTime()) : ''; },
  activos: function () { return this.lista_().filter((p) => p.activo && !p.oculto); },
  por: function (id) { return this.lista_().filter((p) => p.id === id && p.activo)[0] || null; },

  // ---------- Perfil de un usuario ----------
  deBase_: function (rol, area) {
    const l = this.lista_().filter((p) => p.base && p.rol === rol && rol !== this.ROL);
    return (rol === 'Supervisor' ? l.filter((p) => p.area === (CONFIG.BANDEJAS[area] ? area : ''))[0] : l[0]) || null;
  },
  conDepartamentos_: function () {
    if (this.modelo_ === null) this.modelo_ = Parametros.get(DistribucionService.P_MODELO) || '';
    return this.modelo_ === DepartamentoService.MODELO;
  },
  /** Perfil que hoy da los permisos. null = ninguno. Admin siempre es Admin. */
  de: function (u) {
    if (!u) return null;
    if (u.rol === 'Admin') return this.deBase_('Admin');
    if (u.rol === this.ROL) { const p = this.por(u.perfil_id); return p && p.alcance !== 'listas' ? p : null; }
    if (!soloPorEtiquetas_(u)) return this.deBase_(u.rol, u.area);
    if (this.conDepartamentos_() && u.departamento_id) { const d = this.por(u.departamento_id); return d && d.alcance === 'listas' ? d : null; }
    return u.rol === 'Consulta' ? this.por(this.CONSULTA) : this.deBase_(u.rol);
  },
  /** Perfil elegido. Mientras se preparan los departamentos, puede ser distinto del que hoy da los permisos. */
  elegido: function (u) {
    if (!u) return null;
    const d = soloPorEtiquetas_(u) && u.departamento_id ? this.por(u.departamento_id) : null;
    return d && d.alcance === 'listas' ? d : this.de(u);
  },
  nombre: function (u) { const p = this.elegido(u); return p ? p.nombre : 'Sin perfil'; },
  esAdmin: function (u) { return !!u && u.rol === 'Admin'; },
  /** ¿Puede hacer esto? 'admin' = exclusivo del Admin. */
  puede: function (u, permiso) {
    if (this.esAdmin(u)) return true;
    const p = permiso === 'admin' ? null : this.de(u);
    return !!p && p.permisos.indexOf(permiso) !== -1;
  },
  alcance: function (u) { const p = this.de(u); return p ? p.alcance : ''; },
  /** Áreas que ve quien no depende de listas. */
  areas: function (u) { const p = this.de(u); return p && p.alcance !== 'listas' ? p.areas : []; },
  /** Atiende Seguridad Vial sin supervisar: se le pueden asignar sus alarmas. */
  esAnalistaSV: function (u) {
    return !this.esAdmin(u) && this.puede(u, 'atender') && !this.puede(u, 'supervisar') && this.alcance(u) === 'area' && this.areas(u).indexOf('seguridad_vial') !== -1;
  },

  // ---------- Quién puede administrar a quién ----------
  esGestion_: function (p) { return p.permisos.some((k) => this.permiso_(k).gestion); },
  /** Todo lo que permite `p` también lo permite `mio`. */
  incluye_: function (mio, p) {
    const areas = p.alcance === 'listas' ? [] : p.areas;
    return p.permisos.every((k) => mio.permisos.indexOf(k) !== -1) && areas.every((a) => mio.areas.indexOf(a) !== -1);
  },
  /**
   * ¿`gestor` puede crear, editar o restablecer la contraseña de alguien con el perfil `p`?
   *  - Con funciones de administración: solo el Admin. Excepción: Supervisor de Monitoreo (permiso "supervisores"), si no tiene más permisos que el gestor.
   *  - De solo consulta: solo el Admin.
   *  - De base sin cambios: como siempre. Los demás: solo si no tienen más permisos ni áreas que el gestor.
   */
  puedeAdministrar: function (gestor, p) {
    if (this.esAdmin(gestor)) return true;
    const mio = this.de(gestor);
    if (!mio || !p || p.id === this.ADMIN || p.id === mio.id || mio.permisos.indexOf('usuarios') === -1) return false;
    if (this.esGestion_(p)) return p.id === this.SUP_MONITOREO && mio.permisos.indexOf('supervisores') !== -1 && this.incluye_(mio, p);
    if (p.alcance === 'listas' && !p.permisos.length) return false;
    return (p.base && !p.modificado) || this.incluye_(mio, p);
  },
  /** Como puedeAdministrar, con el perfil que hoy usa la persona y el que tiene elegido. */
  puedeAdministrarA: function (gestor, u) { return this.puedeAdministrar(gestor, this.de(u)) && this.puedeAdministrar(gestor, this.elegido(u)); },
  /** Siempre debe quedar otro Admin activo que pueda entrar. */
  cuidarAdmin: function (id) {
    if (!DB.table('usuarios').where((u) => u.id !== id && u.rol === 'Admin' && DistribucionService.puedeEntrar(u)).length) throw new Error('Es el único Admin activo. Primero agrega a otro.');
  },

  // ---------- Pantalla Perfiles (solo Admin) ----------
  publico_: function (p) {
    return { id: p.id, nombre: p.nombre, alcance: p.alcance, areas: p.areas, permisos: p.permisos, base: p.base, editable: p.id !== this.ADMIN, version: p.version, plantilla: p.plantilla || '' };
  },
  /** Perfiles que puede asignar `gestor`. */
  paraUsuarios: function (gestor) {
    const orden = { listas: 0, estacion: 1, area: 1 };
    return this.activos().filter((p) => this.puedeAdministrar(gestor, p)).sort((a, b) => orden[a.alcance] - orden[b.alcance]).map((p) => this.publico_(p));
  },
  usuarios_: function (id) { return DB.table('usuarios').where((u) => !esSoloContacto_(u) && ((this.elegido(u) || {}).id === id || (this.de(u) || {}).id === id)); },
  admin: function () {
    this.olvidar();
    const n = {};
    DB.table('usuarios').where((u) => u.activo !== false && !esSoloContacto_(u)).forEach((u) => { const p = this.elegido(u); if (p) n[p.id] = (n[p.id] || 0) + 1; });
    return {
      perfiles: this.activos().map((p) => Object.assign(this.publico_(p), { usuarios: n[p.id] || 0 })),
      permisos: this.PERMISOS, alcances: this.ALCANCES, areas: CONFIG.BANDEJAS, plantillas: TableroService.plantillas(),
    };
  },
  /** Valida y completa los permisos: agrega los que otro necesita y rechaza los que no son de ese alcance o área. */
  validar_: function (permisos, alcance, areas) {
    if (!Array.isArray(permisos)) throw new Error('Los permisos no son válidos.');
    const out = [];
    const agregar = (k) => {
      const p = this.permiso_(k);
      if (!p) throw new Error('Hay un permiso que no existe. Actualiza la pantalla.');
      if (out.indexOf(k) !== -1) return;
      if (p.en.indexOf(alcance) === -1) throw new Error('"' + p.t + '" no se puede usar con "' + this.ALCANCES[alcance] + '".');
      if (p.area && areas.indexOf(p.area) === -1) throw new Error('"' + p.t + '" necesita el área ' + CONFIG.BANDEJAS[p.area] + '.');
      out.push(k);
      (p.requiere || []).forEach(agregar);
    };
    permisos.map(String).forEach(agregar);
    if (alcance === 'estacion') agregar('atender');   // solo sirve para atender alarmas
    return this.PERMISOS.map((p) => p.k).filter((k) => out.indexOf(k) !== -1);
  },
  /**
   * Crea o cambia un perfil. datos = { id?, nombre, alcance, areas[], permisos[], plantilla (del tablero; '' = automática), version, confirmar, quitar? }
   * El alcance se elige al crearlo; las áreas de los de base no cambian.
   * Si afecta a usuarios y no viene confirmar, no guarda y devuelve { revisar: { usuarios, gana, pierde } }.
   */
  guardar: function (datos, usuario) {
    if (!this.esAdmin(usuario)) throw new Error('Solo Admin puede cambiar los perfiles.');
    this.olvidar();
    datos = datos || {};
    const repo = DB.table('departamentos');
    const p = datos.id ? this.lista_().filter((x) => x.id === datos.id && x.activo && !x.oculto)[0] : null;
    if (datos.id && !p) throw new Error('Perfil no encontrado.');
    if (p && p.id === this.ADMIN) throw new Error('El perfil Admin no se puede cambiar.');
    if (p && datos.version !== undefined && String(datos.version) !== p.version) throw new Error('Otra persona cambió este perfil. Vuelve a abrirlo.');
    if (datos.quitar === true) return this.quitar_(p, usuario);

    const nombre = String(datos.nombre || '').trim().replace(/\s+/g, ' ');
    if (nombre.length < 2 || nombre.length > 60) throw new Error('El nombre debe tener de 2 a 60 caracteres.');
    const K = (s) => CatalogoService.clave(s);
    if (this.lista_().some((x) => x.activo && (!p || x.id !== p.id) && K(x.nombre) === K(nombre))) throw new Error('Ya existe un perfil con ese nombre.');
    const alcance = p ? p.alcance : String(datos.alcance || 'listas');
    if (!Object.prototype.hasOwnProperty.call(this.ALCANCES, alcance)) throw new Error('Elige qué tickets ve.');
    let areas = alcance === 'estacion' ? ['monitoreo'] : [];
    if (alcance === 'area') {
      areas = p && (p.base || datos.areas === undefined) ? p.areas : Object.keys(CONFIG.BANDEJAS).filter((a) => Array.isArray(datos.areas) && datos.areas.indexOf(a) !== -1);
      if (!areas.length) throw new Error('Elige al menos un área.');
    }
    const permisos = this.validar_(datos.permisos === undefined ? (p ? p.permisos : []) : datos.permisos, alcance, areas);

    const plantilla = datos.plantilla === undefined ? (p ? p.plantilla || '' : '') : String(datos.plantilla || '');
    if (plantilla && !TableroService.PLANTILLAS[plantilla]) throw new Error('Elige una plantilla del tablero válida.');
    const texto = (k) => this.permiso_(k).t, area = (a) => 'Ver lo de ' + CONFIG.BANDEJAS[a];
    const gana = permisos.filter((k) => !p || p.permisos.indexOf(k) === -1).map(texto).concat(areas.filter((a) => !p || p.areas.indexOf(a) === -1).map(area));
    const pierde = !p ? [] : p.permisos.filter((k) => permisos.indexOf(k) === -1).map(texto).concat(p.areas.filter((a) => areas.indexOf(a) === -1).map(area));
    const afectados = p && (gana.length || pierde.length) ? this.usuarios_(p.id).filter((u) => u.activo !== false) : [];
    if (afectados.length && datos.confirmar !== true) {
      return { revisar: { usuarios: afectados.map((u) => ({ nombre: u.nombre || u.usuario, despues: (this.de(u) || {}).id !== p.id })), gana: gana, pierde: pierde } };
    }
    const campos = { nombre: nombre, activo: true, alcance: alcance, areas: areas.join(';'), permisos: permisos.join(';') || '-', tablero_plantilla: plantilla, actualizado_en: new Date() };
    let r = p ? repo.update(p.id, campos) : repo.insert(campos);
    if (!r) r = repo.insert(Object.assign({ id: p.id }, campos));
    bitacora_('', '', usuario.login || 'sistema', 'perfil', (p ? 'Perfil ' + p.nombre + (p.nombre !== nombre ? ' → ' + nombre : '') : 'Perfil nuevo: ' + nombre + ' (' + this.ALCANCES[alcance] + ')') +
      (plantilla !== (p ? p.plantilla || '' : '') ? ' · Plantilla del tablero: ' + (plantilla ? TableroService.PLANTILLAS[plantilla].t : 'automática') : '') +
      (gana.length ? ' · Agrega: ' + gana.join(', ') : '') + (pierde.length ? ' · Quita: ' + pierde.join(', ') : '') + (afectados.length ? ' · Usuarios: ' + afectados.length : ''));
    this.olvidar(); DistribucionService.olvidar();
    return { id: r.id };
  },
  quitar_: function (p, usuario) {
    if (!p || p.base) throw new Error('Este perfil no se puede quitar.');
    // También cuentan los usuarios de baja: al reactivarlos se quedarían sin perfil
    const suyos = DB.table('usuarios').where((u) => !esSoloContacto_(u) && (u.perfil_id === p.id || u.departamento_id === p.id));
    if (suyos.length) throw new Error('Primero cambia de perfil a sus usuarios' + (suyos.every((u) => u.activo === false) ? ', que están de baja' : '') + ': ' + suyos.slice(0, 5).map((u) => u.nombre || u.usuario).join(', ') + (suyos.length > 5 ? '…' : '') + '.');
    if (DB.table('listas_distribucion').where((l) => this.partes_(l.departamentos).indexOf(p.id) !== -1).length) throw new Error('Primero quítalo de las listas.');
    DB.table('departamentos').update(p.id, { activo: false, actualizado_en: new Date() });
    bitacora_('', '', usuario.login || 'sistema', 'perfil', 'Perfil eliminado: ' + p.nombre);
    this.olvidar(); DistribucionService.olvidar();
    return { id: p.id };
  },
};
