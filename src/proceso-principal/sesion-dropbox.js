// Sesión de Dropbox al arrancar: lee de config.json las credenciales guardadas (refresh token
// OAuth o, si no hay, el token antiguo), las descifra y crea el DropboxManager compartido en
// estadoApp.dropboxManager. Si el equipo no permite cifrar el token, lo deja registrado.
// Lo usa ciclo-vida.js al iniciar la app. Depende de src/dropbox.js, configuracion.js y estado.js.
const { safeStorage } = require('electron');
const DropboxManager = require('../dropbox');
const estadoApp = require('./estado');
const {
    WARNING_TOKEN_NO_CIFRADO,
    OP_DECISION_DROPBOX_TOKEN_SIN_CIFRADO,
    registrarDecisionOperativa,
    cargarConfiguracion,
    descifrarToken
} = require('./configuracion');

function leerCredencialesDropboxOAuth(config) {
    const auth = config && config.dropboxAuth;
    if (!auth || typeof auth !== 'object') return null;
    const appKey = typeof auth.appKey === 'string' ? auth.appKey.trim() : '';
    const refreshToken = descifrarToken(auth.refreshToken);
    if (!appKey || !refreshToken) return null;
    return { appKey, refreshToken };
}

// Crea la sesión de Dropbox si hay credenciales guardadas (se llama una vez al arrancar).
function cargarSesionDropboxGuardada() {
    const config = cargarConfiguracion();
    const credencialesOAuth = leerCredencialesDropboxOAuth(config);
    if (credencialesOAuth) {
        if (!safeStorage.isEncryptionAvailable()) {
            console.error(`Token Dropbox: ${WARNING_TOKEN_NO_CIFRADO}`);
            registrarDecisionOperativa({
                code: OP_DECISION_DROPBOX_TOKEN_SIN_CIFRADO,
                context: 'dropbox:auto_init',
                note: 'Refresh token de Dropbox cargado en equipo sin cifrado local disponible.'
            }, config);
        }
        estadoApp.dropboxManager = new DropboxManager(credencialesOAuth);
    } else if (config.dropboxToken) {
        // Token antiguo (pegado desde la App Console): sigue funcionando hasta que expire.
        const token = descifrarToken(config.dropboxToken);
        if (token) {
            if (!safeStorage.isEncryptionAvailable()) {
                console.error(`Token Dropbox: ${WARNING_TOKEN_NO_CIFRADO}`);
                registrarDecisionOperativa({
                    code: OP_DECISION_DROPBOX_TOKEN_SIN_CIFRADO,
                    context: 'dropbox:auto_init',
                    note: 'Token Dropbox cargado en equipo sin cifrado local disponible.'
                }, config);
            }
            estadoApp.dropboxManager = new DropboxManager(token);
        }
    }
}

module.exports = {
    cargarSesionDropboxGuardada
};
