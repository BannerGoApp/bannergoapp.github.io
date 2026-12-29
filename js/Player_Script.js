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
VERSIÓN:         1.2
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
R4: se ve la pieza SIEMPRE (orden del dueño: «corrige para que se
vea el video o la imagen», tras pantalla negra medida en su /exec):
(1) si la imagen PANORAMICO es más chica que la pared, se repite en
banda (clones .pano-clon) para que no haya pared vacía — caso del
dueño: foto de 1600x900 en pared de 5 TV, la mecánica de la semilla
la dejaba fuera de pantalla la mayor parte del ciclo (medido: cada
TV negro ~83% del ciclo, la imagen entra al TV 1 a los ~65 s);
(2) soporte de vídeo por item.tipo que arma el backend con el MIME
de Drive: NORMAL reproduce <video> mudo en bucle (solo la pieza
activa se reproduce) y PANORAMICO sincroniza el currentTime por
reloj global con corrección de deriva. Mecánica de la semilla
intacta (hash 60 s, localStorage, crossfade 0.8 s, compensación de
marcos, ES5).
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
  var panoClones = [];   // R4: clones de la banda panorámica (imagen o vídeo)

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
    // R4: fuera la banda anterior (clones de imagen o de vídeo pano)
    for (var n = 0; n < panoClones.length; n++) {
      if (panoClones[n].parentNode) panoClones[n].parentNode.removeChild(panoClones[n]);
    }
    panoClones = [];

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
  //    R4: si la imagen es más chica que la pared, se repite en banda
  //    (clones .pano-clon) para que no haya pared vacía.
  function montarPanoramico(item) {
    $slides.style.display = 'none';
    $panoBox.style.display = 'block';

    if (item.tipo === 'video') {
      montarPanoVideo(item);
      return;
    }

    $panoImg.style.display = 'block';

    var bandaMontada = false;   // R4: contra el doble montaje (guard + onload)
    function montarBanda() {
      if (bandaMontada) return;
      bandaMontada = true;
      var screenW = window.innerWidth;
      var bezelPx = item.marco || 0;
      var velocidad = item.velocidad || 100;
      var anchoPared = (screenW * TOTAL_TVS) + (bezelPx * (TOTAL_TVS - 1));
      var offsetTv = TV_INDEX * (screenW + bezelPx);
      var anchoImg = $panoImg.offsetWidth || screenW;

      // R4: repetir la imagen hasta cubrir la pared (banda continua)
      var copias = Math.max(1, Math.ceil(anchoPared / anchoImg));
      for (var c = 1; c < copias; c++) {
        var clon = document.createElement('img');
        clon.src = $panoImg.src;
        clon.alt = '';
        clon.className = 'pano-clon';
        $panoBox.appendChild(clon);
        panoClones.push(clon);
      }
      var anchoBanda = copias * anchoImg;
      var distancia = anchoPared + anchoBanda;

      function animar() {
        var ahora = Date.now() / 1000;
        var recorrido = (ahora * velocidad) % distancia;
        var globalX = anchoPared - recorrido;
        var localX = globalX - offsetTv;
        $panoImg.style.transform = 'translate3d(' + localX + 'px, 0, 0)';
        for (var k = 0; k < panoClones.length; k++) {
          panoClones[k].style.transform = 'translate3d(' + (localX + (k + 1) * anchoImg) + 'px, 0, 0)';
        }
        panoAnim = requestAnimationFrame(animar);
      }
      animar();
    }

    $panoImg.onload = montarBanda;
    $panoImg.onerror = function () {
      avisar('Imagen panorámica no carga: ' + item.archivo, true);
    };
    $panoImg.src = item.url;
    if ($panoImg.complete && $panoImg.naturalWidth > 0) {
      // R4: imagen ya cargada (mismo src en un remonte): onload no
      // vuelve a dispararse — montar la banda directamente
      montarBanda();
    }
  }

  // ── R4: vídeo panorámico sincronizado por reloj global: la posición
  //    es la de la semilla y el currentTime esperado sale del mismo
  //    reloj de pared; si un vídeo se desvía más de 0.5 s se corrige.
  //    Igual que con las imágenes: si el vídeo es más chico que la
  //    pared se repite en banda para que no haya pared vacía.
  function montarPanoVideo(item) {
    $panoImg.style.display = 'none';
    var video = document.createElement('video');
    video.className = 'pano-clon';   // mismas reglas de posición del pano
    video.muted = true;
    video.loop = true;
    video.setAttribute('playsinline', 'playsinline');
    video.preload = 'auto';
    $panoBox.appendChild(video);
    panoClones.push(video);          // la banda entera se limpia en montar()
    var banda = [video];

    function nuevoVideoBanda() {
      var clon = document.createElement('video');
      clon.className = 'pano-clon';
      clon.muted = true;
      clon.loop = true;
      clon.setAttribute('playsinline', 'playsinline');
      clon.preload = 'auto';
      clon.src = item.url;
      $panoBox.appendChild(clon);
      panoClones.push(clon);
      banda.push(clon);
      var pr = clon.play();
      if (pr && pr.catch) pr.catch(function () {});
      return clon;
    }

    video.onerror = function () {
      avisar('Vídeo panorámico no carga: ' + item.archivo, true);
    };
    video.onloadedmetadata = function () {
      var screenW = window.innerWidth;
      var bezelPx = item.marco || 0;
      var velocidad = item.velocidad || 100;
      var anchoPared = (screenW * TOTAL_TVS) + (bezelPx * (TOTAL_TVS - 1));
      var offsetTv = TV_INDEX * (screenW + bezelPx);
      var anchoVideo = video.offsetWidth || screenW;
      var distancia = anchoPared + anchoVideo;
      var dur = video.duration || 0;

      // R4: repetir el vídeo hasta cubrir la pared (banda continua)
      var copias = Math.max(1, Math.ceil(anchoPared / anchoVideo));
      for (var c = 1; c < copias; c++) nuevoVideoBanda();

      function animar() {
        var ahora = Date.now() / 1000;
        var recorrido = (ahora * velocidad) % distancia;
        var globalX = anchoPared - recorrido;
        var localX = globalX - offsetTv;
        for (var k = 0; k < banda.length; k++) {
          banda[k].style.transform = 'translate3d(' + (localX + k * anchoVideo) + 'px, 0, 0)';
          if (dur > 0) {
            var esperado = ahora % dur;
            if (Math.abs(banda[k].currentTime - esperado) > 0.5) {
              try { banda[k].currentTime = esperado; } catch (e) {}
            }
          }
        }
        panoAnim = requestAnimationFrame(animar);
      }
      animar();
    };
    video.src = item.url;
    var arranque = video.play();
    if (arranque && arranque.catch) arranque.catch(function () {});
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
      var pieza;
      if (s.tipo === 'video') {
        // R4: diapositiva de vídeo: mudo, en bucle, sin controles;
        // solo la pieza ACTIVA se reproduce (las demás quedan en pausa)
        pieza = document.createElement('video');
        pieza.muted = true;
        pieza.loop = true;
        pieza.setAttribute('playsinline', 'playsinline');
        pieza.preload = 'auto';
        pieza.src = s.url;
      } else {
        pieza = document.createElement('img');
        pieza.src = s.url;
      }
      pieza.alt = s.archivo;
      pieza.className = idx === 0 ? 'slide active' : 'slide';
      pieza.onerror = function () {
        avisar((s.tipo === 'video' ? 'Vídeo no carga: ' : 'Imagen no carga: ') + s.archivo, true);
      };
      $slides.appendChild(pieza);
      if (s.tipo === 'video' && idx === 0) {
        var arranque = pieza.play();
        if (arranque && arranque.catch) arranque.catch(function () {});
      }
    });

    var imgs = $slides.querySelectorAll('.slide');
    var indice = 0;

    function siguiente() {
      var ms = (slides[indice].duracion || 10) * 1000;
      slideTimer = setTimeout(function () {
        imgs[indice].classList.remove('active');
        indice = (indice + 1) % imgs.length;
        imgs[indice].classList.add('active');
        // R4: solo el vídeo ACTIVO se reproduce
        for (var p = 0; p < imgs.length; p++) {
          if (imgs[p].tagName !== 'VIDEO') continue;
          if (p === indice) {
            var reanuda = imgs[p].play();
            if (reanuda && reanuda.catch) reanuda.catch(function () {});
          } else {
            try { imgs[p].pause(); } catch (e) {}
          }
        }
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
