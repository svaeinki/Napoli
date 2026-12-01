// Ciclo de vida de la app (Electron): al estar lista inicia el registro de diagnóstico, el
// servicio de base de datos (worker thread con respaldo a modo legacy, src/db-service.js) y la
// sesión de Dropbox, abre la ventana y programa el respaldo automático cada 24 horas.
// Si la base quedó en modo legacy, reintenta pasar a worker cada 30 s (hasta 10 veces).
// Al cerrar, hace un respaldo (con límite de 15 s) y cierra la base antes de salir.
// Lo llama main.js. Depende de electron (app, BrowserWindow), src/db-service.js,
// src/diagnostics.js, rutas.js, estado.js, utilidades.js, ventana.js, sesion-dropbox.js y respaldos.js.
const { app, BrowserWindow } = require('electron');
const DBService = require('../db-service');
const { DiagnosticsLogger } = require('../diagnostics');
const estadoApp = require('./estado');
const { USER_DATA_PATH, DB_PATH } = require('./rutas');
const { logDiag, withTimeout } = require('./utilidades');
const { createWindow } = require('./ventana');
const { cargarSesionDropboxGuardada } = require('./sesion-dropbox');
const { crearBackupAutomatico } = require('./respaldos');

let workerRetryTimer = null;
let workerRetryCount = 0;
let backupAlCerrarRealizado = false;
let cierreForzadoTrasBackup = false;

const BACKUP_CLOSE_TIMEOUT_MS = 15000;
const DB_WORKER_RETRY_INTERVAL_MS = 30000;
const DB_WORKER_MAX_RETRIES = 10;

function iniciarReintentoWorkerDb() {
    if (workerRetryTimer) {
        clearInterval(workerRetryTimer);
        workerRetryTimer = null;
    }
    workerRetryCount = 0;

    workerRetryTimer = setInterval(() => {
        if (!estadoApp.dbService || estadoApp.restauracionEnCurso) {
            return;
        }
        if (estadoApp.dbService.getMode() === 'worker') {
            clearInterval(workerRetryTimer);
            workerRetryTimer = null;
            workerRetryCount = 0;
            return;
        }
        if (workerRetryCount >= DB_WORKER_MAX_RETRIES) {
            logDiag('db:worker_retry', { success: false, error: `Límite de reintentos alcanzado (${DB_WORKER_MAX_RETRIES}), permaneciendo en modo legacy` });
            clearInterval(workerRetryTimer);
            workerRetryTimer = null;
            return;
        }

        workerRetryCount += 1;
        void estadoApp.dbService.tryPromoteToWorker()
            .then((resultado) => {
                if (resultado && resultado.success && resultado.changed) {
                    workerRetryCount = 0;
                    logDiag('db:worker_retry', { success: true, mode: estadoApp.dbService.getMode() });
                }
            })
            .catch((error) => {
                logDiag('db:worker_retry', { success: false, error: error.message, intento: workerRetryCount });
            });
    }, DB_WORKER_RETRY_INTERVAL_MS);
}

// Registra los eventos de la app: al estar lista, al cerrar todas las ventanas y antes de salir.
function registrarCicloDeVida() {
    app.whenReady().then(async () => {
        estadoApp.diagnostics = new DiagnosticsLogger({ userDataPath: USER_DATA_PATH, enabled: true });
        estadoApp.diagnostics.init();
        estadoApp.diagnostics.startEventLoopMonitor({ intervalMs: 250, thresholdMs: 120 });

        // Inicializar servicio de base de datos (worker con fallback legacy)
        try {
            estadoApp.dbService = new DBService({ dbPath: DB_PATH, diagnostics: estadoApp.diagnostics });
            const initResult = await estadoApp.dbService.init();
            if (initResult.warning) {
                console.error(`DB init warning: ${initResult.warning}`);
            }
            iniciarReintentoWorkerDb();
        } catch (error) {
            console.error('❌ Error crítico inicializando servicio de base de datos:', error);
            app.quit();
            return;
        }

        // Inicializar Dropbox si está configurado
        cargarSesionDropboxGuardada();

        createWindow();

        app.on('activate', () => {
            if (BrowserWindow.getAllWindows().length === 0) {
                createWindow();
            }
        });

        // Backup automático cada 24 horas
        setInterval(() => {
            crearBackupAutomatico().catch((error) => {
                console.error('Error en backup automático programado:', error);
            });
        }, 24 * 60 * 60 * 1000);
    });

    app.on('window-all-closed', () => {
        if (process.platform !== 'darwin') {
            app.quit();
        }
    });

    app.on('before-quit', (event) => {
        if (cierreForzadoTrasBackup) {
            return;
        }

        if (!backupAlCerrarRealizado) {
            event.preventDefault();
            backupAlCerrarRealizado = true;

            withTimeout(
                crearBackupAutomatico(),
                BACKUP_CLOSE_TIMEOUT_MS,
                'Timeout creando backup al cerrar'
            )
                .catch((error) => {
                    console.error('Error creando backup al cerrar:', error);
                })
                .finally(() => {
                    Promise.resolve()
                        .then(async () => {
                            if (workerRetryTimer) {
                                clearInterval(workerRetryTimer);
                                workerRetryTimer = null;
                            }
                            if (estadoApp.diagnostics) {
                                estadoApp.diagnostics.stopEventLoopMonitor();
                            }
                            if (estadoApp.dbService) {
                                await estadoApp.dbService.closeAll();
                                estadoApp.dbService = null;
                            }
                        })
                        .catch((closeError) => {
                            console.error('Error cerrando servicio DB al salir:', closeError);
                        })
                        .finally(() => {
                            cierreForzadoTrasBackup = true;
                            app.quit();
                        });
                });
        }
    });
}

module.exports = { registrarCicloDeVida };
