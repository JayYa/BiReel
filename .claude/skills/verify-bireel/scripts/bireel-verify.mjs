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
  die(
    `${command ? `unknown command "${command}". ` : ''}commands: launch | restart | doctor | browser <goto|snapshot|text|screenshot|click|fill|press|wait|count|network> | cleanup | paths   (all need --run <id> or BIREEL_VERIFY_RUN)`,
  );
commands[command]().catch((err) => die(err.stack ?? String(err)));
