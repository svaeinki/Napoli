// Genera marcas de tiempo únicas para los nombres de archivo de respaldos y exportaciones (si dos
// coinciden en el mismo milisegundo, agrega un sufijo).
// Lo usa src/proceso-principal/utilidades.js. No depende de otros archivos del proyecto.

function createUniqueTimestampGenerator({ now = () => new Date() } = {}) {
    let lastBase = '';
    let collisionCounter = 0;

    return function generarTimestampUnico() {
        const date = now();
        const base = date.toISOString().replace(/:/g, '-').replace(/\./g, '-');

        if (base === lastBase) {
            collisionCounter += 1;
        } else {
            lastBase = base;
            collisionCounter = 0;
        }

        if (collisionCounter === 0) {
            return base;
        }
        return `${base}-${collisionCounter}`;
    };
}

module.exports = {
    createUniqueTimestampGenerator
};
