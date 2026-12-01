// Tema claro/oscuro: alterna el tema y lo recuerda en localStorage.
// Lo usa el botón de tema de src/index.html. No depende de otros scripts.

function toggleTheme() {
    const body = document.body;
    const themeIcon = document.getElementById('themeIcon');
    
    if (body.classList.contains('dark-theme')) {
        // Cambiar a tema claro
        body.classList.remove('dark-theme');
        themeIcon.textContent = '🌙';
        localStorage.setItem('theme', 'light');
    } else {
        // Cambiar a tema oscuro
        body.classList.add('dark-theme');
        themeIcon.textContent = '☀️';
        localStorage.setItem('theme', 'dark');
    }
}

// Cargar tema guardado al iniciar
function cargarTemaGuardado() {
    const temaGuardado = localStorage.getItem('theme');
    const themeIcon = document.getElementById('themeIcon');

    let usarOscuro = false;
    if (temaGuardado === 'dark') {
        usarOscuro = true;
    } else if (temaGuardado === null && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
        usarOscuro = true;
    }

    if (usarOscuro) {
        document.body.classList.add('dark-theme');
        if (themeIcon) themeIcon.textContent = '☀️';
    }
}

// Aplicar tema al cargar la página
document.addEventListener('DOMContentLoaded', cargarTemaGuardado);