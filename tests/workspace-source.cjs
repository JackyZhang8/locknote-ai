const fs = require('node:fs');

module.exports = function workspaceSource() {
  return fs.readFileSync('frontend/src/controller.js', 'utf8')
    .replace(/^import \{ [^}]+ \} from '\.\/(workspace\/[\w-]+\.js)';$/gm, (_, file) =>
      fs.readFileSync('frontend/src/' + file, 'utf8').replace(/^import \{ [^}]+ \} from '\.\/([\w-]+\.js)';$/gm,
        (_, dependency) => fs.readFileSync('frontend/src/workspace/' + dependency, 'utf8')).replace(/^export /gm, ''))
    .replace('export function startWorkspace()', 'function startWorkspace()');
};
