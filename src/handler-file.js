// Where guard handlers come from: one folder, chosen by whoever runs the server (GIFOS_HANDLER_DIR, default
// GIFOS_MCP_HOME/handlers). A handler is code this server runs, so a guard, from its config file or from a tool call,
// names one of the files directly in that folder. Links and .. are resolved before the check, and the resolved file is
// what loads. Missing and outside answer alike: a caller learns nothing about other files on this computer.
import fs from 'node:fs';
import path from 'node:path';

export function handlerFile(name, dir) {
  let root = '';
  try { root = fs.realpathSync(dir); } catch (e) { /* no such folder */ }
  if (!root) throw new Error('There is no handler folder ' + dir + '. Whoever runs this server makes it (or names another with GIFOS_HANDLER_DIR) and puts the handler there.');
  let file = '';
  try { file = fs.realpathSync(path.resolve(root, String(name))); } catch (e) { /* no such file */ }
  if (!file || path.dirname(file) !== root || !fs.statSync(file).isFile()) {
    throw new Error('That handler is not a file in the handler folder ' + dir + ' (GIFOS_HANDLER_DIR).');
  }
  return file;
}
