// Handlers IPC de artículos (db:*): insertar, listar, buscar, cambiar estado, eliminar,
// estadísticas y migración desde localStorage. Cada uno bloquea si hay una restauración en curso,
// valida la entrada y llama a estadoApp.dbService (worker o legacy), que llega a src/database.js.
// Lo registra ipc/index.js; el renderer los llama vía window.electronAPI (src/preload.js).
// Depende de estado.js y utilidades.js.
const { ipcMain } = require('electron');
const estadoApp = require('../estado');
const {
    medirOperacionDb,
    sanitizarArticuloInput,
    respuestaBloqueoRestoreEscritura,
    payloadErrorOperacion
} = require('../utilidades');

function registrar() {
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
}

module.exports = { registrar };
