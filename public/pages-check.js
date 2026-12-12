(function () {
  var failedSources = [];
  window.addEventListener(
    'error',
    function (event) {
      var target = event && event.target;
      if (target && (target.tagName === 'SCRIPT' || target.tagName === 'LINK')) {
        var src = target.src || target.href;
        if (src) failedSources.push(src);
      }
    },
    true
  );

  window.addEventListener('DOMContentLoaded', function () {
    window.setTimeout(function () {
      var root = document.getElementById('root');
      if (!root || root.childElementCount > 0) return;

      var isUnbuiltSource = Boolean(
        document.querySelector('script[src*="/src/main.tsx"]')
      );

      var wrap = document.createElement('div');
      wrap.style.cssText =
        'min-height:100vh;display:flex;align-items:center;justify-content:center;background:#020617;color:#e2e8f0;font-family:system-ui,-apple-system,sans-serif;padding:24px;';

      var card = document.createElement('div');
      card.style.cssText =
        'max-width:520px;width:100%;border:1px solid #1e293b;background:#0f172a;border-radius:12px;padding:24px;';

      var title = document.createElement('h1');
      title.style.cssText =
        'margin:0 0 10px 0;font-size:17px;font-weight:700;color:#f8fafc;';
      title.textContent = isUnbuiltSource
        ? 'GitHub Pages está sirviendo el código fuente sin compilar'
        : 'No se pudieron cargar los archivos de Gradle Studio';

      var desc = document.createElement('p');
      desc.style.cssText =
        'margin:0 0 12px 0;font-size:13px;line-height:1.55;color:#cbd5e1;';
      desc.textContent = isUnbuiltSource
        ? 'GitHub Pages está apuntando directamente a la rama fuente en lugar del resultado de npm run build (dist/). Activa Settings > Pages > Build and deployment > Source: GitHub Actions en tu repositorio para que se compile y publique automáticamente.'
        : 'Uno o más recursos de la aplicación no pudieron cargarse desde esta ruta.';

      card.appendChild(title);
      card.appendChild(desc);

      if (failedSources.length > 0) {
        var list = document.createElement('pre');
        list.style.cssText =
          'margin:0;padding:10px 12px;border-radius:8px;background:#020617;border:1px solid #1e293b;color:#fda4af;font-size:11px;overflow:auto;white-space:pre-wrap;word-break:break-all;';
        list.textContent = failedSources.join('\n');
        card.appendChild(list);
      }

      wrap.appendChild(card);
      root.appendChild(wrap);
    }, 2200);
  });
})();
