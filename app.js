(() => {
  "use strict";

  // ---------- Configuración ----------
  const ANIO = 2026;
  const MES = 11; // diciembre (los meses empiezan en 0)
  const TOTAL_DIAS = 28;
  const CARPETA = "recompensas/";
  const DIA_MS = 86400000;

  // Modo especial (se activa añadiendo algo a la dirección):
  //   ?modo=prueba  -> simulador: reloj falso que puedes adelantar, con su propio guardado.
  //                    No toca el progreso real.
  const MODO = new URLSearchParams(location.search).get("modo");
  const MODO_PRUEBA = MODO === "prueba";
  const CLAVE_GUARDADO = (MODO_PRUEBA ? "cajas-prueba-" : "cajas-estado-") + ANIO;
  const CLAVE_DESFASE = "cajas-prueba-desfase-" + ANIO;

  // Reloj: en modo prueba se le suma un desfase para "viajar en el tiempo".
  let desfase = 0;
  if (MODO_PRUEBA) {
    desfase = Number(localStorage.getItem(CLAVE_DESFASE)) || 0;
  }
  const ahora = () => Date.now() + desfase;

  // ---------- Regalos cifrados ----------
  // Los regalos están cifrados (AES-GCM) con una llave que sale de la contraseña.
  // Sin la contraseña, ni los archivos ni sus títulos se pueden leer.
  const CIFRADO = window.RECOMPENSAS_CIFRADAS || null;
  const CLAVE_LLAVE = "llave-" + ANIO;
  let llave = null; // CryptoKey AES-GCM, disponible tras entrar

  const deB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const aB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));

  async function derivarLlave(clave) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(clave), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: deB64(CIFRADO.sal), iterations: CIFRADO.iteraciones, hash: "SHA-256" },
      base, { name: "AES-GCM", length: 256 }, true, ["decrypt"]);
  }

  const descifrar = (iv, datos, k = llave) =>
    crypto.subtle.decrypt({ name: "AES-GCM", iv: typeof iv === "string" ? deB64(iv) : iv }, k,
      typeof datos === "string" ? deB64(datos) : datos);

  // Comprueba una llave intentando descifrar el verificador.
  async function llaveValida(k) {
    try {
      const t = new TextDecoder().decode(await descifrar(CIFRADO.verificador.iv, CIFRADO.verificador.datos, k));
      return t === "calendario-ok";
    } catch { return false; }
  }

  async function datosRecompensa(dia) {
    const r = CIFRADO && CIFRADO.regalos[dia];
    if (!r || !llave) return null;
    const meta = JSON.parse(new TextDecoder().decode(await descifrar(r.meta.iv, r.meta.datos)));
    // Cada archivo del día: dónde está cifrado (archivo, iv) y qué es (tipo, nombre)
    const partes = r.archivos
      ? r.archivos.map((a, i) => ({ ...a, ...(meta.archivos || [])[i] }))
      : r.archivo ? [{ archivo: r.archivo, iv: r.iv, tipo: meta.tipo, nombre: meta.nombre }] : [];
    return { ...meta, partes };
  }

  async function descargarRegalo(datos) {
    const resp = await fetch(CARPETA + datos.archivo, { cache: "no-cache" });
    if (!resp.ok) throw new Error("No se encuentra el archivo");
    const claro = await descifrar(datos.iv, await resp.arrayBuffer());
    return new Blob([claro], { type: datos.tipo });
  }

  const CORAZON = `<svg viewBox="0 0 100 92" aria-hidden="true"><path d="M50 86 C22 66 6 50 6 31 C6 17 16 7 29 7 C39 7 46 13 50 21 C54 13 61 7 71 7 C84 7 94 17 94 31 C94 50 78 66 50 86 Z"/></svg>`;
  const CANDADO = `<svg class="caja-candado" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2.5" fill="currentColor"/><path d="M8 10V7.5a4 4 0 0 1 8 0V10" fill="none" stroke="currentColor" stroke-width="2.4"/></svg>`;

  // ---------- Utilidades ----------
  const $ = (sel) => document.querySelector(sel);
  const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
  const reducirMovimiento = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Guardamos cuándo se abrió cada caja: { aperturas: { "1": 1764590160000, ... } }
  const leerAperturas = () => {
    try { return (JSON.parse(localStorage.getItem(CLAVE_GUARDADO)) || {}).aperturas || {}; }
    catch { return {}; }
  };
  const aperturas = leerAperturas();
  const abiertas = { has: (dia) => aperturas[dia] != null };

  // Junta lo guardado con lo de esta pestaña (por si hay otra pestaña abierta):
  // una caja abierta nunca vuelve a cerrarse y se queda con la primera fecha.
  const sincronizar = () => {
    const guardadas = leerAperturas();
    for (const dia in guardadas) {
      if (aperturas[dia] == null || guardadas[dia] < aperturas[dia]) aperturas[dia] = guardadas[dia];
    }
  };
  const guardar = () => {
    sincronizar();
    try { localStorage.setItem(CLAVE_GUARDADO, JSON.stringify({ aperturas })); } catch { /* sin almacenamiento */ }
  };
  const guardarApertura = (dia) => { sincronizar(); if (aperturas[dia] == null) aperturas[dia] = ahora(); guardar(); };

  // Cuándo se desbloquea cada caja: la caja N, el N de diciembre a las 00:00.
  // Si no se abre, se queda esperando: los regalos se acumulan y nunca se pierde ninguno.
  const desbloqueoDe = (dia) => new Date(ANIO, MES, dia).getTime();
  const estaDisponible = (dia) => abiertas.has(dia) || ahora() >= desbloqueoDe(dia);

  // La primera caja que todavía no se ha desbloqueado (o null si ya lo están todas).
  const siguienteBloqueada = () => {
    for (let dia = 1; dia <= TOTAL_DIAS; dia++) if (!estaDisponible(dia)) return dia;
    return null;
  };

  // Regalos desbloqueados que todavía no se han abierto.
  const pendientes = () => {
    let n = 0;
    for (let dia = 1; dia <= TOTAL_DIAS; dia++) if (estaDisponible(dia) && !abiertas.has(dia)) n++;
    return n;
  };

  const formatoEspera = (ms) => {
    const min = Math.ceil(ms / 60000);
    const h = Math.floor(min / 60);
    const m = min % 60;
    if (h === 0) return `${m} min`;
    return m ? `${h} h y ${m} min` : `${h} h`;
  };

  const formatoHora = (fecha) =>
    fecha.toLocaleString("es-ES", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });


  // Mezcla siempre igual, para que las cajas salgan desordenadas como en un calendario de verdad.
  const mezclar = (lista, semilla) => {
    const a = lista.slice();
    let s = semilla;
    const azar = () => (s = (s * 9301 + 49297) % 233280) / 233280;
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(azar() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };

  // ---------- Cajas ----------
  const contenedor = $("#cajas");
  const orden = [...mezclar([...Array(TOTAL_DIAS - 1)].map((_, i) => i + 1), 1828), TOTAL_DIAS];
  const cajas = [];

  orden.forEach((dia) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "caja" + (dia === TOTAL_DIAS ? " final" : "");
    b.dataset.dia = dia;
    b.innerHTML = `
      <span class="caja-sorpresa">${CORAZON}</span>
      <span class="caja-cuerpo"></span>
      <span class="caja-tapa"><span class="caja-lazo"></span></span>
      <span class="caja-etiqueta">${dia}</span>
      ${CANDADO}`;
    b.addEventListener("click", () => abrirCaja(b));
    contenedor.appendChild(b);
    cajas.push(b);
  });

  function actualizarCaja(b) {
    const dia = Number(b.dataset.dia);
    const disponible = estaDisponible(dia);
    const abierta = abiertas.has(dia);
    b.classList.toggle("bloqueada", !disponible);
    b.classList.toggle("disponible", disponible && !abierta);
    b.classList.toggle("abierta", abierta);
    // "hoy" = la caja que toca abrir ahora mismo (da saltitos)
    b.classList.toggle("hoy", disponible && !abierta);
    b.querySelector(".caja-candado").style.display = disponible ? "none" : "";
    b.setAttribute("aria-label",
      `Caja ${dia}` + (!disponible ? ", todavía cerrada" : abierta ? ", ya abierta" : ", lista para abrir"));
  }

  const actualizarTodo = () => { cajas.forEach(actualizarCaja); actualizarCuenta(); };

  // ---------- Abrir ----------
  let ocupado = false;

  async function abrirCaja(b) {
    if (ocupado) return;
    const dia = Number(b.dataset.dia);

    if (!estaDisponible(dia)) {
      reiniciarAnimacion(b, "sacudir");
      if (dia === siguienteBloqueada()) {
        avisar(`La caja ${dia} se abre en ${formatoEspera(desbloqueoDe(dia) - ahora())}.`);
      } else {
        avisar(`La caja ${dia} todavía no se ha desbloqueado.`);
      }
      return;
    }

    if (abiertas.has(dia)) {
      mostrarRecompensa(dia);
      return;
    }

    // Primera vez: la caja tiembla, la tapa salta y sale un corazón.
    ocupado = true;
    guardarApertura(dia);

    if (!reducirMovimiento) {
      b.classList.remove("hoy");
      reiniciarAnimacion(b, "sacudir");
      await esperar(450);
    }
    b.classList.add("destapando");
    actualizarTodo();
    setTimeout(() => b.classList.remove("destapando"), 950);
    if (!reducirMovimiento) {
      lanzarChispas(b, dia === TOTAL_DIAS ? 22 : 12);
      await esperar(900);
    }
    ocupado = false;
    mostrarRecompensa(dia);
  }

  function reiniciarAnimacion(el, clase, duracion = 500) {
    el.classList.remove(clase);
    void el.offsetWidth;
    el.classList.add(clase);
    setTimeout(() => el.classList.remove(clase), duracion);
  }

  function lanzarChispas(b, cantidad) {
    const colores = ["#fff4e2", "#e8463a", "#f2c14e", "#f6aebb"];
    for (let i = 0; i < cantidad; i++) {
      const c = document.createElement("span");
      c.className = "chispa";
      const ang = -Math.PI / 2 + (Math.random() - .5) * Math.PI * 1.3;
      const dist = 35 + Math.random() * 45;
      c.style.setProperty("--dx", Math.cos(ang) * dist + "px");
      c.style.setProperty("--dy", Math.sin(ang) * dist + "px");
      c.style.background = colores[i % colores.length];
      c.style.animationDelay = Math.random() * 120 + "ms";
      b.appendChild(c);
      setTimeout(() => c.remove(), 1100);
    }
  }

  // ---------- Visor ----------
  const modal = $("#modal");
  const modalContenido = $("#modalContenido");
  let ultimoFoco = null;

  let sonidos = [];       // trocitos de canciones sonando (se paran al cerrar)
  let urls = [];          // URLs temporales de los regalos descifrados (se liberan al cerrar)
  let peticion = 0;       // evita mezclar regalos si se abren dos seguidos

  async function mostrarRecompensa(dia) {
    ultimoFoco = document.activeElement;
    const esFinal = dia === TOTAL_DIAS;
    const mia = ++peticion;

    const abiertaEl = aperturas[dia] ? `, abierta el ${formatoHora(new Date(aperturas[dia]))}` : "";
    $("#modalFecha").textContent = `Caja ${dia} de ${TOTAL_DIAS}${abiertaEl}`;
    $("#modalTitulo").textContent = esFinal ? "Año y medio juntos" : "Tu regalo";
    modalContenido.innerHTML = `<p class="mensaje pendiente">Abriendo tu regalo…</p>`;
    modal.hidden = false;
    document.body.style.overflow = "hidden";
    modal.querySelector(".modal-cerrar").focus();

    let datos = null;
    try { datos = await datosRecompensa(dia); } catch { datos = null; }
    if (mia !== peticion) return;

    datos = datos || {};
    if (datos.titulo) $("#modalTitulo").textContent = datos.titulo;
    modalContenido.innerHTML = "";

    modalContenido.closest(".modal-hoja")?.classList.remove("con-fotos");
    const partes = datos.partes || [];
    const estilo = datos.estilo || (partes.length ? "" : "pergamino");

    if (estilo === "galleta" && datos.mensaje) {
      modalContenido.appendChild(crearGalleta(datos.mensaje));
    } else if (estilo === "tarro" && datos.razones) {
      modalContenido.appendChild(crearTarro(datos.razones));
    } else if (estilo === "cosas" && datos.cosas) {
      modalContenido.appendChild(crearCosas(datos.cosas));
    } else if (estilo === "cancion" && datos.cancion) {
      // Si el trocito va como archivo cifrado, la tarjeta se pone cuando se descarga
      if (!partes.length) modalContenido.appendChild(crearCancion(datos));
    } else if (estilo === "dato" && datos.dato) {
      modalContenido.appendChild(crearDato(datos.dato));
      if (datos.mensaje) modalContenido.appendChild(crearMensaje(datos.mensaje));
    } else if (estilo === "pergamino" && datos.mensaje) {
      // Cartas y dedicatorias
      modalContenido.appendChild(crearNota(datos.mensaje));
    } else if (datos.mensaje && estilo !== "collage" && estilo !== "cancion") {
      modalContenido.appendChild(crearMensaje(datos.mensaje));
    }

    if (partes.length) {
      const hueco = document.createElement("p");
      hueco.className = "mensaje pendiente";
      hueco.textContent = "Abriendo tu regalo…";
      modalContenido.appendChild(hueco);
      try {
        const blobs = await Promise.all(partes.map(descargarRegalo));
        if (mia !== peticion) return;
        const enlaces = blobs.map((b) => { const u = URL.createObjectURL(b); urls.push(u); return u; });
        if (estilo === "collage") {
          hueco.replaceWith(crearCollage(datos, enlaces));
          modalContenido.closest(".modal-hoja")?.classList.add("con-fotos");
        } else if (estilo === "cancion" && datos.cancion) {
          hueco.replaceWith(crearCancion({ ...datos, cancion: { ...datos.cancion, audio: enlaces[0] } }));
        } else {
          const visores = await Promise.all(partes.map((p, i) => crearVisor(p, blobs[i], enlaces[i])));
          hueco.replaceWith(...visores);
        }
      } catch {
        if (mia !== peticion) return;
        hueco.textContent = "No se ha podido abrir este regalo. Comprueba la conexión y vuelve a intentarlo.";
      }
    } else if (!modalContenido.children.length) {
      modalContenido.insertAdjacentHTML("beforeend",
        `<p class="mensaje pendiente">La sorpresa de esta caja todavía no está aquí.</p>`);
    }
  }

  function crearMensaje(texto) {
    const p = document.createElement("p");
    p.className = "mensaje";
    p.textContent = texto;
    return p;
  }

  // Galleta de la suerte: al tocarla se parte y sale el papelito con el mensaje
  function crearGalleta(texto) {
    const el = document.createElement("div");
    el.className = "galleta";
    el.innerHTML = `
      <button type="button" class="galleta-boton" aria-label="Abrir la galleta de la suerte">
        <span class="galleta-papel-asoma" aria-hidden="true"></span>
        <svg class="galleta-mitad izquierda" viewBox="0 0 200 110" aria-hidden="true">
          <path class="galleta-masa" d="M100 24 C62 0 10 18 12 60 C14 92 52 102 82 88 Q93 83 100 80 L95 67 L103 53 L96 38 Z"/>
          <path class="galleta-brillo" d="M34 40 C46 24 70 20 88 28"/>
          <path class="galleta-pliegue" d="M26 62 C46 48 78 52 97 72"/>
        </svg>
        <svg class="galleta-mitad derecha" viewBox="0 0 200 110" aria-hidden="true">
          <path class="galleta-masa" d="M100 24 C138 0 190 18 188 60 C186 92 148 102 118 88 Q107 83 100 80 L95 67 L103 53 L96 38 Z"/>
          <path class="galleta-pliegue" d="M174 62 C154 48 122 52 103 72"/>
        </svg>
      </button>
      <p class="galleta-ayuda">Toca la galleta para abrirla</p>
      <div class="galleta-papel" hidden><p></p></div>`;
    el.querySelector(".galleta-papel p").textContent = texto;
    const boton = el.querySelector(".galleta-boton");
    boton.addEventListener("click", async () => {
      el.classList.add("rota");
      boton.disabled = true;
      el.querySelector(".galleta-ayuda").hidden = true;
      if (!reducirMovimiento) await esperar(550);
      const papel = el.querySelector(".galleta-papel");
      papel.hidden = false;
      papel.setAttribute("tabindex", "-1");
      papel.focus({ preventScroll: true });
    }, { once: true });
    return el;
  }

  // Tarro de cristal lleno de papelitos: cada toque saca una razón
  function crearTarro(razones) {
    const el = document.createElement("div");
    el.className = "tarro";
    const colores = ["#fffdf7", "#f6aebb", "#f2c14e", "#e9fbf7", "#fff4e2"];
    const papeles = razones.map((_, i) => {
      const x = 22 + ((i * 37) % 56), y = 128 - Math.floor(i / 3) * 16 - (i % 3) * 3;
      const giro = ((i * 47) % 70) - 35;
      return `<rect class="tarro-papelito" data-i="${i}" x="${x}" y="${y}" width="18" height="9" rx="1.5"
        transform="rotate(${giro} ${x + 9} ${y + 4.5})" fill="${colores[i % colores.length]}"/>`;
    }).join("");
    el.innerHTML = `
      <button type="button" class="tarro-boton" aria-label="Sacar un papelito del tarro">
        <svg viewBox="0 0 120 160" aria-hidden="true">
          <rect class="tarro-tapa" x="28" y="8" width="64" height="16" rx="4"/>
          <rect class="tarro-tapa-raya" x="28" y="14" width="64" height="3"/>
          <path class="tarro-cristal" d="M32 24 h56 v8 q14 6 14 24 v84 q0 14 -14 14 h-56 q-14 0 -14 -14 v-84 q0 -18 14 -24 z"/>
          <g class="tarro-papeles">${papeles}</g>
          <path class="tarro-brillo" d="M26 60 q0 -14 8 -20 M24 76 v48"/>
          <path class="tarro-lazo" d="M44 30 q-8 -8 -2 -12 q6 -2 10 10 q4 -12 10 -10 q6 4 -2 12"/>
        </svg>
      </button>
      <p class="tarro-ayuda">Toca el tarro para sacar un papelito</p>
      <p class="tarro-cuenta" aria-live="polite"></p>
      <div class="tarro-sacados"></div>`;

    // Orden barajado (pero el mismo cada vez que se abre)
    const orden = razones.map((_, i) => i);
    let semilla = 1528;
    for (let i = orden.length - 1; i > 0; i--) {
      semilla = (semilla * 9301 + 49297) % 233280;
      const j = Math.floor((semilla / 233280) * (i + 1));
      [orden[i], orden[j]] = [orden[j], orden[i]];
    }

    const boton = el.querySelector(".tarro-boton");
    const cuenta = el.querySelector(".tarro-cuenta");
    const sacados = el.querySelector(".tarro-sacados");
    let n = 0;
    boton.addEventListener("click", () => {
      if (n >= razones.length) return;
      const i = orden[n++];
      el.querySelector(`.tarro-papelito[data-i="${n - 1}"]`)?.classList.add("fuera");
      reiniciarAnimacion(boton, "sacudir-tarro", 450);
      const papel = document.createElement("div");
      papel.className = "tarro-papel";
      const giro = ((n * 53) % 7) - 3;
      papel.style.setProperty("--giro", giro + "deg");
      papel.innerHTML = `<span class="tarro-numero"></span><p></p>`;
      papel.querySelector(".tarro-numero").textContent = n;
      papel.querySelector("p").textContent = razones[i];
      sacados.appendChild(papel);   // en orden: 1 2 / 3 4 / ...

      // El papel sale por la boca del tarro, da un saltito y vuela a su sitio
      if (!reducirMovimiento && papel.animate) {
        const tarro = boton.getBoundingClientRect();
        const fin = papel.getBoundingClientRect();
        const dx = tarro.left + tarro.width / 2 - (fin.left + fin.width / 2);
        const dy = tarro.top + tarro.height * .15 - (fin.top + fin.height / 2);
        papel.animate([
          { transform: `translate(${dx}px, ${dy + 40}px) scale(.15) rotate(-25deg)`, opacity: 0 },
          { transform: `translate(${dx}px, ${dy - 60}px) scale(.55) rotate(12deg)`, opacity: 1, offset: .35 },
          { transform: `translate(0, 0) scale(1) rotate(${giro}deg)`, opacity: 1 }
        ], { duration: 900, easing: "cubic-bezier(.3, .8, .3, 1)" });
        setTimeout(() => papel.scrollIntoView({ behavior: "smooth", block: "nearest" }), 650);
      }
      cuenta.textContent = n < razones.length ? `${n} de ${razones.length}` : `Las ${razones.length}. Y muchas más.`;
      el.querySelector(".tarro-ayuda").textContent = n < razones.length ? "Toca otra vez para sacar otra" : "";
      if (n >= razones.length) { boton.disabled = true; el.classList.add("vacio"); }
    });
    return el;
  }

  // Tarjetas con un corazón: al tocar cada una se da la vuelta y enseña una cosa
  function crearCosas(cosas) {
    const el = document.createElement("div");
    el.className = "cosas";
    el.innerHTML = `
      <p class="cosas-ayuda">Toca cada corazón para darle la vuelta</p>
      <div class="cosas-rejilla"></div>
      <p class="cosas-cuenta" aria-live="polite"></p>`;
    const rejilla = el.querySelector(".cosas-rejilla");
    const cuenta = el.querySelector(".cosas-cuenta");
    let vistas = 0;
    const contar = () => {
      cuenta.textContent = vistas < cosas.length
        ? `${vistas} de ${cosas.length}`
        : `Las ${cosas.length}. Y me dejo muchas.`;
    };
    cosas.forEach((cosa, i) => {
      const carta = document.createElement("button");
      carta.type = "button";
      carta.className = "cosa";
      carta.setAttribute("aria-label", `Tarjeta ${i + 1}, sin descubrir`);
      carta.innerHTML = `
        <span class="cosa-giro">
          <span class="cosa-cara cosa-delante">${CORAZON}<b>${i + 1}</b></span>
          <span class="cosa-cara cosa-detras"></span>
        </span>`;
      carta.querySelector(".cosa-detras").textContent = cosa;
      carta.addEventListener("click", () => {
        if (carta.classList.contains("vista")) return;
        carta.classList.add("vista");
        carta.setAttribute("aria-label", `${i + 1}: ${cosa}`);
        vistas++;
        contar();
      });
      rejilla.appendChild(carta);
    });
    contar();
    return el;
  }

  // Tarjeta de canción, como las que se comparten desde una app de música
  function crearCancion(datos) {
    const { titulo, artista, enlace, audio, portada } = datos.cancion;
    const inicio = Number(datos.cancion.inicio) || 0;       // segundo del fragmento donde empieza
    const duracion = Number(datos.cancion.duracion) || 7;   // segundos que suena
    const busqueda = enlace || `https://open.spotify.com/search/${encodeURIComponent(titulo + " " + artista)}`;
    const el = document.createElement("div");
    el.className = "cancion";
    el.innerHTML = `
      <div class="cancion-tarjeta">
        <div class="cancion-portada" aria-hidden="true">
          <span class="cancion-disco"><span class="cancion-etiqueta">${CORAZON}</span></span>
        </div>
        <div class="cancion-info">
          <p class="cancion-titulo"></p>
          <p class="cancion-artista"></p>
        </div>
        <div class="cancion-barra" aria-hidden="true"><span></span></div>
        <div class="cancion-tiempos" aria-hidden="true"><span class="cancion-pasado">0:00</span><span class="cancion-resta">-0:0${duracion}</span></div>
        <div class="cancion-controles">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h2v14H6zM20 5v14L9 12z"/></svg>
          <button type="button" class="cancion-play" aria-label="Escuchar un trocito">
            <svg class="icono-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
            <svg class="icono-pausa" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>
          </button>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 5h2v14h-2zM4 5v14l11-7z"/></svg>
        </div>
        <p class="cancion-pie">Sonando para ti</p>
      </div>
      <a class="boton cancion-escuchar" target="_blank" rel="noopener">Escuchar la canción entera</a>`;
    el.querySelector(".cancion-titulo").textContent = titulo;
    el.querySelector(".cancion-artista").textContent = artista;
    el.querySelector(".cancion-escuchar").href = busqueda;

    if (portada) {
      const etiqueta = el.querySelector(".cancion-etiqueta");
      etiqueta.innerHTML = "";
      etiqueta.style.backgroundImage = `url("${portada}")`;
      el.querySelector(".cancion-portada").style.setProperty("--portada", `url("${portada}")`);
      el.querySelector(".cancion-portada").classList.add("con-foto");
    }

    const play = el.querySelector(".cancion-play");
    if (!audio) {
      play.disabled = true;
    } else {
      // Un trocito de la canción: suena unos segundos y para
      const sonido = new Audio();
      sonido.preload = "none";
      sonido.src = audio;
      sonidos.push(sonido);
      const barra = el.querySelector(".cancion-barra span");
      const pasado = el.querySelector(".cancion-pasado");
      const resta = el.querySelector(".cancion-resta");
      const seg = (n) => `0:${String(Math.max(0, Math.round(n))).padStart(2, "0")}`;
      let animacion = 0;

      const pintar = () => {
        const t = Math.min(duracion, Math.max(0, sonido.currentTime - inicio));
        barra.style.width = (t / duracion) * 100 + "%";
        pasado.textContent = seg(t);
        resta.textContent = "-" + seg(duracion - t);
        if (t >= duracion) parar(true);
        else if (!sonido.paused) animacion = requestAnimationFrame(pintar);
      };
      const parar = (fin) => {
        sonido.pause();
        cancelAnimationFrame(animacion);
        el.classList.remove("sonando");
        play.setAttribute("aria-label", "Escuchar un trocito");
        if (fin) { sonido.currentTime = inicio; barra.style.width = "100%"; }
      };
      play.addEventListener("click", async () => {
        if (!sonido.paused) { parar(false); return; }
        try {
          const t = sonido.currentTime - inicio;
          if (!(t >= 0 && t < duracion - .2)) sonido.currentTime = inicio;
          el.classList.add("sonando");
          play.setAttribute("aria-label", "Pausar");
          await sonido.play();
          animacion = requestAnimationFrame(pintar);
        } catch {
          parar(false);
          avisar("No se ha podido reproducir. Prueba con el botón de escuchar la canción entera.");
        }
      });
      sonido.addEventListener("ended", () => parar(true));
    }

    if (datos.mensaje) el.appendChild(crearMensaje(datos.mensaje));
    return el;
  }

  // Dato relevante: un número grande que cuenta hacia arriba y sus equivalencias
  function crearDato(dato) {
    const el = document.createElement("div");
    el.className = "dato";
    el.innerHTML = `
      <p class="dato-numero">0</p>
      <p class="dato-unidad"></p>
      <p class="dato-texto"></p>
      <ul class="dato-detalles"></ul>
      <p class="dato-fechas"></p>`;
    el.querySelector(".dato-unidad").textContent = dato.unidad || "";
    el.querySelector(".dato-texto").textContent = dato.texto || "";
    el.querySelector(".dato-fechas").textContent = dato.fechas || "";
    const lista = el.querySelector(".dato-detalles");
    for (const d of dato.detalles || []) {
      const li = document.createElement("li");
      li.innerHTML = "<strong></strong><span></span>";
      li.querySelector("strong").textContent = d.valor;
      li.querySelector("span").textContent = d.texto;
      lista.appendChild(li);
    }
    const numero = el.querySelector(".dato-numero");
    const fin = Number(dato.numero) || 0;
    const formato = (n) => n.toLocaleString("es-ES");
    numero.textContent = formato(fin);
    if (!reducirMovimiento) {
      // Cuenta desde 0 hasta el número (si la pestaña está en segundo plano, se queda en el final)
      const inicio = performance.now() + 300, dur = 1600;
      const paso = (t) => {
        const k = Math.min(1, Math.max(0, (t - inicio) / dur));
        numero.textContent = formato(Math.round(fin * (1 - Math.pow(1 - k, 3))));
        if (k < 1 && el.isConnected) requestAnimationFrame(paso);
        else numero.textContent = formato(fin);
      };
      requestAnimationFrame(paso);
    }
    return el;
  }

  const parrafos = (texto) => (texto || "").split(/\n\s*\n/).map((t) => t.trim()).filter(Boolean);

  // Fotos como polaroids. Si cada foto tiene su texto, van como un álbum: foto y texto al lado.
  function crearCollage(datos, enlaces) {
    const el = document.createElement("div");
    el.className = "collage";
    const pies = datos.pies || [];
    const trozos = parrafos(datos.mensaje);
    const textos = datos.textos || (datos.album !== false && trozos.length === enlaces.length ? trozos : null);

    const polaroid = (url, i) => {
      const fig = document.createElement("figure");
      fig.className = "polaroid";
      fig.style.setProperty("--giro", [-4, 3, -2, 4, -3][i % 5] + "deg");
      const a = document.createElement("a");
      a.href = url;
      a.target = "_blank";
      a.rel = "noopener";
      const img = document.createElement("img");
      img.src = url;
      img.alt = pies[i] || `Foto ${i + 1}`;
      a.appendChild(img);
      fig.appendChild(a);
      if (pies[i]) {
        const pie = document.createElement("figcaption");
        pie.textContent = pies[i];
        fig.appendChild(pie);
      }
      return fig;
    };

    if (textos) {
      el.classList.add("album");
      enlaces.forEach((url, i) => {
        const fila = document.createElement("div");
        fila.className = "recuerdo";
        fila.style.animationDelay = i * 180 + "ms";
        fila.appendChild(polaroid(url, i));
        // Si el texto solo repite el pie de foto, la foto va sola
        const limpio = (t) => (t || "").toLowerCase().replace(/[^a-záéíóúñü]/g, "");
        if (textos[i] && limpio(textos[i]) !== limpio(pies[i])) {
          const p = document.createElement("p");
          p.className = "recuerdo-texto";
          p.textContent = textos[i];
          fila.appendChild(p);
        } else {
          fila.classList.add("solo");
        }
        el.appendChild(fila);
      });
      return el;
    }

    const fotos = document.createElement("div");
    fotos.className = "collage-fotos";
    enlaces.forEach((url, i) => {
      const fig = polaroid(url, i);
      fig.style.animationDelay = i * 160 + "ms";
      // Fotos horizontales marcadas en textos.json: enteras y a lo ancho, arriba
      if ((datos.apaisadas || []).includes(i + 1)) {
        fig.classList.add("apaisada");
        fotos.classList.add("con-apaisada");
      }
      fotos.appendChild(fig);
    });
    el.appendChild(fotos);
    if (datos.mensaje) el.appendChild(crearNota(datos.mensaje));
    return el;
  }

  // Cartas y dedicatorias: una hoja de libreta sujeta con cinta, como la carta del buzón
  function crearNota(texto) {
    const el = document.createElement("div");
    el.className = "nota";
    el.innerHTML = `
      <span class="nota-cinta izquierda" aria-hidden="true"></span>
      <span class="nota-cinta derecha" aria-hidden="true"></span>
      <div class="nota-texto"></div>
      <span class="nota-corazon" aria-hidden="true">${CORAZON}</span>`;
    const caja = el.querySelector(".nota-texto");
    for (const parrafo of parrafos(texto)) {
      const p = document.createElement("p");
      p.textContent = parrafo;
      caja.appendChild(p);
    }
    return el;
  }

  async function crearVisor(datos, blob, url) {
    const tipo = datos.tipo || "";
    let el;

    if (tipo.startsWith("image/")) {
      el = document.createElement("img");
      el.src = url;
      el.alt = "La sorpresa de hoy";
    } else if (tipo.startsWith("video/")) {
      el = document.createElement("video");
      el.src = url;
      el.controls = true;
      el.playsInline = true;
      el.autoplay = true;
    } else if (tipo.startsWith("audio/")) {
      el = document.createElement("audio");
      el.src = url;
      el.controls = true;
      el.autoplay = true;
    } else if (tipo.startsWith("text/plain")) {
      el = document.createElement("div");
      el.className = "texto";
      el.textContent = await blob.text();
    } else if (tipo === "application/pdf" || tipo.startsWith("text/html")) {
      // Algunos móviles no muestran PDF incrustados: dejamos también el botón para abrirlo
      el = document.createElement("div");
      const marco = document.createElement("iframe");
      marco.src = url;
      marco.title = "La sorpresa de hoy";
      el.append(marco, enlaceArchivo(url, datos.nombre));
    } else {
      el = enlaceArchivo(url, datos.nombre);
    }
    return el;
  }

  function enlaceArchivo(url, nombre) {
    const a = document.createElement("a");
    a.className = "boton";
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener";
    if (nombre) a.download = nombre;
    a.textContent = "Abrir la sorpresa";
    return a;
  }

  function cerrarModal() {
    peticion++;
    modal.hidden = true;
    document.body.style.overflow = "";
    modalContenido.querySelectorAll("video, audio").forEach((m) => m.pause());
    sonidos.forEach((m) => { m.pause(); m.removeAttribute("src"); });
    sonidos = [];
    modalContenido.innerHTML = "";
    urls.forEach((u) => URL.revokeObjectURL(u));
    urls = [];
    if (ultimoFoco) ultimoFoco.focus();
  }

  modal.addEventListener("click", (e) => { if (e.target.closest("[data-cerrar]")) cerrarModal(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !modal.hidden) cerrarModal(); });

  // ---------- Aviso ----------
  const aviso = $("#aviso");
  let temporizador;
  function avisar(texto) {
    aviso.textContent = texto;
    aviso.classList.add("visible");
    clearTimeout(temporizador);
    temporizador = setTimeout(() => aviso.classList.remove("visible"), 2800);
  }

  // ---------- Cuenta atrás ----------
  // Antes del 1 de diciembre cuenta hasta la primera caja. Después, cuenta
  // hasta la siguiente caja, que se abre a las 00:00 de su día.
  const cuenta = $("#cuenta");
  const cuentaTitulo = $("#cuentaTitulo");
  const pista = $("#pista");
  let estadoAnterior = "";

  function pintarReloj(ms) {
    let resto = Math.max(0, ms);
    const d = Math.floor(resto / DIA_MS); resto -= d * DIA_MS;
    const h = Math.floor(resto / 3600000); resto -= h * 3600000;
    const m = Math.floor(resto / 60000); resto -= m * 60000;
    $("#cDias").textContent = d;
    $("#cHoras").textContent = String(h).padStart(2, "0");
    $("#cMin").textContent = String(m).padStart(2, "0");
    $("#cSeg").textContent = String(Math.floor(resto / 1000)).padStart(2, "0");
  }

  const disponibles = $("#disponibles");
  const disponiblesNumero = $("#disponiblesNumero");
  const disponiblesTexto = $("#disponiblesTexto");

  // Al pulsar el contador, lleva a la primera caja sin abrir.
  disponibles.addEventListener("click", () => {
    const caja = contenedor.querySelector(".caja.disponible");
    if (!caja) {
      avisar("No tienes regalos sin abrir ahora mismo.");
      return;
    }
    caja.scrollIntoView({ behavior: reducirMovimiento ? "auto" : "smooth", block: "center" });
    caja.focus({ preventScroll: true });
    setTimeout(() => reiniciarAnimacion(caja, "sacudir", 500), 400);
  });

  function actualizarCuenta() {
    const proxima = siguienteBloqueada();
    const porAbrir = pendientes();
    let clave;

    // Regalos acumulados sin abrir
    if (disponiblesNumero.textContent !== String(porAbrir)) {
      if (porAbrir > Number(disponiblesNumero.textContent)) reiniciarAnimacion(disponibles, "salto", 650);
      disponiblesNumero.textContent = porAbrir;
    }
    disponibles.classList.toggle("hay", porAbrir > 0);
    disponiblesTexto.textContent = "sin abrir";
    disponibles.setAttribute("aria-label",
      porAbrir === 0 ? "No tienes regalos sin abrir" : porAbrir === 1 ? "Tienes 1 regalo sin abrir" : `Tienes ${porAbrir} regalos sin abrir`);

    if (proxima === null) {
      // Ya están todas desbloqueadas
      clave = "todas-" + porAbrir;
      cuenta.hidden = true;
      if (porAbrir === 0) {
        cuentaTitulo.textContent = "Has abierto las 28 cajas";
        pista.textContent = "Feliz año y medio, mi amor.";
      } else {
        cuentaTitulo.textContent = "Ya no quedan cajas por desbloquear";
        pista.textContent = "Abre las que te quedan cuando quieras.";
      }
    } else {
      const momento = desbloqueoDe(proxima);
      clave = "espera-" + proxima;
      cuenta.hidden = false;
      pintarReloj(momento - ahora());
      if (proxima === 1) {
        cuentaTitulo.textContent = "La primera caja se abre en";
        pista.textContent = "El 1 de diciembre a las 00:00.";
      } else {
        cuentaTitulo.textContent = proxima === TOTAL_DIAS ? "La última caja se abre en" : "El siguiente regalo se abre en";
        pista.textContent = `Es la caja ${proxima} y se abre el ${formatoHora(new Date(momento))}.`;
      }
    }

    // Cuando el reloj llega a cero, se desbloquea la caja sin recargar la página.
    clave += "-" + porAbrir;
    if (clave !== estadoAnterior) {
      estadoAnterior = clave;
      cajas.forEach(actualizarCaja);
    }
  }

  // ---------- Panel del modo prueba ----------
  function montarPanelPrueba() {
    const panel = document.createElement("aside");
    panel.className = "panel-prueba";
    panel.setAttribute("aria-label", "Controles del modo prueba");
    panel.innerHTML = `
      <button type="button" class="panel-titulo" data-plegar aria-expanded="true">Modo prueba <span>ocultar</span></button>
      <p class="panel-reloj" id="panelReloj"></p>
      <div class="panel-botones">
        <button type="button" data-salto="3600000">+1 hora</button>
        <button type="button" data-salto="21600000">+6 horas</button>
        <button type="button" data-salto="86400000">+1 día</button>
        <button type="button" data-ir="1">Ir al 1 dic</button>
        <button type="button" data-ir="28">Ir al 28 dic</button>
        <button type="button" data-reiniciar class="panel-reiniciar">Empezar de cero</button>
      </div>
      <p class="panel-nota">Este modo tiene su propio guardado y no toca el progreso real.</p>`;
    document.body.appendChild(panel);

    const reloj = panel.querySelector("#panelReloj");
    const pintar = () => {
      reloj.textContent = new Date(ahora()).toLocaleString("es-ES",
        { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    };
    const fijarDesfase = (nuevo) => {
      desfase = Math.max(0, nuevo); // solo hacia delante, nunca antes de hoy
      localStorage.setItem(CLAVE_DESFASE, String(desfase));
      estadoAnterior = "";
      actualizarCuenta();
      pintar();
    };

    panel.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.hasAttribute("data-plegar")) {
        const plegado = panel.classList.toggle("plegado");
        b.setAttribute("aria-expanded", String(!plegado));
        b.querySelector("span").textContent = plegado ? "mostrar" : "ocultar";
      } else if (b.dataset.salto) {
        fijarDesfase(desfase + Number(b.dataset.salto));
      } else if (b.dataset.ir) {
        const destino = new Date(ANIO, MES, Number(b.dataset.ir), 0, 0, 0).getTime();
        if (destino <= ahora()) { avisar("Ya has pasado esa fecha. Usa «Empezar de cero»."); return; }
        fijarDesfase(destino - Date.now());
      } else if (b.hasAttribute("data-reiniciar")) {
        localStorage.removeItem(CLAVE_GUARDADO);
        localStorage.removeItem(CLAVE_DESFASE);
        localStorage.removeItem("carta-leida-prueba-" + ANIO);
        location.reload();
      }
    });

    pintar();
    setInterval(pintar, 1000);
  }

  // ---------- Buzón y carta de bienvenida ----------
  const CLAVE_CARTA = "carta-leida-" + (MODO_PRUEBA ? "prueba-" : "") + ANIO;
  const buzon = $("#buzon");
  const buzonTexto = $("#buzonTexto");
  const cartaModal = $("#cartaModal");
  const cartaEscena = $("#cartaEscena");
  let cartaAbierta = false;

  function pintarBuzon() {
    let leida = false;
    try { leida = localStorage.getItem(CLAVE_CARTA) === "1"; } catch { /* sin almacenamiento */ }
    buzon.classList.toggle("sin-leer", !leida);
    buzon.classList.toggle("leida", leida);
    buzonTexto.textContent = leida ? "Volver a leer la carta" : "Tienes una carta";
    buzon.setAttribute("aria-label", leida ? "Volver a leer la carta de bienvenida" : "Tienes una carta. Ábrela");
  }

  async function abrirCarta() {
    if (cartaAbierta) return;
    cartaAbierta = true;
    ultimoFoco = document.activeElement;

    // El sobre sale volando del buzón
    buzon.classList.add("sacando");
    if (!reducirMovimiento) await esperar(450);

    const carta = $("#carta");
    cartaModal.className = "carta-modal";
    carta.style.transition = "none";
    carta.style.transform = "";
    carta.style.clipPath = "";
    carta.scrollTop = 0;
    cartaModal.hidden = false;
    document.body.style.overflow = "hidden";

    if (reducirMovimiento) {
      cartaModal.classList.add("abierta", "leyendo");
    } else {
      // Medimos dónde acaba el folio (centrado, tamaño real) y dónde está el sobre,
      // y colocamos el folio encogido dentro del sobre con transform (técnica FLIP).
      const f = carta.getBoundingClientRect();
      const s = cartaEscena.getBoundingClientRect();
      const escala = (s.width * 0.86) / f.width;
      const dx = (s.left + s.width / 2) - (f.left + f.width / 2);
      const arribaDentro = s.top + s.height * 0.1;                 // borde superior del folio dentro del sobre
      const dyDentro = arribaDentro + (f.height * escala) / 2 - (f.top + f.height / 2);
      const subida = s.height * 0.62;                              // cuánto asoma al salir
      // Solo se ve la parte del folio que cabe en el sobre (el resto sigue "dentro")
      const visible = (s.height * 0.86) / escala;
      const recorte = Math.max(0, f.height - visible);

      const dentro = `translate(${dx}px, ${dyDentro}px) scale(${escala})`;
      const fuera = `translate(${dx}px, ${dyDentro - subida}px) scale(${escala})`;
      carta.style.transform = dentro;
      carta.style.clipPath = `inset(0 0 ${recorte}px 0 round 6px)`;
      void carta.offsetWidth; // aplica la posición inicial sin animar

      await esperar(450);
      cartaModal.classList.add("abierta");                         // se abre la solapa

      await esperar(500);
      carta.style.transition = "transform .75s cubic-bezier(.3, .7, .3, 1)";
      carta.style.transform = fuera;                               // el folio sale del sobre

      await esperar(800);
      cartaModal.classList.add("leyendo");                         // el sobre cae
      carta.style.transition = "transform .7s cubic-bezier(.2, .8, .25, 1), clip-path .7s cubic-bezier(.2, .8, .25, 1)";
      carta.style.transform = "translate(0, 0) scale(1)";          // el folio se coloca para leer
      carta.style.clipPath = "inset(0 0 0px 0 round 6px)";
    }
    carta.focus({ preventScroll: true });

    try { localStorage.setItem(CLAVE_CARTA, "1"); } catch { /* sin almacenamiento */ }
  }

  function cerrarCarta() {
    if (!cartaAbierta) return;
    cartaAbierta = false;
    cartaModal.hidden = true;
    document.body.style.overflow = "";
    buzon.classList.remove("sacando");
    pintarBuzon();
    if (ultimoFoco) ultimoFoco.focus();
  }

  buzon.addEventListener("click", abrirCarta);
  cartaModal.addEventListener("click", (e) => { if (e.target.closest("[data-cerrar-carta]")) cerrarCarta(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && cartaAbierta) cerrarCarta(); });
  pintarBuzon();

  // ---------- Contraseña ----------
  // La contraseña no está guardada en ningún sitio: se comprueba intentando descifrar
  // un dato de control. Si es correcta, la llave se recuerda en este dispositivo.
  function montarAcceso() {
    const acceso = $("#acceso");
    const form = $("#accesoForm");
    const campo = $("#accesoClave");
    const error = $("#accesoError");
    const boton = form.querySelector(".acceso-boton");

    const entrar = (animar) => {
      document.body.classList.remove("con-acceso");
      if (animar) acceso.classList.add("fuera");
      else acceso.hidden = true;
      setTimeout(() => { acceso.hidden = true; }, 600);
    };

    if (!CIFRADO || !window.crypto || !crypto.subtle) {
      error.textContent = !CIFRADO
        ? "Faltan los regalos cifrados (recompensas/lista.js)."
        : "Abre el calendario desde su dirección https para poder entrar.";
      boton.disabled = true;
      return;
    }

    // ¿Ya entró antes en este dispositivo?
    (async () => {
      try {
        const guardada = localStorage.getItem(CLAVE_LLAVE);
        if (guardada) {
          const k = await crypto.subtle.importKey("raw", deB64(guardada), "AES-GCM", true, ["decrypt"]);
          if (await llaveValida(k)) { llave = k; entrar(false); return; }
          localStorage.removeItem(CLAVE_LLAVE);
        }
      } catch { /* sin almacenamiento o llave antigua */ }
      campo.focus();
    })();

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      boton.disabled = true;
      boton.textContent = "Comprobando…";
      error.textContent = "";
      let k = null;
      try { k = await derivarLlave(campo.value.trim()); } catch { k = null; }
      const ok = k && await llaveValida(k);
      boton.disabled = false;
      boton.textContent = "Entrar";

      if (ok) {
        llave = k;
        try { localStorage.setItem(CLAVE_LLAVE, aB64(await crypto.subtle.exportKey("raw", k))); } catch { /* sin almacenamiento */ }
        campo.value = "";
        entrar(true);
      } else {
        error.textContent = "Esa no es la contraseña. Prueba otra vez.";
        campo.setAttribute("aria-invalid", "true");
        campo.select();
        form.classList.remove("sacudir");
        void form.offsetWidth;
        form.classList.add("sacudir");
      }
    });
    campo.addEventListener("input", () => {
      campo.removeAttribute("aria-invalid");
      error.textContent = "";
    });
  }

  // ---------- Inicio ----------
  montarAcceso();
  if (MODO_PRUEBA) montarPanelPrueba();
  cajas.forEach(actualizarCaja);
  actualizarCuenta();
  setInterval(actualizarCuenta, 1000);
})();
