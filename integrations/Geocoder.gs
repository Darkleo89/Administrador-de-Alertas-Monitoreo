/**
 * Dirección a partir de coordenadas (geocodificación inversa).
 * Orden de fuentes (la de Samsara la resuelve ReporteService con la dirección que trae la alarma):
 *   1. Google: servicio Maps de Apps Script (sin clave; tiene límite diario).
 *   2. OpenStreetMap / Nominatim: sin clave, máximo 1 consulta por segundo. Solo recibe las coordenadas.
 * Al migrar a Docker se reimplementa solo este archivo (p. ej. Google Geocoding API con clave + Nominatim).
 */
const Geocoder = {
  NOMINATIM_URL: 'https://nominatim.openstreetmap.org/reverse',
  ultimaOsm_: 0,

  /** { direccion, municipio, estado }. En México, el municipio es administrative_area_level_2. */
  google: function (lat, lng) {
    const r = Maps.newGeocoder().setLanguage('es').reverseGeocode(lat, lng);
    if (!r || r.status !== 'OK' || !r.results || !r.results.length) throw new Error('Google: ' + ((r && r.status) || 'sin respuesta'));
    const comp = (tipo) => { for (let i = 0; i < r.results.length; i++) { const c = (r.results[i].address_components || []).filter((x) => (x.types || []).indexOf(tipo) !== -1)[0]; if (c) return c.long_name; } return ''; };
    return { direccion: r.results[0].formatted_address, municipio: comp('administrative_area_level_2') || comp('locality'), estado: comp('administrative_area_level_1') };
  },

  osm: function (lat, lng) {
    const espera = 1100 - (Date.now() - this.ultimaOsm_);   // política de Nominatim: 1 consulta por segundo
    if (espera > 0) Utilities.sleep(espera);
    this.ultimaOsm_ = Date.now();
    const url = this.NOMINATIM_URL + '?format=jsonv2&zoom=18&accept-language=es&lat=' + encodeURIComponent(lat) + '&lon=' + encodeURIComponent(lng);
    const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { 'User-Agent': 'MonitoreoFlota/1.0', Accept: 'application/json' } });
    if (resp.getResponseCode() !== 200) throw new Error('OpenStreetMap ' + resp.getResponseCode());
    const j = JSON.parse(resp.getContentText());
    if (!j || !j.display_name) throw new Error('OpenStreetMap: sin dirección');
    const a = j.address || {};
    return { direccion: j.display_name, municipio: a.municipality || a.county || a.city || a.town || a.village || '', estado: a.state || '' };
  },

  /** { direccion, municipio, estado, fuente: 'google' | 'osm' }. Si ninguna responde, lanza los errores de ambas. */
  direccion: function (lat, lng) {
    const errores = [];
    const fuentes = ['google', 'osm'];
    for (let i = 0; i < fuentes.length; i++) {
      try {
        const d = this[fuentes[i]](lat, lng);
        if (d && d.direccion) return { direccion: String(d.direccion), municipio: String(d.municipio || ''), estado: String(d.estado || ''), fuente: fuentes[i] };
      } catch (e) { errores.push(e.message); }
    }
    throw new Error(errores.join(' | '));
  },
};
