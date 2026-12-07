const cron = require('node-cron');
const { iniciarSincronizacion } = require('./catalogos/syncExecutionLogger');

function iniciarScheduler() {

  // Mantiene la programacion diaria existente.
  cron.schedule('15 11 * * *', async () => {

    try {

      console.log('Ejecutando tarea automática');

      const resultado = await iniciarSincronizacion({origen:'automatico'});
      if (resultado.aceptada) await resultado.fin;
      else console.log('Sincronizacion omitida: ya existe una ejecucion activa');

    } catch (err) {

      console.error(
        'Error en tarea programada:',
        err
      );

    }

  });

}

module.exports = {
  iniciarScheduler,
};
