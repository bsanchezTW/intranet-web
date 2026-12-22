/**
 * Menú del casino por semana.
 *
 * `lunch_menu` guardaba cinco platos sin fecha: si nadie los cambiaba, la
 * semana siguiente seguía mostrando los de la anterior. `lunch_menu_weeks`
 * anota cada día con el lunes de su semana, así que lo que se muestra sale de
 * la fecha y se puede cargar la próxima semana por adelantado.
 *
 * Los platos antiguos no se copian: no se sabe de qué semana son. La tabla
 * vieja se queda porque la versión publicada la usa hasta que se despliegue
 * ésta.
 */
module.exports = {
  id: "009_lunch_menu_weeks",
  async up(client) {
    const { rows } = await client.query("SELECT to_regclass('lunch_menu_weeks') IS NOT NULL AS ok");
    if (rows[0] && rows[0].ok) return;
    await client.query(`
      CREATE TABLE lunch_menu_weeks (
        week_start date        NOT NULL CHECK (EXTRACT(ISODOW FROM week_start) = 1),
        day_number smallint    NOT NULL CHECK (day_number BETWEEN 1 AND 5),
        dish_name  text,
        no_lunch   boolean     NOT NULL DEFAULT false,
        updated_by integer,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (week_start, day_number)
      )`);
    await client.query("ALTER TABLE lunch_menu_weeks ENABLE ROW LEVEL SECURITY");
  },
};
