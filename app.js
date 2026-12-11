/* Registro JOMA sin conexión (aparato fijo del comedor).
   - Con internet: pide al servidor la lista de personas (con su horario y lo que ya hicieron hoy) y la guarda en el aparato.
   - Sin internet: marca contra esa lista, con la HORA DEL APARATO, y guarda cada marca en el aparato.
   - Al volver el internet manda las marcas pendientes (de 40 en 40). Cada marca lleva un ID: si se reenvía, el servidor no la duplica.
   - El servidor vuelve a validar todo (entrada/salida, hora temprana, turno extra, lugar). Lo que no acepta queda en «No se aceptaron».
   La clave del aparato se da en el panel (Personal ▸ Registro sin conexión) y llega en el enlace (#k=...). */
(function () {
  'use strict';

  // Dirección del registro publicado (Apps Script). Si cambia el despliegue, cambiarla aquí.
  var SERVIDOR = 'https://script.google.com/macros/s/AKfycbwpR49YM084EgYbrXM5-zfeahkm8aQEv9-b-5vtl2ys921t6rW_tfqeSiqNnaeJaA/exec';
  // Solo para probar en la computadora (localhost): servidor falso de probar-local.js
  if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') SERVIDOR = location.origin + '/falso';

  var LLAVE = 'registroJoma.v1';
  var MARGEN_ENTRADA_MIN = 5;      // minutos antes de su hora en que ya se deja marcar la entrada (igual que el registro normal)
  var REPETIDA_MS = 20000;         // dos escaneos seguidos de la misma persona: el segundo no registra la salida
  var LOTE = 40;                   // marcas por envío (el servidor acepta hasta 40)
  var ESPERA_RED_MS = 20000;
  var LISTA_VIEJA_MS = 6 * 3600000;
  var VERSION_APP = 'v8';
  var DESVIO_AVISO_MIN = 3;

  var $ = function (id) { return document.getElementById(id); };

  // ---------- Lo guardado en el aparato ----------
  function vacio() {
    return { clave: '', lista: null, listaMs: 0, listaFecha: '', desvio: null, cola: [], marcas: [], rechazadas: [], ultimaSync: 0, sinAdornos: false };
  }
  function leer() {
    try {
      var g = JSON.parse(localStorage.getItem(LLAVE) || 'null');
      if (g && typeof g === 'object') { var v = vacio(); Object.keys(v).forEach(function (k) { if (g[k] !== undefined) v[k] = g[k]; }); return v; }
    } catch (e) { /* sin memoria del navegador: se trabaja con lo que haya */ }
    return vacio();
  }
  var S = leer();
  function guardar() {
    try { localStorage.setItem(LLAVE, JSON.stringify(S)); return true; } catch (e) { return false; }
  }
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* no pasa nada */ }

  // ---------- Fechas ----------
  function dosDigitos(n) { return (n < 10 ? '0' : '') + n; }
  function isoLocal(d) { return d.getFullYear() + '-' + dosDigitos(d.getMonth() + 1) + '-' + dosDigitos(d.getDate()); }
  function hoyISO() { return isoLocal(new Date()); }
  function ayerISO() { var d = new Date(); d.setDate(d.getDate() - 1); return isoLocal(d); }
  function horaTexto(ms) {
    var d = new Date(ms), h = d.getHours();
    return (h % 12 || 12) + ':' + dosDigitos(d.getMinutes()) + (h < 12 ? ' a. m.' : ' p. m.');
  }
  function minutosDelDia(ms) { var d = new Date(ms); return d.getHours() * 60 + d.getMinutes(); }
  function hora12DeMinutos(min) { var h = Math.floor(min / 60) % 24, m = min % 60; return (h % 12 || 12) + ':' + dosDigitos(m) + (h < 12 ? ' a. m.' : ' p. m.'); }
  function bonito(nombre) {
    return String(nombre || '').toLowerCase().replace(/(^|\s)(\S)/g, function (t) { return t.toUpperCase(); });
  }
  function sinCeros(v) { return String(v === undefined || v === null ? '' : v).replace(/\D/g, '').replace(/^0+/, ''); }

  // ---------- La lista de personas ----------
  var porNumero = {};
  function armarIndice() {
    porNumero = {};
    ((S.lista && S.lista.personas) || []).forEach(function (p) { porNumero[sinCeros(p.numero)] = p; });
  }
  armarIndice();

  // Lo que ya hizo hoy esa persona: lo que traía la lista + las marcas hechas aquí que la lista todavía no incluye
  function aplicarMarca(e, tipo, quebrado) {
    if (tipo === 'ENTRADA') {
      if (quebrado && e.entrada && e.salida) e.entrada2 = true; else e.entrada = true;
    } else if (quebrado && e.entrada2 && !e.salida2) e.salida2 = true;
    else if (!e.entrada && e.ayer) e.ayer = false;
    else e.salida = true;
  }
  function estadoDe(p) {
    var h = p.hoy || {}, e = { entrada: false, salida: false, entrada2: false, salida2: false, ayer: false };
    if (S.listaFecha === hoyISO()) {
      e.entrada = !!h.entrada; e.salida = !!h.salida; e.entrada2 = !!h.entrada2; e.salida2 = !!h.salida2; e.ayer = !!h.abiertaAyer;
    } else if (S.listaFecha === ayerISO()) {
      e.ayer = !!h.abiertaAyer || (!!h.entrada && !h.salida && !p.turnoQuebrado);   // lo que ayer quedó abierto sigue abierto
    }
    var enCola = {};
    S.cola.forEach(function (m) { enCola[m.id] = true; });
    S.marcas.forEach(function (m) {
      if (sinCeros(m.numero) !== sinCeros(p.numero) || m.env === 'r') return;
      if (!enCola[m.id] && Date.parse(m.ts) <= S.listaMs) return;   // ya viene dentro de la lista del servidor
      aplicarMarca(e, m.tipo, p.turnoQuebrado);
    });
    return e;
  }
  // La misma regla del servidor y de los botones del registro normal (tipoQueTocaConGafete_)
  function tipoQueToca(e, quebrado) {
    if (e.ayer && !e.entrada) return 'SALIDA';   // turno de noche: ayer entró y falta su salida
    var entradaBloq = quebrado ? (e.entrada2 || (e.entrada && !e.salida)) : e.entrada;
    var salidaBloq = quebrado ? (!e.entrada || (e.salida && !e.entrada2) || e.salida2) : (!e.entrada || e.salida);
    if (!entradaBloq) return 'ENTRADA';
    if (!salidaBloq) return 'SALIDA';
    return null;
  }

  // ---------- Hablar con el servidor ----------
  var sincronizando = false;
  var enLinea = true;
  var noAutorizado = false;

  // Batería (solo Android con Chrome la deja leer) y tipo de red: se mandan al panel en cada contacto
  var bateria = null;
  try { if (navigator.getBattery) navigator.getBattery().then(function (b) { bateria = b; }).catch(function () {}); } catch (e) { bateria = null; }
  function estadoAparato() {
    var red = navigator.connection && navigator.connection.type ? String(navigator.connection.type) : '';
    return {
      bateria: bateria ? Math.round(bateria.level * 100) : null,
      cargando: bateria ? !!bateria.charging : null,
      pendientes: S.cola.length,
      red: red,
      version: VERSION_APP
    };
  }

  function llamar(cuerpo) {
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var tiempo = setTimeout(function () { if (ctrl) ctrl.abort(); }, ESPERA_RED_MS);
    cuerpo.clave = S.clave;
    cuerpo.estado = estadoAparato();
    return fetch(SERVIDOR, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },   // sin preparativos (CORS) de por medio
      body: JSON.stringify(cuerpo),
      signal: ctrl ? ctrl.signal : undefined,
      cache: 'no-store'
    }).then(function (r) { clearTimeout(tiempo); return r.json(); })
      .catch(function (e) { clearTimeout(tiempo); throw e; });
  }

  function recibirLista(r) {
    S.lista = r;
    S.listaMs = Date.now();
    S.listaFecha = hoyISO();
    var servidorMs = Date.parse(r.ahora);
    S.desvio = isNaN(servidorMs) ? null : Math.round((Date.now() - servidorMs) / 60000);   // + = el aparato va adelantado
    armarIndice();
  }

  function cargarLista() {
    return llamar({ accion: 'lista' }).then(function (r) {
      if (r && r.noAutorizado) { noAutorizado = true; return false; }
      if (!r || !r.ok) throw new Error((r && r.error) || 'Respuesta no válida');
      noAutorizado = false;
      recibirLista(r);
      guardar();
      return true;
    });
  }

  function enviarPendientes() {
    if (!S.cola.length) return Promise.resolve(true);
    var lote = S.cola.slice(0, LOTE);
    return llamar({ accion: 'marcas', enviadoEn: new Date().toISOString(), marcas: lote }).then(function (r) {
      if (r && r.noAutorizado) { noAutorizado = true; return false; }
      if (!r || !r.ok || !r.resultados) throw new Error((r && r.error) || 'Respuesta no válida');
      noAutorizado = false;
      var resultado = {};
      r.resultados.forEach(function (x) { resultado[x.id] = x; });
      var enviados = {};
      lote.forEach(function (m) {
        var x = resultado[m.id];
        if (!x) return;   // el servidor no la procesó: se queda para el próximo envío
        enviados[m.id] = true;
        var guardada = S.marcas.filter(function (g) { return g.id === m.id; })[0];
        if (x.estado === 'Rechazada') {
          if (guardada) guardada.env = 'r';
          S.rechazadas.push({ id: m.id, numero: m.numero, nombre: guardada ? guardada.nombre : '', tipo: m.tipo, ts: m.ts, motivo: x.motivo || '' });
        } else if (guardada) guardada.env = 'e';
      });
      S.cola = S.cola.filter(function (m) { return !enviados[m.id]; });
      S.ultimaSync = Date.now();
      guardar();
      // Si quedaron más, siguen; si el servidor no procesó ninguna, se corta para no dar vueltas
      return Object.keys(enviados).length ? enviarPendientes() : true;
    });
  }

  var promesaSync = null;
  function sincronizar(forzar) {
    if (sincronizando) return promesaSync || Promise.resolve();
    if (!S.clave) return Promise.resolve();
    sincronizando = true;
    pintar();
    promesaSync = enviarPendientes().then(function (bien) {
      if (!bien) return;
      var vieja = !S.lista || Date.now() - S.listaMs > 5 * 60000 || S.listaFecha !== hoyISO();
      if (forzar || vieja || S.cola.length === 0) return cargarLista();
    }).then(function () { enLinea = true; })
      .catch(function () { enLinea = false; notaSinConexion(); })
      .then(function () { sincronizando = false; pintar(); despuesDeSincronizar(); });
    return promesaSync;
  }

  // ---------- Marcar ----------
  var ultimaMarca = null;   // { numero, ms }

  function nuevoId() {
    try { if (window.crypto && crypto.randomUUID) return crypto.randomUUID().replace(/-/g, ''); } catch (e) { /* sigue abajo */ }
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 8);
  }

  function marcar(numeroTexto, extra) {
    var num = sinCeros(numeroTexto);
    if (!num) return resultado('error', 'Escribe tu número', '', 'Tu número de empleado está en tu gafete.');
    if (noAutorizado) return resultado('error', 'Aparato sin permiso', '', 'Pide una clave nueva en el panel (Personal ▸ Registro sin conexión).');
    if (!S.lista) return resultado('error', 'Aún sin la lista', '', 'Conecta este aparato a internet una vez para bajar la lista de personas.');
    if (S.lista.abierto === false) return resultado('error', 'Registro cerrado', '', 'Por ahora no se puede marcar la asistencia.');
    var p = porNumero[num];
    if (!p) {
      sincronizar(true);   // quizá es alguien nuevo: se actualiza la lista si hay internet
      return resultado('error', 'No encontramos tu número', '', 'Revisa tu número o tu gafete. Si eres de nuevo ingreso, avisa a tu encargado.');
    }
    var ahora = Date.now();
    if (ultimaMarca && ultimaMarca.numero === num && ahora - ultimaMarca.ms < REPETIDA_MS) {
      sonar('COMPLETO');
      return resultado('completo', bonito(p.nombre), '', 'Tu registro ya quedó hace unos segundos.');
    }
    var e = estadoDe(p);
    var tipo = tipoQueToca(e, p.turnoQuebrado);
    if (!tipo) {
      sonar('COMPLETO');
      return resultado('completo', bonito(p.nombre), '', 'Ya completaste tu día. ¡Gracias!');
    }
    if (tipo === 'ENTRADA' && !extra && !p.descansa) {
      var esperada = (p.turnoQuebrado && e.entrada && e.salida) ? p.esperada2 : p.esperada;
      if (esperada !== null && esperada !== undefined && minutosDelDia(ahora) < esperada - MARGEN_ENTRADA_MIN) {
        // Llegó antes de su hora: solo aquí se pregunta si viene a cubrir un turno extra (no hay botón fijo en la pantalla)
        sonar('COMPLETO');
        return preguntarTurnoExtra(p, hora12DeMinutos(esperada - MARGEN_ENTRADA_MIN));
      }
    }
    var marca = { id: nuevoId(), numero: p.numero, tipo: tipo, ts: new Date(ahora).toISOString(), extra: tipo === 'ENTRADA' && !!extra };
    S.cola.push(marca);
    S.marcas.push({ id: marca.id, numero: p.numero, nombre: p.nombre, tipo: tipo, ts: marca.ts, extra: marca.extra, env: 'p' });
    podarMarcas();
    var quedo = guardar();
    ultimaMarca = { numero: num, ms: ahora };
    sonar(tipo);
    var nota = (enLinea && navigator.onLine !== false) ? '' : 'Guardada en este aparato. Se enviará sola al volver el internet.';
    if (!quedo) nota = 'Cuidado: la memoria del aparato está llena. Avisa a tu encargado.';
    resultado(tipo === 'ENTRADA' ? 'entrada' : 'salida', bonito(p.nombre), horaTexto(ahora), nota, marca.extra ? 'Turno extra' : '');
    pintar();
    setTimeout(function () { sincronizar(false); }, 300);
    return true;
  }

  // Se conservan las marcas de hoy, las que faltan por enviar y unas pocas más para la lista de «últimas»
  function podarMarcas() {
    var hoy = hoyISO();
    S.marcas = S.marcas.filter(function (m) { return m.env === 'p' || isoLocal(new Date(m.ts)) === hoy; }).slice(-300);
  }

  // ---------- Pantalla ----------
  function el(tag, clase, texto) {
    var n = document.createElement(tag);
    if (clase) n.className = clase;
    if (texto !== undefined) n.textContent = texto;
    return n;
  }
  function filaMarca(m, etiqueta, claseEtiqueta, detalle) {
    var f = el('div', 'fila');
    var quien = el('div', 'quien');
    quien.appendChild(el('b', '', bonito(m.nombre) || ('N.º ' + m.numero)));
    quien.appendChild(el('small', '', (m.tipo === 'SALIDA' ? 'Salida' : 'Entrada') + (m.extra ? ' · turno extra' : '') + (detalle ? ' · ' + detalle : '')));
    f.appendChild(quien);
    f.appendChild(el('span', 'h', horaTexto(Date.parse(m.ts))));
    f.appendChild(el('span', 'etiq ' + claseEtiqueta, etiqueta));
    return f;
  }

  // ---------- Temporada (Navidad, Halloween…) ----------
  /* La manda el servidor con la lista (la misma que la página de registro) y se guarda: sigue sin internet.
     Si es la automática trae sus fechas y se apaga sola al terminar. En los ajustes se pueden quitar los adornos de este aparato. */
  var SIN_MOVIMIENTO = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var temaPuesto = null, temaAnimacion = 0;
  function enRango(desde, hasta) {
    if (!Array.isArray(desde) || !Array.isArray(hasta)) return true;
    var hoy = new Date(), v = (hoy.getMonth() + 1) * 100 + hoy.getDate(), i = desde[0] * 100 + desde[1], f = hasta[0] * 100 + hasta[1];
    return i <= f ? (v >= i && v <= f) : (v >= i || v <= f);
  }
  function temporadaVigente() {
    var t = S.lista && S.lista.temporada;
    if (!t || S.sinAdornos || !enRango(t.desde, t.hasta)) return null;
    return t;
  }
  function primerNombre(nombre) {
    var p = String(nombre || '').trim().split(/\s+/);   // en la lista van APELLIDO APELLIDO NOMBRE(S)
    return bonito(p.length >= 3 ? p[2] : p[p.length - 1]);
  }
  function fraseTemporada(tipo, nombre) {
    var t = temporadaVigente();
    if (!t) return '';
    var lista = tipo === 'salida' ? t.salida : t.entrada;
    if (!lista || !lista.length) return '';
    return String(lista[Math.floor(Math.random() * lista.length)]).replace(/\{nombre\}/gi, primerNombre(nombre));
  }
  function festejo(caja) {
    var t = temporadaVigente();
    if (!t || SIN_MOVIMIENTO) return;
    var cosas = t.efecto === 'nieve' ? ['❄️', '❄️', '✨'].concat(t.emojis || []) : (t.emojis || []);
    if (!cosas.length) return;
    var capa = el('div', 'festejo');
    capa.setAttribute('aria-hidden', 'true');
    for (var i = 0; i < 14; i++) {
      var s = el('span', '', cosas[i % cosas.length]);
      s.style.left = Math.round(Math.random() * 94) + '%';
      s.style.animationDelay = (Math.random() * 0.9).toFixed(2) + 's';
      s.style.animationDuration = (2.2 + Math.random() * 1.2).toFixed(2) + 's';
      capa.appendChild(s);
    }
    caja.insertBefore(capa, caja.firstChild);
  }
  function ponerLuces(t) {
    var caja = $('tempLuces');
    var con = !!t && (t.decoracion === 'navidad' || t.decoracion === 'luces');
    caja.hidden = !con;
    document.body.classList.toggle('con-luces', con);
    if (!con) { caja.textContent = ''; return; }
    var colores = t.colores && t.colores.length ? t.colores : ['#E63946', '#2A9D8F', '#FFD36B', '#4D8DF7'];
    var ancho = Math.max(320, window.innerWidth), paso = 40, tramo = paso * 4, svg = [];
    var cable = 'M0,6';
    for (var x = 0; x < ancho; x += tramo) cable += ' Q' + (x + tramo / 2) + ',22 ' + (x + tramo) + ',6';
    svg.push('<path d="' + cable + '" fill="none" stroke="rgba(20,20,20,0.85)" stroke-width="2"/>');
    for (var i = 0, xi = paso / 2; xi < ancho; i++, xi += paso) {
      var u = (xi % tramo) / tramo, y = 6 + 32 * u * (1 - u);   // sobre la curva del cable
      var c = colores[i % colores.length];
      svg.push('<g class="foco' + (i % 2 ? ' b' : '') + '"><circle cx="' + xi + '" cy="' + (y + 9) + '" r="9" fill="' + c + '" opacity="0.28"/>' +
        '<ellipse cx="' + xi + '" cy="' + (y + 9) + '" rx="4.5" ry="6.5" fill="' + c + '"/><rect x="' + (xi - 3) + '" y="' + (y - 1) + '" width="6" height="5" rx="1" fill="#2b2b2b"/></g>');
    }
    caja.innerHTML = '<svg viewBox="0 0 ' + ancho + ' 34" preserveAspectRatio="none">' + svg.join('') + '</svg>';
  }
  function ponerParticulas(t) {
    var lienzo = $('tempCanvas');
    cancelAnimationFrame(temaAnimacion);
    var efecto = t ? t.efecto : 'ninguno';
    var emojis = t && t.emojis ? t.emojis : [];
    if (!t || SIN_MOVIMIENTO || efecto === 'ninguno' || (efecto !== 'nieve' && !emojis.length)) { lienzo.hidden = true; return; }
    lienzo.hidden = false;
    var ctx = lienzo.getContext('2d'), dpr = Math.min(window.devicePixelRatio || 1, 2), W = 0, H = 0;
    function medir() { W = window.innerWidth; H = window.innerHeight; lienzo.width = W * dpr; lienzo.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); }
    medir();
    var nieve = efecto === 'nieve';
    var cuantas = ({ poca: nieve ? 34 : 10, normal: nieve ? 55 : 16, mucha: nieve ? 85 : 24 })[t.intensidad] || (nieve ? 55 : 16);
    var p = [];
    for (var i = 0; i < cuantas; i++) p.push({ x: Math.random() * W, y: Math.random() * H, r: nieve ? 1.2 + Math.random() * 2.6 : 16 + Math.random() * 10,
      v: nieve ? 0.25 + Math.random() * 0.55 : 0.35 + Math.random() * 0.5, f: Math.random() * 6.28, a: nieve ? 0.35 + Math.random() * 0.5 : 0.55, e: emojis[i % (emojis.length || 1)] });
    var antes = 0;
    function cuadro(ms) {
      temaAnimacion = requestAnimationFrame(cuadro);
      if (document.hidden || ms - antes < 33) return;   // ~30 cuadros por segundo basta y cuida la batería
      antes = ms;
      if (lienzo.width !== Math.round(window.innerWidth * dpr)) medir();
      ctx.clearRect(0, 0, W, H);
      for (var j = 0; j < p.length; j++) {
        var q = p[j];
        q.y += q.v; q.f += 0.012; q.x += Math.sin(q.f) * 0.35;
        if (q.y > H + 30) { q.y = -30; q.x = Math.random() * W; }
        ctx.globalAlpha = q.a;
        if (nieve) { ctx.beginPath(); ctx.arc(q.x, q.y, q.r, 0, 6.2832); ctx.fillStyle = '#fff'; ctx.fill(); }
        else { ctx.font = q.r + 'px serif'; ctx.fillText(q.e, q.x, q.y); }
      }
      ctx.globalAlpha = 1;
    }
    temaAnimacion = requestAnimationFrame(cuadro);
  }
  function aplicarTemporada() {
    var t = temporadaVigente();
    var llave = t ? JSON.stringify(t) : '';
    $('btnAdornos').hidden = !(S.lista && S.lista.temporada);
    $('btnAdornos').textContent = S.sinAdornos ? 'Poner adornos de temporada' : 'Quitar adornos de temporada';
    if (llave === temaPuesto) return;
    temaPuesto = llave;
    $('tempIco').hidden = !(t && t.icono);
    $('tempIco').textContent = t && t.icono ? t.icono : '';
    $('tempEtq').hidden = !(t && t.etiqueta);
    $('tempEtq').textContent = t && t.etiqueta ? t.etiqueta : '';
    ponerLuces(t);
    ponerParticulas(t);
  }
  var temporizadorLuces = null;
  window.addEventListener('resize', function () { clearTimeout(temporizadorLuces); temporizadorLuces = setTimeout(function () { ponerLuces(temporadaVigente()); }, 250); });

  function pintar() {
    aplicarTemporada();
    var pill = $('pill'), txt = $('pillTexto');
    var pend = S.cola.length;
    pill.className = 'pill' + (noAutorizado ? ' mal' : (enLinea ? '' : ' sin'));
    if (noAutorizado) txt.textContent = 'Sin permiso';
    else if (sincronizando) txt.textContent = 'Enviando…';
    else txt.textContent = (enLinea ? 'En línea' : 'Sin conexión') + (pend ? ' · ' + pend + ' por enviar' : '');
    $('aparato').textContent = (S.lista && S.lista.aparato) ? S.lista.aparato + (S.lista.lugar ? ' · ' + S.lista.lugar : '') : 'Registro de asistencia';

    // Avisos importantes
    var aviso = '', grave = false;
    if (noAutorizado) { aviso = 'Este aparato ya no tiene permiso. Pide una clave nueva en el panel (Personal ▸ Registro sin conexión).'; grave = true; }
    else if (!S.lista) { aviso = 'Falta bajar la lista de personas. Conecta este aparato a internet.'; grave = true; }
    else if (S.lista.abierto === false) { aviso = 'El registro está cerrado por ahora.'; grave = true; }
    else if (S.desvio !== null && Math.abs(S.desvio) > DESVIO_AVISO_MIN) { aviso = 'La hora de este aparato está desviada ' + Math.abs(S.desvio) + ' min (' + (S.desvio > 0 ? 'adelantada' : 'atrasada') + '). Corrígela en los ajustes del aparato; el panel avisará de las marcas hechas así.'; }
    else if (!enLinea && S.lista && Date.now() - S.listaMs > LISTA_VIEJA_MS) { aviso = 'La lista de personas no se actualiza desde hace varias horas. Los cambios recientes (altas, bajas, horarios) llegarán al volver el internet.'; }
    var cajaAviso = $('aviso');
    cajaAviso.hidden = !aviso;
    cajaAviso.textContent = aviso;
    cajaAviso.className = 'aviso' + (grave ? ' mal' : '');

    // No se aceptaron
    var rech = $('listaRechazadas');
    rech.textContent = '';
    S.rechazadas.forEach(function (m) {
      var f = filaMarca(m, 'Rechazada', 'mal', '');
      var b = el('button', 'link', 'Entendido');
      b.type = 'button';
      b.addEventListener('click', function () {
        S.rechazadas = S.rechazadas.filter(function (x) { return x.id !== m.id; });
        guardar(); pintar();
      });
      f.appendChild(b);
      rech.appendChild(f);
      rech.appendChild(el('div', 'motivo', m.motivo));
    });
    $('cajaRechazadas').hidden = !S.rechazadas.length;

    // Por enviar
    var lp = $('listaPendientes');
    lp.textContent = '';
    S.marcas.filter(function (m) { return m.env === 'p'; }).slice().reverse().forEach(function (m) { lp.appendChild(filaMarca(m, 'Por enviar', 'pen', '')); });
    $('cajaPendientes').hidden = !pend;
    $('btnEnviar').disabled = sincronizando;

    // Últimas
    var lr = $('listaRecientes');
    lr.textContent = '';
    var recientes = S.marcas.filter(function (m) { return m.env !== 'r'; }).slice(-8).reverse();
    if (!recientes.length) lr.appendChild(el('div', 'vacio', 'Todavía no hay marcas en este aparato hoy.'));
    recientes.forEach(function (m) { lr.appendChild(filaMarca(m, m.env === 'e' ? 'Enviada' : 'Por enviar', m.env === 'e' ? 'ok' : 'pen', '')); });
    pintarAjustes();
  }

  // ---------- Resultado a pantalla completa ----------
  var temporizadorResultado = null;
  var ICONOS = {
    entrada: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M7.5 12.5l3 3 6-6.5"/></svg>',
    salida: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M7.5 12.5l3 3 6-6.5"/></svg>',
    error: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 7v6M12 16.6v.1"/></svg>',
    completo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 7v5l3 2"/></svg>'
  };
  // clase: entrada | salida | error | completo. En entrada y salida: titulo = nombre, detalle = la hora.
  function resultado(clase, titulo, detalle, nota, sello) {
    var caja = $('resultado');
    caja.textContent = '';
    caja.className = 'resultado ' + clase;
    var icono = el('div'); icono.innerHTML = ICONOS[clase]; caja.appendChild(icono);
    if (clase === 'entrada' || clase === 'salida') {
      caja.appendChild(el('div', 'tipo', clase === 'entrada' ? 'Entrada registrada' : 'Salida registrada'));
      caja.appendChild(el('div', 'nombre', titulo));
      caja.appendChild(el('div', 'detalle', detalle));
      var frase = fraseTemporada(clase, titulo);
      if (frase) caja.appendChild(el('div', 'frase', frase));
      if (sello) caja.appendChild(el('div', 'nota', sello));
      festejo(caja);
    } else {
      caja.appendChild(el('div', 'tipo', titulo));
      if (detalle) caja.appendChild(el('div', 'nombre', detalle));
      caja.appendChild(el('div', 'detalle', nota));
      nota = '';
    }
    if (nota) caja.appendChild(el('div', 'nota', nota));
    caja.hidden = false;
    clearTimeout(temporizadorResultado);
    temporizadorResultado = setTimeout(cerrarResultado, clase === 'error' ? 7000 : 3800);
    return false;
  }
  // «Aún no es tu hora»: pregunta si viene a cubrir un turno extra. Sí = registra la entrada como turno extra (el panel la deja por revisar).
  function preguntarTurnoExtra(p, desde) {
    var caja = $('resultado');
    caja.textContent = '';
    caja.className = 'resultado pregunta';
    var icono = el('div'); icono.innerHTML = ICONOS.completo; caja.appendChild(icono);
    caja.appendChild(el('div', 'tipo', 'Aún no es tu hora'));
    caja.appendChild(el('div', 'nombre', bonito(p.nombre)));
    caja.appendChild(el('div', 'detalle', 'Tu entrada es desde las ' + desde + ' ¿Vienes a cubrir un turno extra?'));
    var botones = el('div', 'botones');
    var si = el('button', 'btn btn-si', 'Sí, turno extra'), no = el('button', 'btn btn-no', 'No');
    si.type = 'button'; no.type = 'button';
    si.addEventListener('click', function () { cerrarResultado(); marcar(p.numero, true); });
    no.addEventListener('click', cerrarResultado);
    botones.appendChild(si); botones.appendChild(no);
    caja.appendChild(botones);
    caja.hidden = false;
    clearTimeout(temporizadorResultado);
    temporizadorResultado = setTimeout(cerrarResultado, 15000);   // si nadie contesta, se cancela
    return false;
  }
  // Si la marca se hizo justo cuando se fue el internet, la pantalla de resultado ya salió sin avisarlo: se agrega la nota cuando falla el envío
  function notaSinConexion() {
    var caja = $('resultado');
    if (caja.hidden || !/entrada|salida/.test(caja.className) || caja.textContent.indexOf('Guardada en este aparato') !== -1) return;
    caja.appendChild(el('div', 'nota nota-sc', 'Guardada en este aparato. Se enviará sola al volver el internet.'));
  }
  function cerrarResultado() { clearTimeout(temporizadorResultado); $('resultado').hidden = true; devolverFoco(); }
  $('resultado').addEventListener('click', function () { if ($('resultado').className.indexOf('pregunta') === -1) cerrarResultado(); });

  // ---------- Sonido (dos notas que suben en la entrada y bajan en la salida; «din-din» igual si ya estaba completo) ----------
  var audio = null;
  function contexto() {
    var C = window.AudioContext || window.webkitAudioContext;
    if (!C) return null;
    if (!audio || audio.state === 'closed') { try { audio = new C(); } catch (e) { audio = null; } }
    return audio;
  }
  function despertar() {
    var c = contexto();
    if (c && c.state !== 'running') { try { c.resume(); } catch (e) { /* sin sonido */ } }
  }
  ['pointerdown', 'keydown', 'touchstart'].forEach(function (ev) { document.addEventListener(ev, despertar, { capture: true, passive: true }); });
  function sonar(tipo) {
    var c = contexto();
    if (!c) return;
    var notas = tipo === 'COMPLETO' ? [880, 880] : (tipo === 'SALIDA' ? [1046.5, 784] : [784, 1046.5]);
    var sep = tipo === 'COMPLETO' ? 0.2 : 0.14;
    var inicio = c.currentTime + 0.02;
    notas.forEach(function (f, i) {
      var t = inicio + i * sep, osc = c.createOscillator(), vol = c.createGain();
      osc.type = 'sine'; osc.frequency.value = f;
      vol.gain.setValueAtTime(0.0001, t);
      vol.gain.exponentialRampToValueAtTime(0.35, t + 0.015);
      vol.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
      osc.connect(vol); vol.connect(c.destination);
      osc.start(t); osc.stop(t + 0.34);
    });
  }

  // ---------- Lector de gafetes (USB o Bluetooth, modo teclado) ----------
  /* El lector «teclea» muy rápido (unos 3 ms por letra) y termina con Enter. El código es JOMA + número (o JOMAX + número, turno extra). */
  var RAFAGA_MS = 50, PAUSA_MAX_MS = 120, MIN_CARACTERES = 3;
  function caracterDeTecla(ev) {
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return null;
    var c = String(ev.code || ''), m = /^Digit([0-9])$/.exec(c) || /^Numpad([0-9])$/.exec(c);
    if (m) return m[1];
    m = /^Key([A-Z])$/.exec(c);
    return m ? m[1] : null;
  }
  function codigoDeGafete(texto) {
    var t = String(texto || '').toUpperCase(), m = /^(JOMAX?)(\d{1,8})$/.exec(t);
    if (m) return { numero: m[2], extra: m[1] === 'JOMAX' };
    m = /^(\d{1,8})$/.exec(t);
    return m ? { numero: m[1], extra: false } : null;
  }
  (function armarLector() {
    var buffer = '', ultimo = 0, enRafaga = false, cierre = null;
    function reiniciar() { buffer = ''; ultimo = 0; enRafaga = false; }
    function procesar(texto) {
      var c = codigoDeGafete(texto);
      if (!c) { resultado('error', 'Ese código no es de un gafete de JOMA', '', 'Usa tu gafete o escribe tu número.'); return; }
      $('numero').value = '';
      marcar(c.numero, c.extra);
    }
    document.addEventListener('keydown', function (ev) {
      if (!S.clave || overlayAbierto()) return;
      var t = performance.now();
      var esEnter = ev.key === 'Enter' || ev.code === 'Enter' || ev.code === 'NumpadEnter';
      var tragar = false, inicio = false, listo = null;
      if (esEnter) {
        var fue = enRafaga && buffer.length >= MIN_CARACTERES, txt = buffer;
        reiniciar();
        if (fue) { tragar = true; listo = txt; }
      } else {
        var ch = caracterDeTecla(ev);
        if (ch === null) {
          if (/^(Shift|Caps|Lock)/.test(String(ev.code || ''))) tragar = enRafaga; else reiniciar();
        } else {
          if (buffer && t - ultimo > PAUSA_MAX_MS) reiniciar();
          var dio = buffer.length >= 1 && t - ultimo <= RAFAGA_MS;
          buffer += ch; ultimo = t;
          if (dio && !enRafaga) { enRafaga = true; inicio = true; }
          tragar = enRafaga;
        }
      }
      if (tragar) { ev.preventDefault(); ev.stopPropagation(); }
      if (inicio) $('numero').value = '';   /* la primera letra del lector alcanzó a escribirse en el campo */
      clearTimeout(cierre);
      if (listo !== null) { procesar(listo); return; }
      if (tragar) {
        /* si el lector no manda Enter, se da por terminada la lectura cuando deja de llegar (solo con el prefijo JOMA) */
        cierre = setTimeout(function () {
          var txt2 = enRafaga && buffer.length >= MIN_CARACTERES ? buffer : null;
          reiniciar();
          if (txt2 && /^JOMAX?\d{1,8}$/.test(txt2)) procesar(txt2);
        }, 200);
      }
    }, true);
  })();

  // ---------- Foco para el lector y el teclado ----------
  function overlayAbierto() { return !$('config').hidden || !$('pinPantalla').hidden || !$('ajustes').hidden; }
  function devolverFoco() { if (overlayAbierto()) return; try { if (!matchMedia('(pointer: coarse)').matches) $('numero').focus({ preventScroll: true }); } catch (e) { /* sin foco */ } }

  // ---------- Reloj en pantalla ----------
  function pintarReloj() {
    var d = new Date(), h = d.getHours();
    var reloj = $('hora'), principal = (h % 12 || 12) + ':' + dosDigitos(d.getMinutes()), sufijo = h < 12 ? 'a. m.' : 'p. m.';
    if (reloj.firstChild && reloj.firstChild.nodeValue === principal && reloj.lastChild.textContent === sufijo) return pintarFecha(d);
    reloj.textContent = principal;
    reloj.appendChild(el('small', '', sufijo));
    pintarFecha(d);
  }
  function pintarFecha(d) {
    var fecha = d.toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });
    if ($('fecha').textContent !== fecha) $('fecha').textContent = fecha;
  }

  // ---------- Primera vez: configurar con la clave ----------
  function claveDeTexto(texto) {
    var t = String(texto || '').trim();
    var m = /[#&?]k=([A-Za-z0-9]{20,})/.exec(t);
    if (m) return m[1];
    return /^[A-Za-z0-9]{20,}$/.test(t) ? t : '';
  }
  // cancelable: solo cuando se entra desde Ajustes (ya con PIN); la primera vez no hay nada a qué volver
  function mostrarConfig(mostrar, cancelable) {
    $('config').hidden = !mostrar;
    $('btnConfigCancelar').hidden = !cancelable;
    if (mostrar) { $('errorConfig').textContent = ''; setTimeout(function () { $('clave').focus(); }, 50); }
  }
  function conectar(clave) {
    var anterior = S.clave;
    S.clave = clave;
    $('btnConfig').disabled = true;
    $('errorConfig').textContent = '';
    return cargarLista().then(function (bien) {
      $('btnConfig').disabled = false;
      if (!bien) { S.clave = anterior; noAutorizado = false; $('errorConfig').textContent = 'Esa clave no es válida o ya fue quitada. Pide una nueva en el panel.'; return; }
      $('clave').value = '';
      guardar();
      mostrarConfig(false);
      enLinea = true;
      pintar();
      despuesDeSincronizar();
      devolverFoco();
    }).catch(function () {
      S.clave = anterior;
      $('btnConfig').disabled = false;
      $('errorConfig').textContent = 'No hay internet. Conéctate y vuelve a intentarlo (solo hace falta esta primera vez).';
    });
  }
  $('formConfig').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var clave = claveDeTexto($('clave').value);
    if (!clave) { $('errorConfig').textContent = 'Pega el enlace completo que da el panel, o la clave.'; return; }
    conectar(clave);
  });

  $('btnConfigCancelar').addEventListener('click', function () { $('clave').value = ''; mostrarConfig(false); devolverFoco(); });

  // ---------- PIN del encargado ----------
  /* Protege los ajustes: ver la lista del personal, actualizarla y cambiar la clave del aparato.
     El PIN lo pone el administrador en el panel (Personal ▸ Registro sin conexión) y SOLO lo conoce el servidor:
     aquí se escribe, se manda (accion=pin) y el servidor dice si es correcto. En el aparato no se guarda nada del PIN.
     Por eso los ajustes piden internet (marcar no). El servidor cuenta los intentos: 5 equivocados = 10 minutos de espera. */
  var AJUSTES_INACTIVO_MS = 3 * 60000;
  var TEXTO_OLVIDO = 'Si nadie lo recuerda, cámbialo en el panel (Personal ▸ Registro sin conexión ▸ Cambiar PIN).';
  var pinListo = null;
  function pedirPin(texto, alListo) {
    pinListo = alListo;
    $('pinTexto').textContent = texto;
    $('pin').value = '';
    $('errorPin').textContent = '';
    $('btnPin').disabled = false;
    $('pinPantalla').hidden = false;
    setTimeout(function () { $('pin').focus(); }, 50);
  }
  function cerrarPin() { $('pinPantalla').hidden = true; $('pin').value = ''; pinListo = null; devolverFoco(); }
  $('formPin').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var pin = $('pin').value, listo = pinListo, boton = $('btnPin'), error = $('errorPin');
    if (!/^\d{4,6}$/.test(pin)) { error.textContent = 'El PIN lleva de 4 a 6 números.'; return; }
    boton.disabled = true;
    error.textContent = 'Revisando…';
    llamar({ accion: 'pin', pin: pin }).then(function (r) {
      boton.disabled = false;
      $('pin').value = '';
      if (r && r.noAutorizado) { noAutorizado = true; pintar(); error.textContent = 'Este aparato ya no tiene permiso. Pide una clave nueva en el panel.'; return; }
      if (!r || !r.ok) { error.textContent = (r && r.error) || 'No se pudo revisar el PIN. Intenta de nuevo.'; return; }
      if (r.valido) { cerrarPin(); if (listo) listo(); return; }
      if (r.sinPin) error.textContent = 'Este aparato aún no tiene PIN. Ponlo en el panel (Personal ▸ Registro sin conexión ▸ Poner PIN).';
      else if (r.bloqueadoMin) error.textContent = 'Demasiados intentos. Espera ' + r.bloqueadoMin + ' min.';
      else error.textContent = 'PIN equivocado.' + (r.quedan ? ' Te quedan ' + r.quedan + (r.quedan === 1 ? ' intento.' : ' intentos.') : '');
      $('pin').focus();
    }).catch(function () {
      boton.disabled = false;
      error.textContent = 'Para entrar a los ajustes hace falta internet (el PIN se revisa en el panel). Marcar sí funciona sin internet.';
    });
  });
  $('btnPinCancelar').addEventListener('click', cerrarPin);
  $('pin').addEventListener('input', function () { this.value = this.value.replace(/\D/g, '').slice(0, 6); });

  // Tras cada sincronización: atender un enlace con otra clave que llegó mientras había PIN
  var claveEnEspera = '';
  function despuesDeSincronizar() {
    if (claveEnEspera && noAutorizado) {
      // La clave de este aparato ya fue quitada en el panel: se acepta la nueva sin PIN (el aparato viejo ya no existe)
      var nueva = claveEnEspera;
      claveEnEspera = '';
      if (!$('pinPantalla').hidden) cerrarPin();
      S.clave = nueva; S.lista = null; S.listaMs = 0; noAutorizado = false;
      guardar();
      sincronizar(true);
    }
  }

  // ---------- Ajustes (con PIN) ----------
  var temporizadorAjustes = null;
  function vigilarAjustes() { clearTimeout(temporizadorAjustes); temporizadorAjustes = setTimeout(cerrarAjustes, AJUSTES_INACTIVO_MS); }
  function abrirAjustes() {
    $('buscarPersona').value = '';
    $('ajEstado').textContent = ''; $('ajEstado').className = 'estado-aj';
    $('ajustes').hidden = false;
    pintarAjustes();
    vigilarAjustes();
    setTimeout(function () { $('btnCerrarAjustes').focus(); }, 50);
  }
  function cerrarAjustes() { clearTimeout(temporizadorAjustes); $('ajustes').hidden = true; $('listaPersonal').textContent = ''; devolverFoco(); }
  ['pointerdown', 'keydown', 'input', 'scroll'].forEach(function (ev) { $('ajustes').addEventListener(ev, vigilarAjustes, { passive: true, capture: true }); });
  function sinAcentos(t) { return String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase(); }
  function textoHoy(p) {
    var e = estadoDe(p);
    if (e.ayer && !e.entrada) return 'Le falta la salida de ayer';
    if (!e.entrada) return p.descansa ? 'Descansa hoy' : 'Sin marcar hoy';
    if (p.turnoQuebrado && e.entrada2) return e.salida2 ? 'Completó sus dos turnos' : 'En su segundo turno';
    return e.salida ? 'Entrada y salida' : 'Ya entró';
  }
  function pintarAjustes() {
    if ($('ajustes').hidden) return;
    var personas = ((S.lista && S.lista.personas) || []).slice();
    $('ajAparato').textContent = S.lista && S.lista.aparato ? S.lista.aparato + (S.lista.lugar ? ' · ' + S.lista.lugar : '') : '—';
    $('ajCuantos').textContent = personas.length + (personas.length === 1 ? ' persona' : ' personas');
    $('ajCuando').textContent = S.listaMs ? (S.listaFecha === hoyISO() ? 'Hoy, ' : S.listaFecha + ', ') + horaTexto(S.listaMs) : 'Nunca';
    var escrito = $('buscarPersona').value.trim(), q = sinAcentos(escrito), qn = /^\d+$/.test(escrito) ? sinCeros(escrito) : '';
    personas.sort(function (a, b) { return (parseInt(sinCeros(a.numero), 10) || 0) - (parseInt(sinCeros(b.numero), 10) || 0); });
    var vistas = personas.filter(function (p) {
      if (!q) return true;
      if (/^\d+$/.test(escrito)) return sinCeros(p.numero).indexOf(qn) === 0 || (!qn && /^0+$/.test(escrito));
      return sinAcentos(p.nombre).indexOf(q) !== -1;
    });
    var caja = $('listaPersonal');
    caja.textContent = '';
    if (!personas.length) caja.appendChild(el('div', 'estado-aj', 'Todavía no hay lista. Conecta el aparato a internet y toca «Actualizar la lista».'));
    else if (!vistas.length) caja.appendChild(el('div', 'estado-aj', 'Nadie coincide con «' + escrito + '».'));
    vistas.forEach(function (p) {
      var f = el('div', 'per');
      f.appendChild(el('span', 'num', String(p.numero)));
      var n = el('div', 'nom', bonito(p.nombre));
      n.appendChild(el('small', '', textoHoy(p)));
      f.appendChild(n);
      caja.appendChild(f);
    });
  }
  $('buscarPersona').addEventListener('input', pintarAjustes);
  $('btnCerrarAjustes').addEventListener('click', cerrarAjustes);
  $('btnActualizar').addEventListener('click', function () {
    var boton = this, estado = $('ajEstado');
    boton.disabled = true;
    estado.className = 'estado-aj'; estado.textContent = 'Bajando la lista del personal…';
    sincronizar(true).then(function () {
      boton.disabled = false;
      if (noAutorizado) { estado.className = 'estado-aj mal'; estado.textContent = 'Este aparato ya no tiene permiso. Pide una clave nueva en el panel.'; }
      else if (!enLinea) { estado.className = 'estado-aj mal'; estado.textContent = 'No hay internet. Se queda la lista que ya tenía.'; }
      else { var n = ((S.lista && S.lista.personas) || []).length; estado.className = 'estado-aj ok'; estado.textContent = 'Lista al día: ' + n + (n === 1 ? ' persona.' : ' personas.'); }
      pintarAjustes();
    });
  });
  $('btnCambiarClave').addEventListener('click', function () { cerrarAjustes(); mostrarConfig(true, true); });
  $('btnAdornos').addEventListener('click', function () {
    S.sinAdornos = !S.sinAdornos;
    guardar();
    pintar();
    $('ajEstado').className = 'estado-aj ok';
    $('ajEstado').textContent = S.sinAdornos ? 'Adornos quitados en este aparato.' : 'Adornos de temporada puestos.';
  });
  $('btnAjustes').addEventListener('click', function () {
    if (!S.clave) return mostrarConfig(true);
    pedirPin('Escribe el PIN para ver la lista del personal y los ajustes. ' + TEXTO_OLVIDO, abrirAjustes);
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape') return;
    if (!$('pinPantalla').hidden) cerrarPin();
    else if (!$('ajustes').hidden) cerrarAjustes();
  });

  // ---------- Eventos ----------
  $('formMarcar').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var numero = $('numero').value;
    marcar(numero, false);
    $('numero').value = '';
  });
  $('numero').addEventListener('input', function () { this.value = this.value.replace(/\D/g, '').slice(0, 8); });
  $('pill').addEventListener('click', function () { sincronizar(true); });
  $('btnEnviar').addEventListener('click', function () { sincronizar(true); });
  window.addEventListener('online', function () { sincronizar(true); });
  window.addEventListener('offline', function () { enLinea = false; pintar(); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { pintarReloj(); sincronizar(false); } });

  // ---------- Arranque ----------
  var enlace = claveDeTexto(location.hash);
  if (enlace) {
    // El enlace del panel trae la clave en #k=...: se guarda y se quita de la dirección
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* se queda en la dirección */ }
    if (S.clave && enlace !== S.clave) {
      claveEnEspera = enlace;   // con PIN puesto, cambiar la clave pide el PIN (o se acepta sola si la vieja ya fue quitada)
    } else if (enlace !== S.clave) {
      S.clave = enlace; S.lista = null; S.listaMs = 0; S.cola = S.cola || [];
      guardar();
    }
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(function () { /* sin service worker no hay modo sin conexión, pero la app abre */ });
    var recargo = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (recargo || !navigator.serviceWorker.controller) return;
      recargo = true;
      if (!S.cola.length && $('resultado').hidden) location.reload();   // versión nueva: solo si no hay nada a medias
    });
  }
  pintarReloj();
  setInterval(pintarReloj, 1000);
  podarMarcas();
  pintar();
  if (!S.clave) mostrarConfig(true);
  else {
    sincronizar(true);
    devolverFoco();
    if (claveEnEspera) {
      pedirPin('Se abrió un enlace con otra clave para este aparato. Escribe el PIN para cambiarla. ' + TEXTO_OLVIDO, function () {
        var nueva = claveEnEspera;
        claveEnEspera = '';
        if (!nueva) return;
        mostrarConfig(true, true);
        $('clave').value = nueva;
        conectar(nueva);
      });
    }
  }
  // Cada 30 s: si hay algo por enviar o la lista está vieja, se intenta (con internet va solo; sin internet falla en silencio)
  setInterval(function () {
    if (!S.clave || sincronizando) return;
    if (S.cola.length || !S.lista || Date.now() - S.listaMs > 5 * 60000) sincronizar(false);
  }, 30000);
})();
