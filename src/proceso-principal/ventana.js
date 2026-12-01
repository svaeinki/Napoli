// Ventana principal de la app: la crea con el preload (src/preload.js) y aislamiento de contexto,
// carga src/index.html y bloquea la navegación externa salvo las URLs permitidas
// (src/navigation-security.js: solo dropbox.com), que se abren en el navegador del sistema.
// Lo usan ciclo-vida.js (crear la ventana) y el handler IPC de Dropbox (abrir la autorización).
// Depende de electron (BrowserWindow, shell), rutas.js, estado.js y src/navigation-security.js.
const { BrowserWindow, shell } = require('electron');
const path = require('path');
const { esUrlExternaPermitida, esFileUrl } = require('../navigation-security');
const { RAIZ_APP } = require('./rutas');
const estadoApp = require('./estado');

function abrirUrlExternaPermitida(url) {
    if (!esUrlExternaPermitida(url)) {
        console.error(`Bloqueada navegación externa no permitida: ${url}`);
        return false;
    }

    shell.openExternal(url).catch((error) => {
        console.error(`Error abriendo URL externa permitida (${url}):`, error);
    });
    return true;
}

function createWindow() {
    estadoApp.mainWindow = new BrowserWindow({
        width: 1400,
        height: 900,
        icon: path.join(RAIZ_APP, 'build/icon.png'),
        webPreferences: {
            preload: path.join(RAIZ_APP, 'src/preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true
        },
        title: 'Napoli - Reparadora de Calzado'
    });

    // Para desarrollo: descomentar para ver DevTools
    // estadoApp.mainWindow.webContents.openDevTools();

    estadoApp.mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        abrirUrlExternaPermitida(url);
        return { action: 'deny' };
    });

    estadoApp.mainWindow.webContents.on('will-navigate', (event, url) => {
        if (esFileUrl(url)) {
            return;
        }

        event.preventDefault();
        abrirUrlExternaPermitida(url);
    });

    estadoApp.mainWindow.loadFile('src/index.html');

    estadoApp.mainWindow.on('closed', () => {
        estadoApp.mainWindow = null;
    });
}

module.exports = {
    createWindow,
    abrirUrlExternaPermitida
};
