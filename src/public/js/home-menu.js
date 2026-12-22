/**
 * Modal del menú semanal (partials/home-menu-modal.ejs): cambia de semana,
 * apaga el plato de los días sin almuerzo y no deja guardar una semana vacía.
 */
(function () {
  "use strict";

  const form = document.querySelector("[data-menu-form]");
  if (!form) return;

  const semanas = Array.from(form.querySelectorAll("[data-menu-semana]"));
  const aviso = form.querySelector("[data-menu-aviso]");

  function mostrarSemana(inicio) {
    semanas.forEach((semana) => {
      const activa = semana.dataset.menuSemana === inicio;
      semana.hidden = !activa;
      semana.disabled = !activa;
    });
    aviso.hidden = true;
  }

  function sincronizarDia(check) {
    check.closest(".menu-dia").querySelector("[data-menu-plato]").disabled = check.checked;
  }

  // Al recargar, Firefox conserva lo elegido: se pinta según el formulario.
  const elegida = form.querySelector('input[type="radio"][name="semana"]:checked');
  if (elegida) mostrarSemana(elegida.value);
  form.querySelectorAll("[data-menu-sin-almuerzo]").forEach(sincronizarDia);

  form.addEventListener("change", (e) => {
    if (e.target.name === "semana") mostrarSemana(e.target.value);
    if (e.target.matches("[data-menu-sin-almuerzo]")) sincronizarDia(e.target);
  });
  form.addEventListener("input", () => {
    aviso.hidden = true;
  });

  form.addEventListener("submit", (e) => {
    const semana = semanas.find((s) => !s.disabled);
    const algo =
      Array.from(semana.querySelectorAll("[data-menu-plato]")).some((p) => !p.disabled && p.value.trim()) ||
      semana.querySelector("[data-menu-sin-almuerzo]:checked");
    if (algo) return;
    e.preventDefault();
    aviso.hidden = false;
    aviso.scrollIntoView({ block: "nearest" });
  });
})();
