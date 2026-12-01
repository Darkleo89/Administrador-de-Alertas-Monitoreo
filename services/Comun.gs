/**
 * Utilidades de negocio compartidas por los servicios (portables, sin APIs de Google).
 */
const Parametros = {
  get: function (clave) {
    const r = DB.table('parametros').find(clave);
    return r ? r.valor : null;
  },
  set: function (clave, valor) {
    const repo = DB.table('parametros');
    const datos = { valor: valor === null || valor === undefined ? '' : String(valor), actualizado_en: new Date() };
    if (!repo.update(clave, datos)) repo.insert(Object.assign({ id: clave }, datos));
  },
  /** Consecutivo atómico (para folios). */
  siguiente: function (clave) {
    const repo = DB.table('parametros');
    const r = repo.updateIf(clave, () => true, (row) => ({ valor: String(Number(row.valor || 0) + 1), actualizado_en: new Date() }));
    if (r) return Number(r.valor);
    repo.insert({ id: clave, valor: '1', actualizado_en: new Date() });
    return 1;
  },
};

/** Registro de auditoría (bitácora) de cada acción sobre alarmas y tickets. */
function bitacora_(alarmaId, ticketId, usuario, accion, nota) {
  DB.table('seguimientos').insert({
    alarma_id: alarmaId || '', ticket_id: ticketId || '', usuario: usuario,
    accion: accion, nota: nota || '', creado_en: new Date(),
  });
}

/**
 * Coordenadas como las copia el usuario: "(20.953337, -89.702245)", con o sin paréntesis. Vacío = sin coordenadas.
 * Devuelve { lat, lng } con 6 decimales. La operación es en México: avisa si están al revés o si falta el signo menos.
 */
function coordenadas_(valor) {
  const s = String(valor === null || valor === undefined ? '' : valor).replace(/[\u2212\u2013]/g, '-').trim();
  if (!s) return { lat: '', lng: '' };
  const m = /^[(\[]?\s*([+-]?\d{1,3}(?:\.\d+)?)\s*[,;\s]\s*([+-]?\d{1,3}(?:\.\d+)?)\s*[)\]]?$/.exec(s);
  if (!m) throw new Error('Coordenadas: escríbelas así: (20.953337, -89.702245).');
  const r = (x) => Math.round(Number(x) * 1e6) / 1e6, lat = r(m[1]), lng = r(m[2]);
  const enMexico = (a, b) => a >= 14 && a <= 33.5 && b >= -119 && b <= -86;
  if (enMexico(lng, lat)) throw new Error('Las coordenadas están al revés. Prueba con (' + lng + ', ' + lat + ').');
  if (enMexico(lat, -lng)) throw new Error('A la longitud le falta el signo menos. Prueba con (' + lat + ', ' + -lng + ').');
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) throw new Error('Las coordenadas no son válidas. Revísalas.');
  return { lat: lat, lng: lng };
}
/** Las que escribió el usuario. Si no las cambió, se conservan las de la alarma, con todos sus decimales. */
function coordenadasDe_(valor, alarma) {
  const deAlarma = { lat: alarma.lat, lng: alarma.lng };
  if (valor === undefined) return deAlarma;
  const c = coordenadas_(valor);
  const igual = (x, y) => x !== '' && y !== '' && y !== null && y !== undefined && Math.abs(Number(x) - Number(y)) < 1e-6;
  return igual(c.lat, alarma.lat) && igual(c.lng, alarma.lng) ? deAlarma : c;
}

/** Número de semana ISO-8601 (lunes a domingo), como en la plantilla "Semana No.". */
function semanaIso_(fecha) {
  const d = new Date(Date.UTC(fecha.getFullYear(), fecha.getMonth(), fecha.getDate()));
  const dia = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dia);
  const inicioAnio = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d - inicioAnio) / 86400000 + 1) / 7);
}

/** Datos del último ticket de cada unidad, para precargar el formulario (remolques, ruta, cliente…). */
function ultimosDatosPorUnidad_() {
  const campos = ['operador', 'remolque1', 'remolque2', 'dolly', 'ruta', 'circuito', 'operacion', 'cliente', 'supervisor'];
  const mapa = {};
  DB.table('tickets').all().sort((a, b) => new Date(a.creado_en) - new Date(b.creado_en)).forEach((t) => {
    if (!t.unidad_id) return;
    const r = {};
    campos.forEach((c) => { r[c] = t[c] || ''; });
    mapa[t.unidad_id] = r;
  });
  return mapa;
}

function minutosEntre_(a, b) {
  if (!a || !b) return null;
  return (new Date(b).getTime() - new Date(a).getTime()) / 60000;
}

/** ¿Su perfil le permite hacer esto? Admin siempre puede. Ver PerfilService.PERMISOS. */
function puede_(usuario, permiso) {
  return PerfilService.puede(usuario, permiso);
}

/** Departamentos (y roles de área anteriores): lo que ven depende de su departamento y circuitos, o de sus etiquetas en el modelo anterior (DistribucionService.puedeVer). */
function soloPorEtiquetas_(usuario) {
  return CONFIG.ROLES_PERSONAL.indexOf(usuario.rol) === -1;
}

/** Registro anterior de "solo correo": ya es un contacto de alerta. Se conserva, pero no es un usuario del sistema. */
function esSoloContacto_(u) {
  return u.acceso === false && String(u.usuario || '').indexOf('correo-') === 0;
}

/** Con turno (alcance "estacion"): ve su estación y las alarmas sin estación asignada. Los demás ven todas las estaciones de sus áreas. */
function conTurno_(usuario) { return PerfilService.alcance(usuario) === 'estacion'; }
function puedeVerEstacion_(usuario, estacionId) {
  if (!conTurno_(usuario)) return true;
  return !estacionId || estacionesDelGrupo_(usuario.estacion_id).indexOf(String(estacionId)) !== -1;
}

/**
 * Estaciones que ve quien trabaja en `estacionId`: la suya y las de su grupo de apoyo
 * (estaciones.grupo igual, p. ej. México 1 y Base México se ayudan). Se calcula una vez por ejecución.
 */
let GRUPOS_ESTACION_ = null;
function estacionesDelGrupo_(estacionId) {
  const id = String(estacionId || '');
  if (!id) return [];
  if (!GRUPOS_ESTACION_) {
    const porGrupo = {}, grupoDe = {};
    DB.table('estaciones').all().forEach((e) => {
      const g = CatalogoService.clave(e.grupo);
      if (!g || e.activa === false) return;
      grupoDe[String(e.id)] = g;
      (porGrupo[g] = porGrupo[g] || []).push(String(e.id));
    });
    GRUPOS_ESTACION_ = { porGrupo: porGrupo, grupoDe: grupoDe };
  }
  const g = GRUPOS_ESTACION_.grupoDe[id];
  return g ? [id].concat(GRUPOS_ESTACION_.porGrupo[g].filter((x) => x !== id)) : [id];
}
function olvidarGruposEstacion_() { GRUPOS_ESTACION_ = null; }

/** Área que atiende una alarma o ticket. Lo anterior a Seguridad Vial es de Monitoreo. */
function bandejaDe_(x) {
  return x && x.bandeja === 'seguridad_vial' ? 'seguridad_vial' : 'monitoreo';
}

/**
 * Áreas que ve un usuario: las de su perfil. Sin perfil, ninguna.
 * Departamentos: Monitoreo y, si el Admin lo permitió a ese usuario (o por su etiqueta, en el modelo anterior), Seguridad Vial.
 */
function bandejasDeUsuario_(u) {
  if (!soloPorEtiquetas_(u)) return PerfilService.areas(u);
  return DistribucionService.tieneEspecial(u.id, 'seguridad_vial') ? Object.keys(CONFIG.BANDEJAS) : ['monitoreo'];
}

/** ¿El usuario puede ver/atender esta alarma o ticket? Seguridad Vial no depende de la estación (toda la flota). */
function puedeVer_(usuario, item) {
  const b = bandejaDe_(item);
  if (bandejasDeUsuario_(usuario).indexOf(b) === -1) return false;
  if (soloPorEtiquetas_(usuario)) return DistribucionService.puedeVer(usuario, item);
  if (b === 'seguridad_vial') return true;
  // Alerta que ven varias estaciones: la ve cualquiera de ellas hasta que alguien la toma
  const lista = estacionesDe_(item);
  if (lista.length && !item.estacion_id) {
    if (!conTurno_(usuario)) return true;
    return estacionesDelGrupo_(usuario.estacion_id).some((e) => lista.indexOf(e) !== -1);
  }
  return puedeVerEstacion_(usuario, item.estacion_id);
}

/** Estaciones que ven una alarma (de su alerta en Samsara). Vacío = solo la de estacion_id. */
function estacionesDe_(item) {
  return String((item && item.estaciones) || '').split(';').map((x) => x.trim()).filter(Boolean);
}

/** ¿La alarma es de esta estación? (su estación, o una de las que la ven mientras nadie la toma) */
function esDeEstacion_(item, estacionId) {
  if (String(item.estacion_id || '') === String(estacionId)) return true;
  return !item.estacion_id && estacionesDe_(item).indexOf(String(estacionId)) !== -1;
}

function ordenSeveridad_(s) {
  const i = CONFIG.SEVERIDADES.indexOf(s);
  return i === -1 ? CONFIG.SEVERIDADES.length : i;
}

/** Busca la unidad por id de Samsara o por número económico. */
function buscarUnidad_(unidades, assetId, nombre) {
  return unidades.find((u) => assetId && String(u.samsara_asset_id) === String(assetId)) ||
         unidades.find((u) => nombre && String(u.economico).toLowerCase() === String(nombre).toLowerCase()) || null;
}
