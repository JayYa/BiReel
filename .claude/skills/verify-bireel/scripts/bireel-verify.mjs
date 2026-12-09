import { browserCmd } from './lib/browser.mjs';
import { cleanup, doctor, launch, restart } from './lib/lifecycle.mjs';
import { command, die, paths, runId } from './lib/runtime.mjs';

const commands = {
  launch,
  restart,
  doctor,
  browser: browserCmd,
  cleanup,
  paths: async () => console.log(JSON.stringify(paths(runId()), null, 2)),
};
if (!commands[command])
  die('commands: launch | restart | doctor | browser <sub> | cleanup | paths   (all need --run <id>)');
commands[command]().catch((err) => die(err.stack ?? String(err)));
