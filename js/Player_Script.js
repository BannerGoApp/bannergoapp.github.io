/*════════════════════════════════════════════════════════════════════

ARCHIVO:         Player_Script.html
ESPEJO GITHUB:   github/js/Player_Script.js (subir a GitHub Pages; editar en GAS y pegar el contenido)
PROYECTO:        INGeniusCloud | BannerGo
RESPONSABILIDAD: Reproductor de cartelería: modo NORMAL (carrusel con
                 crossfade 0.8 s y duración por fila) y modo
                 PANORAMICO (banner recorriendo la fila de 5 TV
                 sincronizado por reloj global con compensación de
                 marcos). Refresco cada 60 s por hash comparado +
                 respaldo offline en localStorage. WakeLock para no
                 dormir la pantalla.
VERSIÓN:         1.1
DEPENDENCIAS:    Player_CSS.html (estilos), Index.html (GAS: inyecta
                 window.BANNERGO_TV) o index.html (Pages: querystring
                 ?tv=N y window.BANNERGO_DATA_URL), backend
                 obtenerDatosBannerGo() por google.script.run (modelo
                 GAS) o JSONP del /exec (producción).

NOTAS:
R1: nace con el proyecto. Adaptado del archivo de la IA proponente:
(1) los datos llegan por google.script.run en el modelo GAS y por
JSONP (?callback=) en producción Pages — la decisión del dueño es
que los TV abran GITHUB; (2) lee el TV de window.BANNERGO_TV (lo
ponen Index.html o index.html, nunca un scriptlet dentro del
espejo); (3) pantallasLista vacía = TODAS, lista numérica = TVs
(acepta «3» o «1,3,5» y limpia prefijos «TV»); (4) el enlace Drive
correcto lo compone el backend (lh3.googleusercontent.com/d/<ID>),
aquí solo se consume; (5) avisa en el badge la causa real del error
(BD sin pestaña, imagen que no carga, sin conexión). JavaScript
conservador (ES5) a propósito: los navegadores nativos de los Smart
TV son viejos.
R2: fix del badge engañoso (hallazgo del arnés, con orden del dueño):
el conteo de «Sincronizado · N pieza(s)» pasa de piezas GLOBALES a
piezas montadas en ESTE TV y deja de pisar el aviso fijo «Sin piezas
NORMAL para este TV» (antes: pantalla negra con badge aparentemente
sano). montar() devuelve cuántas piezas montó para este TV; si es 0,
el aviso fijo con la causa queda puesto y no se sobrescribe. Sin
cambios de mecánica: hash 60 s, respaldo localStorage y recorrido
PANORAMICO intactos.
════════════════════════════════════════════════════════════════════*/

(function () {
  'use strict';

  var TOTAL_TVS = 5;
  var REFRESH_MS = 60000;           // refresco por hash (semilla: 60 s)
  var CLAVE_RESPALDO = 'gas_cached_campaigns'; // respaldo offline (semilla)

  var RAW_TV = parseInt(window.BANNERGO_TV, 10) || 1;
  var TV_NUMBER = Math.min(Math.max(RAW_TV, 1), TOTAL_TVS);
  var TV_INDEX = TV_NUMBER - 1;

  var hashActual = '';
  var slideTimer = null;
  var panoAnim = null;

  var $badge = document.getElementById('status-badge');
  var $slides = document.getElementById('slide-container');
  var $panoBox = document.getElementById('pano-container');
  var $panoImg = document.getElementById('pano-img');

  // ── Badge de estado: muestra TV N + mensaje; fijo = no se apaga solo
  function avisar(mensaje, fijo) {
    $badge.textContent = 'TV ' + TV_NUMBER + ' | ' + mensaje;
    $badge.style.opacity = '1';
    clearTimeout(avisar.timer);
    if (!fijo) {
      avisar.timer = setTimeout(function () { $badge.style.opacity = '0'; }, 5000);
    }
  }

  // ── ¿Este TV toca esta pieza? (pantallasLista vacía = TODAS)
  function pantallaIncluida(item) {
    if (!item.pantallasLista || item.pantallasLista.length === 0) return true;
    return item.pantallasLista.indexOf(String(TV_NUMBER)) !== -1;
  }

  // ── DATOS: google.script.run (modelo GAS) o JSONP (producción Pages)
  function cargarDatos(ok, fallo) {
    if (window.google && google.script && google.script.run) {
      google.script.run.withSuccessHandler(ok).withFailureHandler(fallo).obtenerDatosBannerGo();
      return;
    }
    var nombre = 'BANNERGO_JSONP_' + String(Date.now());
    window[nombre] = ok;
    var script = document.createElement('script');
    script.src = window.BANNERGO_DATA_URL +
      (window.BANNERGO_DATA_URL.indexOf('?') === -1 ? '?' : '&') +
      'callback=' + nombre;
    script.onerror = function () { fallo(new Error('No responde el /exec')); };
    document.body.appendChild(script);
    setTimeout(function () {
      if (script.parentNode) script.parentNode.removeChild(script);
      try { delete window[nombre]; } catch (e) { window[nombre] = null; }
    }, 15000);
  }

  // ── Ciclo: si el hash no cambió, ni un píxel se remonta (semilla)
  function recibirDatos(datos) {
    if (!datos || datos.status !== 'ok') {
      avisar('BD: ' + ((datos && datos.message) || 'respuesta inválida'), true);
      return;
    }
    var nuevoHash = JSON.stringify(datos.items);
    if (nuevoHash === hashActual) return;
    hashActual = nuevoHash;
    try { localStorage.setItem(CLAVE_RESPALDO, nuevoHash); } catch (e) {}
    var montadas = montar(datos.items);
    // R2: cuenta las piezas de ESTE TV; si montó 0, el aviso fijo con
    // la causa ya quedó puesto por montar() y no se pisa.
    if (montadas > 0) {
      avisar('Sincronizado · ' + montadas + ' pieza(s)');
    }
  }

  // ── Respaldo offline: localStorage si el /exec no responde
  function respaldoOffline() {
    if (hashActual) return;
    var cache = null;
    try { cache = localStorage.getItem(CLAVE_RESPALDO); } catch (e) {}
    if (cache) {
      try {
        hashActual = cache;
        montar(JSON.parse(cache));
        avisar('Modo offline (respaldo local)', true);
        return;
      } catch (e) {}
    }
    avisar('Sin conexión con la BD', true);
  }

  // ── Montaje: primero PANORAMICO (domina la pared), luego NORMAL.
  //    Devuelve cuántas piezas montó para ESTE TV (R2: para el badge).
  function montar(items) {
    clearTimeout(slideTimer);
    if (panoAnim) cancelAnimationFrame(panoAnim);
    panoAnim = null;

    var pano = null;
    for (var i = 0; i < items.length; i++) {
      if (items[i].modo === 'PANORAMICO' && pantallaIncluida(items[i])) { pano = items[i]; break; }
    }
    if (pano) {
      montarPanoramico(pano);
      return 1;
    }

    var slides = [];
    for (var j = 0; j < items.length; j++) {
      if (items[j].modo === 'NORMAL' && pantallaIncluida(items[j])) slides.push(items[j]);
    }
    montarSlides(slides);
    return slides.length;
  }

  // ── MODO PANORAMICO: un banner recorre la fila sincronizado por
  //    reloj global (Date.now) con compensación física de marcos.
  function montarPanoramico(item) {
    $slides.style.display = 'none';
    $panoBox.style.display = 'block';

    $panoImg.onload = function () {
      var screenW = window.innerWidth;
      var bezelPx = item.marco || 0;
      var velocidad = item.velocidad || 100;
      var anchoPared = (screenW * TOTAL_TVS) + (bezelPx * (TOTAL_TVS - 1));
      var offsetTv = TV_INDEX * (screenW + bezelPx);
      var anchoImg = $panoImg.offsetWidth;
      var distancia = anchoPared + anchoImg;

      function animar() {
        var ahora = Date.now() / 1000;
        var recorrido = (ahora * velocidad) % distancia;
        var globalX = anchoPared - recorrido;
        var localX = globalX - offsetTv;
        $panoImg.style.transform = 'translate3d(' + localX + 'px, 0, 0)';
        panoAnim = requestAnimationFrame(animar);
      }
      animar();
    };
    $panoImg.onerror = function () {
      avisar('Imagen panorámica no carga: ' + item.archivo, true);
    };
    $panoImg.src = item.url;
  }

  // ── MODO NORMAL: carrusel de diapositivas con crossfade 0.8 s
  function montarSlides(slides) {
    $panoBox.style.display = 'none';
    $slides.style.display = 'block';
    $slides.innerHTML = '';

    if (slides.length === 0) {
      avisar('Sin piezas NORMAL para este TV', true);
      return;
    }

    slides.forEach(function (s, idx) {
      var img = document.createElement('img');
      img.src = s.url;
      img.alt = s.archivo;
      img.className = idx === 0 ? 'slide active' : 'slide';
      img.onerror = function () { avisar('Imagen no carga: ' + s.archivo, true); };
      $slides.appendChild(img);
    });

    var imgs = $slides.querySelectorAll('.slide');
    var indice = 0;

    function siguiente() {
      var ms = (slides[indice].duracion || 10) * 1000;
      slideTimer = setTimeout(function () {
        imgs[indice].classList.remove('active');
        indice = (indice + 1) % imgs.length;
        imgs[indice].classList.add('active');
        siguiente();
      }, ms);
    }
    if (imgs.length > 1) siguiente();
  }

  // ── WakeLock: no dejar dormir la pantalla (renueva al volver el foco)
  function mantenerDespierto() {
    if ('wakeLock' in navigator) {
      navigator.wakeLock.request('screen').catch(function () {});
    }
  }

  mantenerDespierto();
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') mantenerDespierto();
  });

  cargarDatos(recibirDatos, respaldoOffline);
  setInterval(function () { cargarDatos(recibirDatos, respaldoOffline); }, REFRESH_MS);
})();
