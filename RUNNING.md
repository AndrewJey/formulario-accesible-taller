# Desarrollo local — Formulario Accesible de Inscripción al Taller

Aplicación estática (HTML5 + CSS + JavaScript nativo) sin dependencias de compilación ni backend, acompañada de un script de Google Apps Script (`google-forms/crear_formulario_google.gs`).

## Cómo abrir y probar localmente

1. Abre [`index.html`](index.html) directamente en Microsoft Edge, Chrome o Firefox.
2. O levanta un servidor local estático:
   ```powershell
   python -m http.server 8000 --bind 127.0.0.1
   ```
   y abre `http://127.0.0.1:8000`.
3. Sitio público en GitHub Pages: https://andrewjey.github.io/formulario-accesible-taller/

## Verificación automatizada

Con Node 22+:
```powershell
node --test tests/form.test.mjs
```

Las pruebas verifican estructura semántica WCAG 2.2 (enlace de salto, `h1`, `<main>`, etiquetas asociadas a cada control sin depender de `placeholder`, integridad de IDs `aria-describedby`/`aria-labelledby` y jerarquía de encabezados), contraste WCAG en modo claro y oscuro, comportamiento real de `script.js` (alternancia de tema con `aria-pressed`, `localStorage` y `prefers-color-scheme`, manejo seguro sin región viva en DOM, validación de campos obligatorios y formatos, gestión de foco, confirmación con folio y reinicio) y ejecución simulada de `google-forms/crear_formulario_google.gs` con sus expresiones regulares.

<!-- improvements-20261119:start -->
## Mejoras y verificación funcional

- **2026-11-19:** Incorporación de documentación operativa (`RUNNING.md`), `.gitignore` y suite inicial (`tests/form.test.mjs`).
- **2026-12-05:** Ampliación de `tests/form.test.mjs` (9/9 pruebas aprobadas: accesibilidad, contraste WCAG claro/oscuro, flujo completo de validación/confirmación/tema y simulación del script de Google Forms) y resguardo ante nodo `#anuncio-estado` ausente en `script.js`.
<!-- improvements-20261119:end -->
