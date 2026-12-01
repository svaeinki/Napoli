// Handlers IPC de diagnóstico y runtime (diag:event, app:runtimeInfo): reciben eventos de diagnóstico
// del renderer y le informan en qué modo corre la base (worker o legacy).
// Lo registra ipc/index.js; el renderer los llama vía window.electronAPI (src/preload.js).
// Depende de estado.js y utilidades.js.
const { ipcMain } = require('electron');
const estadoApp = require('../estado');
const { logDiag } = require('../utilidades');

function obtenerRuntimeInfo() {
    return {
        success: true,
        dbMode: estadoApp.dbService ? estadoApp.dbService.getMode() : 'unavailable',
        dbWarning: estadoApp.dbService ? estadoApp.dbService.getWarning() : 'Base de datos no inicializada'
    };
}

function registrar() {
    ipcMain.handle('diag:event', async (_event, payload = {}) => {
        const safePayload = payload && typeof payload === 'object' ? payload : { value: payload };
        logDiag('renderer:event', safePayload);
        return { success: true };
    });

    ipcMain.handle('app:runtimeInfo', async () => {
        return obtenerRuntimeInfo();
    });
}

module.exports = { registrar };
