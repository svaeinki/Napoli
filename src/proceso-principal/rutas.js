// Rutas de los archivos de la app en la carpeta userData del sistema operativo:
// la base napoli.db, config.json, la carpeta backups/ y backup-status.json.
// Al cargarse crea la carpeta backups/ si no existe.
// Lo usan casi todos los módulos de src/proceso-principal/. Depende de electron (app.getPath).
const { app } = require('electron');
const path = require('path');
const fs = require('fs');

const USER_DATA_PATH = app.getPath('userData');
const DB_PATH = path.join(USER_DATA_PATH, 'napoli.db');
const CONFIG_PATH = path.join(USER_DATA_PATH, 'config.json');
const BACKUPS_PATH = path.join(USER_DATA_PATH, 'backups');
const BACKUP_STATUS_PATH = path.join(USER_DATA_PATH, 'backup-status.json');

// Carpeta raíz de la app (donde está main.js); sirve para ubicar build/icon.png y src/preload.js.
const RAIZ_APP = path.join(__dirname, '..', '..');

// Crear carpeta de backups si no existe
if (!fs.existsSync(BACKUPS_PATH)) {
    fs.mkdirSync(BACKUPS_PATH, { recursive: true });
}

module.exports = {
    USER_DATA_PATH,
    DB_PATH,
    CONFIG_PATH,
    BACKUPS_PATH,
    BACKUP_STATUS_PATH,
    RAIZ_APP
};
