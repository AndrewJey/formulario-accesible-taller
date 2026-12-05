import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
const js = fs.readFileSync(path.join(root, 'script.js'), 'utf8');
const gsPath = path.join(root, 'google-forms', 'crear_formulario_google.gs');
const gs = fs.readFileSync(gsPath, 'utf8');

function extractBlock(source, startMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `Missing CSS block: ${startMarker}`);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error(`Unclosed CSS block: ${startMarker}`);
}

function parseHexVars(block) {
  const vars = {};
  for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    vars[match[1]] = match[2];
  }
  return vars;
}

function relativeLuminance(hex) {
  const channels = hex
    .slice(1)
    .match(/.{2}/g)
    .map((pair) => {
      const value = parseInt(pair, 16) / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(fgHex, bgHex) {
  const l1 = Math.max(relativeLuminance(fgHex), relativeLuminance(bgHex));
  const l2 = Math.min(relativeLuminance(fgHex), relativeLuminance(bgHex));
  return (l1 + 0.05) / (l2 + 0.05);
}

function createFormHarness({ includeLiveRegion = true, prefersDark = false } = {}) {
  class FakeClassList {
    constructor() {
      this.set = new Set();
    }
    toggle(cls, force) {
      if (force) this.set.add(cls);
      else this.set.delete(cls);
    }
    contains(cls) {
      return this.set.has(cls);
    }
  }

  let lastFocused = null;

  class FakeElement {
    constructor(tag, id = '', attrs = {}) {
      this.tagName = tag.toUpperCase();
      this.id = id;
      this.attrs = { ...attrs };
      this.value = '';
      this.checked = false;
      this.hidden = false;
      this.textContent = '';
      this.children = [];
      this.listeners = {};
      this.classList = new FakeClassList();
    }
    setAttribute(key, value) {
      this.attrs[key] = String(value);
    }
    getAttribute(key) {
      return this.attrs[key] ?? null;
    }
    removeAttribute(key) {
      delete this.attrs[key];
    }
    addEventListener(event, handler) {
      (this.listeners[event] ||= []).push(handler);
    }
    dispatch(event, payload = { preventDefault() {} }) {
      (this.listeners[event] || []).forEach((handler) => handler(payload));
    }
    appendChild(child) {
      this.children.push(child);
      return child;
    }
    focus() {
      lastFocused = this;
    }
    scrollIntoView() {}
  }

  const byId = new Map();
  const make = (tag, id, attrs = {}) => {
    const el = new FakeElement(tag, id, attrs);
    if (id) byId.set(id, el);
    return el;
  };

  const form = make('form', 'formulario-inscripcion');
  const seccionFormulario = make('section', 'seccion-formulario');
  const confirmacion = make('section', 'confirmacion');
  confirmacion.hidden = true;
  const resumenErrores = make('div', 'resumen-errores');
  resumenErrores.hidden = true;
  const tituloResumenErrores = make('h2', 'titulo-resumen-errores');
  const listaResumenErrores = make('ul', 'lista-resumen-errores');
  const anuncioEstado = includeLiveRegion ? make('div', 'anuncio-estado') : null;

  const campoNombre = make('input', 'nombre');
  const campoCorreo = make('input', 'correo');
  const campoTelefono = make('input', 'telefono');
  const campoFacultad = make('select', 'facultad');
  const campoSesion = make('select', 'sesion');
  const campoComentarios = make('textarea', 'comentarios');
  const contadorComentarios = make('p', 'comentarios-contador');
  const campoConsentimiento = make('input', 'consentimiento');
  const folioConfirmacion = make('strong', 'folio-confirmacion');
  const resumenDatos = make('dl', 'resumen-datos');
  const btnLimpiar = make('button', 'btn-limpiar');
  const btnImprimir = make('button', 'btn-imprimir');
  const btnNuevaInscripcion = make('button', 'btn-nueva-inscripcion');
  const btnTema = make('button', 'btn-tema', { 'aria-pressed': 'false' });
  const estadoTemaVisual = make('span', 'estado-tema-visual');

  const fieldKeys = [
    'nombre',
    'correo',
    'telefono',
    'perfil',
    'facultad',
    'modalidad',
    'sesion',
    'comentarios',
    'consentimiento',
  ];
  const containers = new Map();
  for (const key of fieldKeys) {
    containers.set(key, make('div', `cont-${key}`));
    const err = make('p', `${key}-error`);
    err.hidden = true;
  }

  const radiosPerfil = [
    make('input', 'perfil-grado', { name: 'perfil' }),
    make('input', 'perfil-docente', { name: 'perfil' }),
  ];
  radiosPerfil[0].value = 'Estudiante de grado o licenciatura';
  radiosPerfil[1].value = 'Docente o investigador(a)';

  const radiosModalidad = [
    make('input', 'modalidad-presencial', { name: 'modalidad' }),
    make('input', 'modalidad-virtual', { name: 'modalidad' }),
  ];
  radiosModalidad[0].value = 'Presencial (Auditorio Central, acceso sin escalones y ascensor)';
  radiosModalidad[1].value =
    'Virtual en vivo (plataforma con subtítulos en tiempo real y transcripción)';

  const casillasApoyos = [make('input', 'apoyo-subtitulos', { name: 'apoyos' })];
  casillasApoyos[0].value = 'Subtitulado en tiempo real';

  form.reset = () => {
    campoNombre.value = '';
    campoCorreo.value = '';
    campoTelefono.value = '';
    campoFacultad.value = '';
    campoSesion.value = '';
    campoComentarios.value = '';
    campoConsentimiento.checked = false;
    radiosPerfil.forEach((radio) => {
      radio.checked = false;
    });
    radiosModalidad.forEach((radio) => {
      radio.checked = false;
    });
    casillasApoyos.forEach((box) => {
      box.checked = false;
    });
  };

  form.querySelector = (selector) => {
    const fieldMatch = selector.match(/^\[data-campo="([^"]+)"\]$/);
    if (fieldMatch) return containers.get(fieldMatch[1]) || null;
    if (selector === 'input[name="perfil"]:checked') {
      return radiosPerfil.find((radio) => radio.checked) || null;
    }
    if (selector === 'input[name="modalidad"]:checked') {
      return radiosModalidad.find((radio) => radio.checked) || null;
    }
    return null;
  };

  form.querySelectorAll = (selector) => {
    if (selector === 'input[name="perfil"]') return radiosPerfil;
    if (selector === 'input[name="modalidad"]') return radiosModalidad;
    if (selector === 'input[name="apoyos"]:checked') {
      return casillasApoyos.filter((box) => box.checked);
    }
    return [];
  };

  const storage = new Map();
  const mediaListeners = [];
  const announcements = [];
  let printCount = 0;

  const fakeDocument = {
    title:
      'Formulario de inscripción – Taller Universitario de Accesibilidad e Inclusión Digital',
    documentElement: { dataset: {} },
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => new FakeElement(tag),
  };

  const sandbox = {
    document: fakeDocument,
    window: {
      setTimeout: (fn) => {
        fn();
        if (anuncioEstado && anuncioEstado.textContent) {
          announcements.push(anuncioEstado.textContent);
        }
      },
      print: () => {
        printCount += 1;
      },
      localStorage: {
        getItem: (key) => (storage.has(key) ? storage.get(key) : null),
        setItem: (key, value) => storage.set(key, String(value)),
      },
      matchMedia: () => ({
        matches: prefersDark,
        addEventListener: (_event, handler) => mediaListeners.push(handler),
      }),
    },
    Intl,
    Date,
    Math,
    Array,
    Boolean,
    RegExp,
  };

  vm.runInNewContext(js, sandbox, { filename: 'script.js' });

  return {
    byId,
    form,
    seccionFormulario,
    confirmacion,
    resumenErrores,
    tituloResumenErrores,
    listaResumenErrores,
    campoNombre,
    campoCorreo,
    campoTelefono,
    campoFacultad,
    campoSesion,
    campoComentarios,
    contadorComentarios,
    campoConsentimiento,
    folioConfirmacion,
    resumenDatos,
    btnLimpiar,
    btnImprimir,
    btnNuevaInscripcion,
    btnTema,
    estadoTemaVisual,
    radiosPerfil,
    radiosModalidad,
    casillasApoyos,
    storage,
    mediaListeners,
    announcements,
    fakeDocument,
    getLastFocused: () => lastFocused,
    getPrintCount: () => printCount,
  };
}

test('HTML contains WCAG 2.2 semantic landmarks, skip link, and accessible controls', () => {
  assert.match(html, /<!DOCTYPE html>/i);
  assert.match(html, /<html[^>]+lang="es"/i);
  assert.match(html, /<meta[^>]+name="viewport"/i);
  assert.match(html, /<meta[^>]+name="color-scheme"/i);
  assert.match(html, /<main\b/i);
  assert.match(html, /<h1\b/i);
  assert.match(html, /skip-link|Saltar al contenido/i);
  assert.match(html, /role="alert"/i);
  assert.match(html, /aria-live="polite"/i);
  assert.match(html, /aria-pressed=/i);
  assert.match(html, /<fieldset\b/i);
  assert.match(html, /<legend\b/i);
});

test('every input/select/textarea with id has an associated visible label and no placeholders', () => {
  const controlIds = [...html.matchAll(/<(?:input|select|textarea)\b[^>]*\bid="([^"]+)"[^>]*>/gi)]
    .filter((match) => !/type="hidden"/i.test(match[0]))
    .map((match) => match[1]);
  assert.ok(controlIds.length >= 19, `Expected >= 19 form controls, got ${controlIds.length}`);
  for (const id of controlIds) {
    assert.match(html, new RegExp(`<label[^>]+for="${id}"`, 'i'), `Missing <label for="${id}">`);
  }
  assert.equal([...html.matchAll(/\bplaceholder=/gi)].length, 0, 'Avoid placeholder-only labels');
});

test('ARIA/label ID references resolve and heading hierarchy has no skipped levels', () => {
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));

  const labelTargets = [...html.matchAll(/<label[^>]*\bfor="([^"]+)"/g)].map((match) => match[1]);
  for (const target of labelTargets) {
    assert.ok(ids.has(target), `label[for="${target}"] target does not exist`);
  }

  const ariaTargets = [...html.matchAll(/\baria-(?:describedby|labelledby)="([^"]+)"/g)].flatMap(
    (match) => match[1].split(/\s+/)
  );
  for (const target of ariaTargets) {
    assert.ok(ids.has(target), `ARIA target "${target}" does not exist`);
  }

  const headings = [...html.matchAll(/<h([1-6])\b/g)].map((match) => Number(match[1]));
  assert.equal(headings[0], 1, 'Document should start with <h1>');
  for (let i = 1; i < headings.length; i += 1) {
    assert.ok(
      headings[i] - headings[i - 1] <= 1,
      `Heading level skipped: h${headings[i - 1]} -> h${headings[i]}`
    );
  }
});

test('CSS supports dark mode, focus-visible, reduced motion, forced-colors, and WCAG contrast', () => {
  assert.match(css, /:focus-visible/);
  assert.match(css, /prefers-color-scheme:\s*dark/i);
  assert.match(css, /prefers-reduced-motion:\s*reduce/i);
  assert.match(css, /forced-colors:\s*active/i);
  assert.match(css, /color-scheme:/i);

  const lightVars = parseHexVars(extractBlock(css, ':root[data-theme="light"]'));
  const darkVars = parseHexVars(extractBlock(css, ':root[data-theme="dark"]'));

  for (const [label, fg, bg, min] of [
    ['light body text', lightVars['--color-texto'], lightVars['--color-superficie'], 4.5],
    ['light secondary text', lightVars['--color-texto-secundario'], lightVars['--color-superficie'], 4.5],
    ['light link text', lightVars['--color-enlace'], lightVars['--color-superficie'], 4.5],
    ['light primary button', lightVars['--color-btn-primario-texto'], lightVars['--color-btn-primario-fondo'], 4.5],
    ['light error text', lightVars['--color-error-texto'], lightVars['--color-error-fondo'], 4.5],
    ['light success text', lightVars['--color-exito-texto'], lightVars['--color-exito-fondo'], 4.5],
    ['light control border', lightVars['--color-borde-control'], lightVars['--color-control-fondo'], 3.0],
    ['dark body text', darkVars['--color-texto'], darkVars['--color-superficie'], 4.5],
    ['dark secondary text', darkVars['--color-texto-secundario'], darkVars['--color-superficie'], 4.5],
    ['dark link text', darkVars['--color-enlace'], darkVars['--color-superficie'], 4.5],
    ['dark primary button', darkVars['--color-btn-primario-texto'], darkVars['--color-btn-primario-fondo'], 4.5],
    ['dark error text', darkVars['--color-error-texto'], darkVars['--color-error-fondo'], 4.5],
    ['dark success text', darkVars['--color-exito-texto'], darkVars['--color-exito-fondo'], 4.5],
    ['dark control border', darkVars['--color-borde-control'], darkVars['--color-control-fondo'], 3.0],
  ]) {
    assert.ok(fg && bg, `Missing CSS variables for ${label}`);
    const ratio = contrastRatio(fg, bg);
    assert.ok(ratio >= min, `Insufficient contrast for ${label}: ${ratio.toFixed(2)}:1 < ${min}:1`);
  }
});

test('theme toggle manages aria-pressed, visual state, localStorage, OS sync, and announcements', () => {
  const h = createFormHarness({ prefersDark: false });

  assert.equal(h.fakeDocument.documentElement.dataset.theme, 'light');
  assert.equal(h.btnTema.getAttribute('aria-pressed'), 'false');
  assert.equal(h.estadoTemaVisual.textContent, 'Desactivado');

  h.mediaListeners.forEach((fn) => fn({ matches: true }));
  assert.equal(h.fakeDocument.documentElement.dataset.theme, 'dark');
  assert.equal(h.btnTema.getAttribute('aria-pressed'), 'true');
  assert.equal(h.estadoTemaVisual.textContent, 'Activado');

  h.btnTema.dispatch('click');
  assert.equal(h.fakeDocument.documentElement.dataset.theme, 'light');
  assert.equal(h.storage.get('tema-preferido'), 'light');
  assert.equal(h.btnTema.getAttribute('aria-pressed'), 'false');
  assert.equal(h.estadoTemaVisual.textContent, 'Desactivado');
  assert.ok(h.announcements.includes('Modo claro activado.'));

  h.btnTema.dispatch('click');
  assert.equal(h.fakeDocument.documentElement.dataset.theme, 'dark');
  assert.equal(h.storage.get('tema-preferido'), 'dark');
  assert.equal(h.btnTema.getAttribute('aria-pressed'), 'true');
  assert.ok(h.announcements.includes('Modo oscuro activado.'));

  // Explicit user preference takes precedence over subsequent OS changes
  h.mediaListeners.forEach((fn) => fn({ matches: false }));
  assert.equal(h.fakeDocument.documentElement.dataset.theme, 'dark');
});

test('anunciarEstado does not throw if #anuncio-estado is absent from the DOM', () => {
  const h = createFormHarness({ includeLiveRegion: false });
  assert.doesNotThrow(() => h.btnTema.dispatch('click'));
  assert.equal(h.fakeDocument.documentElement.dataset.theme, 'dark');
});

test('form validation lists required errors, moves focus to summary, validates formats, and clears live', () => {
  const h = createFormHarness();
  assert.equal(h.form.noValidate, true);

  h.form.dispatch('submit');
  assert.equal(h.resumenErrores.hidden, false);
  assert.equal(h.listaResumenErrores.children.length, 7);
  assert.equal(h.getLastFocused(), h.resumenErrores);
  assert.match(h.fakeDocument.title, /^Error \(7\)/);
  assert.equal(h.campoNombre.getAttribute('aria-invalid'), 'true');
  assert.equal(h.radiosPerfil[0].getAttribute('aria-invalid'), 'true');

  h.campoNombre.value = 'María';
  h.campoCorreo.value = 'maria@';
  h.campoTelefono.value = '123';
  h.form.dispatch('submit');
  assert.match(h.byId.get('nombre-error').textContent, /nombre y un apellido/);
  assert.match(h.byId.get('correo-error').textContent, /símbolo @/);
  assert.match(h.byId.get('telefono-error').textContent, /entre 8 y 15 dígitos/);

  h.campoNombre.value = 'María Gómez';
  h.campoNombre.dispatch('input');
  assert.equal(h.byId.get('nombre-error').hidden, true);
  assert.equal(h.campoNombre.getAttribute('aria-invalid'), null);
});

test('valid submission shows accessible confirmation with folio, summary rows, print, and reset', () => {
  const h = createFormHarness();

  h.campoNombre.value = 'María Elena Gómez Morales';
  h.campoCorreo.value = 'maria.gomez@universidad.edu';
  h.campoTelefono.value = '+506 8888-8888';
  h.radiosPerfil[0].checked = true;
  h.campoFacultad.value = 'Ingeniería y Tecnología';
  h.radiosModalidad[1].checked = true;
  h.campoSesion.value = 'Sesión 1: Martes 24 de noviembre, de 9:00 a 13:00';
  h.casillasApoyos[0].checked = true;
  h.campoComentarios.value = 'Gracias por la accesibilidad.';
  h.campoConsentimiento.checked = true;

  h.form.dispatch('submit');
  assert.equal(h.seccionFormulario.hidden, true);
  assert.equal(h.confirmacion.hidden, false);
  assert.match(h.folioConfirmacion.textContent, /^TALLER-\d{4}-\d{4}$/);
  assert.equal(h.getLastFocused(), h.confirmacion);
  assert.match(h.fakeDocument.title, /^Inscripción confirmada/);
  assert.equal(h.resumenDatos.children.length, 11);
  assert.ok(h.announcements.some((msg) => msg.includes('Inscripción enviada y confirmada')));

  h.btnImprimir.dispatch('click');
  assert.equal(h.getPrintCount(), 1);

  h.btnNuevaInscripcion.dispatch('click');
  assert.equal(h.confirmacion.hidden, true);
  assert.equal(h.seccionFormulario.hidden, false);
  assert.equal(h.campoNombre.value, '');
  assert.equal(h.getLastFocused(), h.campoNombre);
});

test('Google Apps Script parses cleanly, creates all 14 items, and validates regex patterns', () => {
  assert.ok(fs.existsSync(gsPath));
  assert.ok(fs.existsSync(path.join(root, 'google-forms', 'guia_google_forms.md')));

  const createdItems = [];
  const regexes = [];
  const logs = [];

  const mockValidationBuilder = () => {
    const builder = {
      setHelpText() {
        return builder;
      },
      requireTextMatchesPattern(pattern) {
        regexes.push(new RegExp(pattern));
        return builder;
      },
      requireTextIsEmail() {
        return builder;
      },
      requireTextLengthLessThanOrEqualTo() {
        return builder;
      },
      build() {
        return { ok: true };
      },
    };
    return builder;
  };

  const mockItem = (type) => {
    const item = {
      type,
      setTitle() { return item; },
      setHelpText() { return item; },
      setRequired() { return item; },
      setChoiceValues() { return item; },
      setValidation() { return item; },
    };
    createdItems.push(item);
    return item;
  };

  const mockForm = {
    setTitle() { return mockForm; },
    setDescription() { return mockForm; },
    setAcceptingResponses() { return mockForm; },
    setCollectEmail() { return mockForm; },
    setShowLinkToRespondAgain() { return mockForm; },
    setConfirmationMessage() { return mockForm; },
    addSectionHeaderItem() { return mockItem('section'); },
    addTextItem() { return mockItem('text'); },
    addMultipleChoiceItem() { return mockItem('radio'); },
    addListItem() { return mockItem('list'); },
    addCheckboxItem() { return mockItem('checkbox'); },
    addParagraphTextItem() { return mockItem('paragraph'); },
    getPublishedUrl() { return 'https://docs.google.com/forms/d/e/MOCK/viewform'; },
    getEditUrl() { return 'https://docs.google.com/forms/d/MOCK/edit'; },
  };

  vm.runInNewContext(
    `${gs}\ncrearFormularioAccesibleTaller();`,
    {
      FormApp: {
        create() { return mockForm; },
        createTextValidation: mockValidationBuilder,
        createParagraphTextValidation: mockValidationBuilder,
      },
      Logger: { log: (msg) => logs.push(msg) },
    },
    { filename: 'crear_formulario_google.gs' }
  );

  assert.equal(createdItems.length, 14);
  assert.equal(regexes.length, 2);
  assert.ok(logs.some((line) => line.includes('viewform')));

  const [nameRegex, phoneRegex] = regexes;
  assert.equal(nameRegex.test('María Elena Gómez Morales'), true);
  assert.equal(nameRegex.test('Ana M Pérez'), true);
  assert.equal(nameRegex.test('María'), false);
  assert.equal(phoneRegex.test('+506 8888-8888'), true);
  assert.equal(phoneRegex.test('123'), false);
});
