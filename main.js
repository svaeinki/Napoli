const { app, BrowserWindow } = require('electron');
const DBService = require('./src/db-service');
const { DiagnosticsLogger } = require('./src/diagnostics');
const estadoApp = require('./src/proceso-principal/estado');
const { USER_DATA_PATH, DB_PATH, BACKUPS_PATH } = require('./src/proceso-principal/rutas');
const { logDiag, withTimeout } = require('./src/proceso-principal/utilidades');
const { createWindow } = require('./src/proceso-principal/ventana');
const { cargarSesionDropboxGuardada } = require('./src/proceso-principal/sesion-dropbox');
const { crearBackupAutomatico } = require('./src/proceso-principal/respaldos');
const { registrarHandlersIpc } = require('./src/proceso-principal/ipc');

let workerRetryTimer = null;
let workerRetryCount = 0;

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

let backupAlCerrarRealizado = false;
let cierreForzadoTrasBackup = false;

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

registrarHandlersIpc();

console.log('✅ Napoli - Reparadora de Calzado iniciada');
console.log('📂 Base de datos:', DB_PATH);
console.log('💾 Backups:', BACKUPS_PATH);
