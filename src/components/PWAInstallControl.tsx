import React, { useState } from 'react';
import {
  Download,
  ExternalLink,
  Laptop,
  Smartphone,
  WifiOff,
  X,
} from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallControl: React.FC<{
  compact?: boolean;
  onOpenKotlinKmp?: () => void;
  onDownloadKotlinKmpZip?: () => void;
}> = ({ compact = false, onOpenKotlinKmp, onDownloadKotlinKmpZip }) => {
  const { isInstallable, isInstalled, platform, isInIframe, install } =
    usePWAInstall();
  const [guideOpen, setGuideOpen] = useState(false);

  if (isInstalled && !onOpenKotlinKmp && !onDownloadKotlinKmpZip) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      const accepted = await install();
      if (accepted) return;
    }
    setGuideOpen(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        title="Instalar Gradle Studio en PC o Android"
        className={`inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 ${
          compact
            ? 'min-h-[40px] px-2.5 py-1.5 text-xs font-medium'
            : 'px-3 py-1.5 text-xs font-medium'
        }`}
      >
        <Download className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
        <span className={compact ? 'hidden sm:inline' : ''}>
          Instalar app
        </span>
      </button>

      {guideOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-title"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs p-0 sm:p-4"
        >
          <div className="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2
                  id="pwa-install-title"
                  className="text-base font-semibold text-slate-900 dark:text-slate-100"
                >
                  Instalar Gradle Studio en PC o móvil
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                  Funciona como aplicación independiente con soporte sin conexión.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setGuideOpen(false)}
                aria-label="Cerrar guía de instalación"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            {isInIframe && (
              <div className="p-3.5 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs text-emerald-900 dark:text-emerald-200 space-y-2">
                <p className="leading-5">
                  Estás viendo la app dentro de una vista previa embebida. Ábrela en una pestaña independiente para activar el botón directo de instalación en Chrome/Edge/Android:
                </p>
                <a
                  href={window.location.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 text-white font-medium hover:bg-emerald-700 transition-colors"
                >
                  Abrir en pestaña propia
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              </div>
            )}

            <div className="space-y-3 text-xs text-slate-700 dark:text-slate-300">
              <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 space-y-1.5">
                <div className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Laptop className="w-4 h-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  PC (Windows / macOS / Linux)
                  {platform === 'desktop' && (
                    <span className="text-[11px] font-normal text-emerald-700 dark:text-emerald-400">
                      · Tu dispositivo
                    </span>
                  )}
                </div>
                <p className="leading-5">
                  En Chrome o Edge, haz clic en el ícono de instalar en la barra de direcciones (o menú ⋮ &gt; <strong>Guardar y compartir &gt; Instalar Gradle Studio</strong>).
                </p>
              </div>

              <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 space-y-1.5">
                <div className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Smartphone className="w-4 h-4 text-sky-600 dark:text-sky-400" aria-hidden="true" />
                  Android (Chrome / Edge)
                  {platform === 'android' && (
                    <span className="text-[11px] font-normal text-emerald-700 dark:text-emerald-400">
                      · Tu dispositivo
                    </span>
                  )}
                </div>
                <p className="leading-5">
                  Abre el menú ⋮ del navegador en Android y pulsa <strong>Instalar aplicación</strong> o <strong>Añadir a la pantalla de inicio</strong>.
                </p>
              </div>

              {platform === 'ios' && (
                <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 space-y-1.5">
                  <div className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                    <Smartphone className="w-4 h-4 text-slate-600 dark:text-slate-300" aria-hidden="true" />
                    iPhone / iPad (Safari) · Tu dispositivo
                  </div>
                  <p className="leading-5">
                    Pulsa <strong>Compartir</strong> en la barra inferior de Safari y elige <strong>Añadir a pantalla de inicio</strong>.
                  </p>
                </div>
              )}
            </div>

            {isInstallable && !isInstalled && (
              <button
                type="button"
                onClick={() => void install().then((ok) => ok && setGuideOpen(false))}
                className="w-full min-h-[44px] rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 transition-colors"
              >
                Instalar ahora (PWA)
              </button>
            )}

            {(onOpenKotlinKmp || onDownloadKotlinKmpZip) && (
              <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 space-y-2.5 text-xs">
                <div>
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    Versión nativa en Kotlin Multiplatform (Móvil + PC)
                  </div>
                  <p className="text-slate-600 dark:text-slate-400 mt-0.5 leading-5">
                    Compila esta app en Kotlin + Jetpack Compose para generar instalador Android (.apk) y escritorio (.deb, .msi, .dmg, .jar).
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {onOpenKotlinKmp && (
                    <button
                      type="button"
                      onClick={() => {
                        onOpenKotlinKmp();
                        setGuideOpen(false);
                      }}
                      className="flex-1 min-w-[140px] py-2 px-3 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 font-semibold hover:opacity-90 transition-opacity"
                    >
                      Abrir proyecto Kotlin
                    </button>
                  )}
                  {onDownloadKotlinKmpZip && (
                    <button
                      type="button"
                      onClick={() => {
                        onDownloadKotlinKmpZip();
                        setGuideOpen(false);
                      }}
                      className="flex-1 min-w-[140px] py-2 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100 font-medium hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                    >
                      Descargar ZIP Kotlin + CI
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-16 lg:bottom-4 left-4 z-50 inline-flex items-center gap-2 rounded-lg bg-amber-600 px-3 py-2 text-xs font-medium text-white shadow-lg"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>Sin conexión · Usando recursos en caché</span>
    </div>
  );
};
