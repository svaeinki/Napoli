const { app, BrowserWindow, ipcMain, shell, safeStorage, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const DBService = require('./src/db-service');
const DropboxManager = require('./src/dropbox');
const { iniciarAutorizacionPKCE, completarAutorizacionPKCE } = DropboxManager;
const { DiagnosticsLogger } = require('./src/diagnostics');
const { formatearFechaChileParaExport } = require('./src/chile-date');
const estadoApp = require('./src/proceso-principal/estado');
const { USER_DATA_PATH, DB_PATH, BACKUPS_PATH } = require('./src/proceso-principal/rutas');
const {
    logDiag,
    medirOperacionDb,
    timestampIsoSeguro,
    LIMITE_STRING_CAMPO,
    LIMITE_OBSERVACIONES,
    sanitizarArticuloInput,
    respuestaBloqueoRestoreEscritura,
    payloadErrorOperacion,
    withTimeout
} = require('./src/proceso-principal/utilidades');
const {
    WARNING_TOKEN_NO_CIFRADO,
    INSECURE_STORAGE_RESPONSE_CODE,
    OP_DECISION_DROPBOX_TOKEN_SIN_CIFRADO,
    registrarDecisionOperativa,
    cargarConfiguracion,
    guardarConfiguracion,
    cifrarToken,
    sanitizarConfigImpresora
} = require('./src/proceso-principal/configuracion');
const { createWindow, abrirUrlExternaPermitida } = require('./src/proceso-principal/ventana');
const { cargarSesionDropboxGuardada } = require('./src/proceso-principal/sesion-dropbox');
const {
    registrarEstadoBackups,
    obtenerEstadoBackups,
    crearBackupAutomatico,
    crearBackupManual,
    subirBackupDropboxInmediato
} = require('./src/proceso-principal/respaldos');
const {
    validarBackupDBInterno,
    construirLogValidacion,
    restaurarBackupDB,
    esRutaPermitidaParaBackup,
    registrarRutaAprobadaPorDialogo
} = require('./src/proceso-principal/restauracion');

let workerRetryTimer = null;
let workerRetryCount = 0;

const BACKUP_CLOSE_TIMEOUT_MS = 15000;
const DB_WORKER_RETRY_INTERVAL_MS = 30000;
const DB_WORKER_MAX_RETRIES = 10;

function obtenerRuntimeInfo() {
    return {
        success: true,
        dbMode: estadoApp.dbService ? estadoApp.dbService.getMode() : 'unavailable',
        dbWarning: estadoApp.dbService ? estadoApp.dbService.getWarning() : 'Base de datos no inicializada'
    };
}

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

// ============================================
// HANDLERS IPC - DIAGNÓSTICO / RUNTIME
// ============================================

ipcMain.handle('diag:event', async (_event, payload = {}) => {
    const safePayload = payload && typeof payload === 'object' ? payload : { value: payload };
    logDiag('renderer:event', safePayload);
    return { success: true };
});

ipcMain.handle('app:runtimeInfo', async () => {
    return obtenerRuntimeInfo();
});

// ============================================
// HANDLERS IPC - BASE DE DATOS
// ============================================

ipcMain.handle('db:insertar', async (_event, articulo) => {
    const bloqueo = respuestaBloqueoRestoreEscritura();
    if (bloqueo) return bloqueo;
    if (!estadoApp.dbService) return { success: false, error: 'Base de datos no inicializada' };
    const validacion = sanitizarArticuloInput(articulo);
    if (!validacion.valid) return { success: false, error: validacion.error };
    try {
        return await medirOperacionDb('db:insertar', () => estadoApp.dbService.insertar(articulo));
    } catch (error) {
        return payloadErrorOperacion(error);
    }
});

ipcMain.handle('db:obtenerTodos', async () => {
    const bloqueo = respuestaBloqueoRestoreEscritura();
    if (bloqueo) return bloqueo;
    if (!estadoApp.dbService) return { success: false, error: 'Base de datos no inicializada' };
    try {
        return await medirOperacionDb('db:obtenerTodos', () => estadoApp.dbService.obtenerTodos());
    } catch (error) {
        return payloadErrorOperacion(error);
    }
});

ipcMain.handle('db:obtenerPorId', async (_event, id) => {
    const bloqueo = respuestaBloqueoRestoreEscritura();
    if (bloqueo) return bloqueo;
    if (!estadoApp.dbService) return { success: false, error: 'Base de datos no inicializada' };
    try {
        return await medirOperacionDb('db:obtenerPorId', () => estadoApp.dbService.obtenerPorId(id));
    } catch (error) {
        return payloadErrorOperacion(error);
    }
});

ipcMain.handle('db:actualizarEstado', async (_event, id, nuevoEstado) => {
    const bloqueo = respuestaBloqueoRestoreEscritura();
    if (bloqueo) return bloqueo;
    if (!estadoApp.dbService) return { success: false, error: 'Base de datos no inicializada' };
    try {
        return await medirOperacionDb('db:actualizarEstado', () => estadoApp.dbService.actualizarEstado(id, nuevoEstado));
    } catch (error) {
        return payloadErrorOperacion(error);
    }
});

ipcMain.handle('db:eliminar', async (_event, id) => {
    const bloqueo = respuestaBloqueoRestoreEscritura();
    if (bloqueo) return bloqueo;
    if (!estadoApp.dbService) return { success: false, error: 'Base de datos no inicializada' };
    try {
        return await medirOperacionDb('db:eliminar', () => estadoApp.dbService.eliminar(id));
    } catch (error) {
        return payloadErrorOperacion(error);
    }
});

ipcMain.handle('db:buscar', async (_event, termino) => {
    const bloqueo = respuestaBloqueoRestoreEscritura();
    if (bloqueo) return bloqueo;
    if (!estadoApp.dbService) return { success: false, error: 'Base de datos no inicializada' };
    try {
        return await medirOperacionDb('db:buscar', () => estadoApp.dbService.buscar(termino));
    } catch (error) {
        return payloadErrorOperacion(error);
    }
});

ipcMain.handle('db:obtenerEstadisticas', async () => {
    const bloqueo = respuestaBloqueoRestoreEscritura();
    if (bloqueo) return bloqueo;
    if (!estadoApp.dbService) return { success: false, error: 'Base de datos no inicializada' };
    try {
        return await medirOperacionDb('db:obtenerEstadisticas', () => estadoApp.dbService.obtenerEstadisticas());
    } catch (error) {
        return payloadErrorOperacion(error);
    }
});

ipcMain.handle('db:migrarDesdeLocalStorage', async (_event, datosJSON) => {
    const bloqueo = respuestaBloqueoRestoreEscritura();
    if (bloqueo) return bloqueo;
    if (!estadoApp.dbService) return { success: false, error: 'Base de datos no inicializada' };
    try {
        return await medirOperacionDb('db:migrarDesdeLocalStorage', () => estadoApp.dbService.migrarDesdeLocalStorage(datosJSON));
    } catch (error) {
        return payloadErrorOperacion(error);
    }
});

// ============================================
// HANDLERS IPC - PAGOS Y ABONOS
// ============================================

ipcMain.handle('pago:registrarAbono', async (_event, articuloId, monto, metodoPago, observaciones) => {
    const bloqueo = respuestaBloqueoRestoreEscritura();
    if (bloqueo) return bloqueo;
    if (!estadoApp.dbService) return { success: false, error: 'Base de datos no inicializada' };
    if (typeof metodoPago === 'string' && metodoPago.length > LIMITE_STRING_CAMPO) {
        return { success: false, error: `Método de pago excede el límite de ${LIMITE_STRING_CAMPO} caracteres` };
    }
    if (typeof observaciones === 'string' && observaciones.length > LIMITE_OBSERVACIONES) {
        return { success: false, error: `Observaciones exceden el límite de ${LIMITE_OBSERVACIONES} caracteres` };
    }
    try {
        return await medirOperacionDb('pago:registrarAbono', () =>
            estadoApp.dbService.registrarAbono(articuloId, monto, metodoPago, observaciones)
        );
    } catch (error) {
        return payloadErrorOperacion(error);
    }
});

ipcMain.handle('pago:obtenerAbonos', async (_event, articuloId) => {
    const bloqueo = respuestaBloqueoRestoreEscritura();
    if (bloqueo) return bloqueo;
    if (!estadoApp.dbService) return { success: false, error: 'Base de datos no inicializada' };
    try {
        return await medirOperacionDb('pago:obtenerAbonos', () => estadoApp.dbService.obtenerAbonosArticulo(articuloId));
    } catch (error) {
        return payloadErrorOperacion(error);
    }
});

ipcMain.handle('pago:actualizarValor', async (_event, articuloId, nuevoValor) => {
    const bloqueo = respuestaBloqueoRestoreEscritura();
    if (bloqueo) return bloqueo;
    if (!estadoApp.dbService) return { success: false, error: 'Base de datos no inicializada' };
    try {
        return await medirOperacionDb('pago:actualizarValor', () =>
            estadoApp.dbService.actualizarValorTotal(articuloId, nuevoValor)
        );
    } catch (error) {
        return payloadErrorOperacion(error);
    }
});

// ============================================
// HANDLERS IPC - BACKUPS
// ============================================

ipcMain.handle('backup:crear', async () => {
    try {
        return await crearBackupManual();
    } catch (error) {
        return payloadErrorOperacion(error);
    }
});

ipcMain.handle('backup:exportarJSON', async () => {
    try {
        return await exportarJSON();
    } catch (error) {
        return payloadErrorOperacion(error);
    }
});

ipcMain.handle('backup:exportarExcel', async () => {
    try {
        return await exportarExcel();
    } catch (error) {
        return payloadErrorOperacion(error);
    }
});

ipcMain.handle('backup:abrirCarpeta', async () => {
    const resultado = await shell.openPath(BACKUPS_PATH);
    if (resultado) {
        return { success: false, error: resultado };
    }
    return { success: true };
});

ipcMain.handle('backup:seleccionarArchivoDB', async () => {
    try {
        const targetWindow = estadoApp.mainWindow && !estadoApp.mainWindow.isDestroyed() ? estadoApp.mainWindow : undefined;
        const result = await dialog.showOpenDialog(targetWindow, {
            title: 'Seleccionar backup de base de datos',
            defaultPath: BACKUPS_PATH,
            properties: ['openFile'],
            filters: [{ name: 'Base de datos SQLite', extensions: ['db'] }]
        });

        if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
            return { success: true, canceled: true };
        }

        registrarRutaAprobadaPorDialogo(result.filePaths[0]);
        return { success: true, canceled: false, path: result.filePaths[0] };
    } catch (error) {
        return { success: false, canceled: true, error: error.message };
    }
});

ipcMain.handle('backup:validarDB', async (_event, rutaArchivo) => {
    if (!esRutaPermitidaParaBackup(rutaArchivo)) {
        return { success: false, valid: false, error: 'Ruta no autorizada. Seleccione un archivo desde el selector de backups.' };
    }
    const resultado = validarBackupDBInterno(rutaArchivo);
    registrarEstadoBackups({ lastValidation: construirLogValidacion(resultado, 'manual') });
    return resultado;
});

ipcMain.handle('backup:restaurarDB', async (_event, rutaBackup) => {
    if (!esRutaPermitidaParaBackup(rutaBackup)) {
        return { success: false, restoredPath: null, rollbackUsed: false, error: 'Ruta no autorizada. Seleccione un archivo desde el selector de backups.' };
    }
    return await restaurarBackupDB(rutaBackup);
});

ipcMain.handle('backup:estado', async () => {
    try {
        return obtenerEstadoBackups();
    } catch (error) {
        return payloadErrorOperacion(error);
    }
});

async function exportarJSON() {
    try {
        const bloqueo = respuestaBloqueoRestoreEscritura();
        if (bloqueo) return bloqueo;

        if (!estadoApp.dbService) {
            throw new Error('Base de datos no inicializada');
        }

        const timestamp = timestampIsoSeguro();
        const jsonPath = path.join(BACKUPS_PATH, `napoli_export_${timestamp}.json`);

        const datos = await medirOperacionDb('backup:exportarJSON:obtenerTodos', () => estadoApp.dbService.obtenerTodos());
        fs.writeFileSync(jsonPath, JSON.stringify(datos, null, 2));

        console.log('✅ JSON exportado:', jsonPath);

        // Subir a Dropbox si está configurado
        if (estadoApp.dropboxManager && estadoApp.dropboxManager.estaConfigurado()) {
            try {
                await estadoApp.dropboxManager.subirBackupJSON(jsonPath);
            } catch (error) {
                console.error('JSON exportado localmente, pero falló subida a Dropbox:', error.message);
            }
        }

        return { success: true, filename: path.basename(jsonPath) };
    } catch (error) {
        console.error('Error exportando JSON:', error);
        return { success: false, error: error.message };
    }
}

async function exportarExcel() {
    try {
        const bloqueo = respuestaBloqueoRestoreEscritura();
        if (bloqueo) return bloqueo;

        if (!estadoApp.dbService) {
            throw new Error('Base de datos no inicializada');
        }

        const xl = require('excel4node');
        const timestamp = timestampIsoSeguro();
        const excelPath = path.join(BACKUPS_PATH, `napoli_inventario_${timestamp}.xlsx`);

        const workbook = new xl.Workbook();
        const worksheet = workbook.addWorksheet('Inventario Napoli');
        const toText = (value) => (value === null || value === undefined ? '' : String(value));
        const toNumber = (value) => {
            const parsed = Number(value);
            return Number.isFinite(parsed) ? parsed : 0;
        };

        // Configurar columnas
        const columns = [
            { header: 'ID', width: 8 },
            { header: 'RUT', width: 15 },
            { header: 'Cliente', width: 25 },
            { header: 'Teléfono', width: 15 },
            { header: 'Tipo Servicio', width: 20 },
            { header: 'Descripción', width: 40 },
            { header: 'Ubicación (opcional)', width: 20 },
            { header: 'Fecha Ingreso', width: 18 },
            { header: 'Estado', width: 12 },
            { header: 'Fecha Entrega', width: 18 },
            { header: 'Valor Total', width: 14 },
            { header: 'Total Abonado', width: 14 },
            { header: 'Saldo Pendiente', width: 16 },
            { header: 'Estado Pago', width: 12 },
            { header: 'Observaciones', width: 30 }
        ];
        columns.forEach((column, index) => {
            worksheet.column(index + 1).setWidth(column.width);
        });

        const headerStyle = workbook.createStyle({
            font: {
                bold: true,
                color: '#FFFFFF'
            },
            fill: {
                type: 'pattern',
                patternType: 'solid',
                fgColor: '#667EEA'
            },
            alignment: {
                horizontal: 'center',
                vertical: 'center',
                wrapText: true
            }
        });
        const moneyStyle = workbook.createStyle({
            numberFormat: '$#,##0'
        });
        const centeredStyle = workbook.createStyle({
            alignment: {
                horizontal: 'center',
                vertical: 'center'
            }
        });
        const wrappedStyle = workbook.createStyle({
            alignment: {
                vertical: 'center',
                wrapText: true
            }
        });

        columns.forEach((column, index) => {
            worksheet.cell(1, index + 1).string(column.header).style(headerStyle);
        });

        // Obtener datos
        const datos = await medirOperacionDb('backup:exportarExcel:obtenerTodos', () => estadoApp.dbService.obtenerTodos());

        // Agregar filas
        datos.forEach((articulo, index) => {
            const row = index + 2;
            const fechaIngresoTexto = formatearFechaChileParaExport(articulo.fechaIngreso);
            const fechaEntregaTexto = formatearFechaChileParaExport(articulo.fechaEntrega);
            worksheet.cell(row, 1).number(toNumber(articulo.id)).style(centeredStyle);
            worksheet.cell(row, 2).string(toText(articulo.rut));
            worksheet.cell(row, 3).string(toText(articulo.nombreCliente)).style(wrappedStyle);
            worksheet.cell(row, 4).string(toText(articulo.telefono));
            worksheet.cell(row, 5).string(toText(articulo.tipoArticulo)).style(wrappedStyle);
            worksheet.cell(row, 6).string(toText(articulo.descripcion)).style(wrappedStyle);
            worksheet.cell(row, 7).string(toText(articulo.numeroBodega));
            worksheet.cell(row, 8).string(toText(fechaIngresoTexto));
            worksheet.cell(row, 9).string(toText(articulo.estado)).style(centeredStyle);
            worksheet.cell(row, 10).string(toText(fechaEntregaTexto));
            worksheet.cell(row, 11).number(toNumber(articulo.valorTotal)).style(moneyStyle);
            worksheet.cell(row, 12).number(toNumber(articulo.totalAbonado)).style(moneyStyle);
            worksheet.cell(row, 13).number(toNumber(articulo.saldoPendiente)).style(moneyStyle);
            worksheet.cell(row, 14).string(toText(articulo.estadoPago || 'Sin pago')).style(centeredStyle);
            worksheet.cell(row, 15).string(toText(articulo.observaciones)).style(wrappedStyle);
        });

        // Guardar archivo
        await new Promise((resolve, reject) => {
            workbook.write(excelPath, (error) => {
                if (error) {
                    reject(error);
                    return;
                }
                resolve();
            });
        });
        console.log('✅ Excel exportado:', excelPath);

        // Subir a Dropbox si está configurado
        if (estadoApp.dropboxManager && estadoApp.dropboxManager.estaConfigurado()) {
            const subida = await estadoApp.dropboxManager.subirArchivo(excelPath, `/NapoliReparadora/Exports/${path.basename(excelPath)}`);
            if (!subida.success) {
                return {
                    success: true,
                    filename: path.basename(excelPath),
                    path: excelPath,
                    warning: `Excel exportado localmente, pero falló subida a Dropbox: ${subida.error}`
                };
            }
        }

        return { success: true, filename: path.basename(excelPath), path: excelPath };
    } catch (error) {
        console.error('Error exportando Excel:', error);
        return { success: false, error: error.message };
    }
}

// ============================================
// HANDLERS IPC - DROPBOX
// ============================================

const APP_KEY_DROPBOX_REGEX = /^[a-z0-9]{8,32}$/i;
let autorizacionDropboxPendiente = null;

// Paso 1: genera la URL de autorización (PKCE) y la abre en el navegador.
ipcMain.handle('dropbox:iniciarAutorizacion', async (_event, appKey) => {
    try {
        const appKeyLimpia = typeof appKey === 'string' ? appKey.trim() : '';
        if (!APP_KEY_DROPBOX_REGEX.test(appKeyLimpia)) {
            return { success: false, error: 'App key de Dropbox inválida (cópiela desde Settings de su app en la App Console)' };
        }

        autorizacionDropboxPendiente = await iniciarAutorizacionPKCE(appKeyLimpia);
        const abierta = abrirUrlExternaPermitida(autorizacionDropboxPendiente.url);
        return { success: true, url: autorizacionDropboxPendiente.url, abierta };
    } catch (error) {
        autorizacionDropboxPendiente = null;
        return payloadErrorOperacion(error);
    }
});

// Paso 2: canjea el código que muestra Dropbox por un refresh token y lo guarda cifrado.
ipcMain.handle('dropbox:completarAutorizacion', async (_event, codigo) => {
    try {
        const codigoLimpio = typeof codigo === 'string' ? codigo.trim() : '';
        if (!codigoLimpio || codigoLimpio.length > 512) {
            return { success: false, error: 'Código de autorización inválido' };
        }

        const credenciales = await completarAutorizacionPKCE(autorizacionDropboxPendiente, codigoLimpio);
        const candidato = new DropboxManager(credenciales);
        const verificacion = await candidato.verificarConexion();
        if (!verificacion.success) {
            return { success: false, error: verificacion.error };
        }

        autorizacionDropboxPendiente = null;
        estadoApp.dropboxManager = candidato;

        const config = cargarConfiguracion();
        config.dropboxAuth = {
            appKey: credenciales.appKey,
            refreshToken: cifrarToken(credenciales.refreshToken)
        };
        delete config.dropboxToken;
        guardarConfiguracion(config);

        const warning = safeStorage.isEncryptionAvailable() ? null : WARNING_TOKEN_NO_CIFRADO;
        if (warning) {
            registrarDecisionOperativa({
                code: OP_DECISION_DROPBOX_TOKEN_SIN_CIFRADO,
                context: 'dropbox:completarAutorizacion',
                note: 'Refresh token de Dropbox guardado sin cifrado local por limitación del sistema.'
            }, config);
        }

        const response = {
            success: true,
            usuario: verificacion.usuario,
            warning,
            insecureStorage: Boolean(warning)
        };
        if (warning) {
            response.code = INSECURE_STORAGE_RESPONSE_CODE;
        }
        return response;
    } catch (error) {
        return payloadErrorOperacion(error);
    }
});

ipcMain.handle('dropbox:verificar', async () => {
    if (!estadoApp.dropboxManager || !estadoApp.dropboxManager.estaConfigurado()) {
        return { success: false, error: 'Dropbox no configurado' };
    }
    try {
        const resultado = await estadoApp.dropboxManager.verificarConexion();
        // El token antiguo deja de funcionar al expirar: avisar que hay que reconectar con el flujo nuevo.
        return { ...resultado, tokenHeredado: Boolean(estadoApp.dropboxManager.usaTokenHeredado) };
    } catch (error) {
        return payloadErrorOperacion(error);
    }
});

ipcMain.handle('dropbox:estaConfigurado', async () => {
    return estadoApp.dropboxManager && estadoApp.dropboxManager.estaConfigurado();
});

ipcMain.handle('dropbox:desconectar', async () => {
    try {
        estadoApp.dropboxManager = null;
        autorizacionDropboxPendiente = null;
        const config = cargarConfiguracion();
        delete config.dropboxToken;
        delete config.dropboxAuth;
        guardarConfiguracion(config);
        return { success: true };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('dropbox:listarBackups', async () => {
    if (!estadoApp.dropboxManager || !estadoApp.dropboxManager.estaConfigurado()) {
        return { success: false, error: 'Dropbox no configurado' };
    }
    try {
        return await estadoApp.dropboxManager.listarBackups();
    } catch (error) {
        return payloadErrorOperacion(error);
    }
});

ipcMain.handle('dropbox:subirBackupAhora', async () => {
    try {
        return await subirBackupDropboxInmediato();
    } catch (error) {
        return payloadErrorOperacion(error);
    }
});

// ============================================
// HANDLERS IPC - CONFIGURACIÓN
// ============================================

ipcMain.handle('config:obtener', async () => {
    const config = cargarConfiguracion();
    return {
        printer: sanitizarConfigImpresora(config.printer || {})
    };
});

ipcMain.handle('config:guardar', async (_event, nuevaConfig) => {
    try {
        const config = cargarConfiguracion();

        if (nuevaConfig && typeof nuevaConfig === 'object' && nuevaConfig.printer) {
            const printerActual = config.printer || {};
            const printerSanitizado = sanitizarConfigImpresora(nuevaConfig.printer);
            config.printer = { ...printerActual, ...printerSanitizado };
        }

        guardarConfiguracion(config);
        return { success: true };
    } catch (error) {
        console.error('Error guardando configuración:', error);
        return { success: false, error: error.message };
    }
});

// ============================================
// HANDLER IPC - IMPRESIÓN
// ============================================

ipcMain.handle('imprimir', async (_event, opciones = {}) => {
    if (!estadoApp.mainWindow) {
        return { success: false, error: 'Ventana principal no disponible' };
    }

    try {
        const config = cargarConfiguracion();
        const printerConfig = sanitizarConfigImpresora(config.printer || {});
        const widthsPermitidos = new Set(['58mm', '80mm']);
        const widthSolicitado = typeof opciones.width === 'string'
            ? opciones.width.trim()
            : '';
        const widthFinal = widthsPermitidos.has(widthSolicitado)
            ? widthSolicitado
            : printerConfig.width;
        const printOptions = {
            silent: false,
            printBackground: false,
            margins: { marginType: 'none' }
        };

        await new Promise((resolve, reject) => {
            estadoApp.mainWindow.webContents.print(
                printOptions,
                (success, failureReason) => {
                    if (success) {
                        resolve();
                        return;
                    }
                    reject(new Error(failureReason || `No se pudo imprimir ticket ${widthFinal}`));
                }
            );
        });

        return { success: true };
    } catch (error) {
        console.error('Error imprimiendo ticket:', error);
        return { success: false, error: error.message || 'Error de impresión' };
    }
});

console.log('✅ Napoli - Reparadora de Calzado iniciada');
console.log('📂 Base de datos:', DB_PATH);
console.log('💾 Backups:', BACKUPS_PATH);
