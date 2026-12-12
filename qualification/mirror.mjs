import fs from 'node:fs';
import { createServer } from 'node:https';
import { join } from 'node:path';
const [root, cert, key] = process.argv.slice(2);
const allowed =
  /^\/plain\.git\/(?:HEAD|info\/refs|objects\/(?:info\/packs|[a-f0-9]{2}\/[a-f0-9]{38}|pack\/pack-[a-f0-9]{40}\.(?:idx|pack)))(?:\?service=git-upload-pack)?$/;
createServer({ cert: fs.readFileSync(cert), key: fs.readFileSync(key) }, (req, res) => {
  function missing() {
    res.writeHead(404);
    res.end();
  }
  if (!['GET', 'HEAD'].includes(req.method) || !allowed.test(req.url)) return missing();
  const file = join(root, req.url.split('?')[0]);
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile() || fs.realpathSync(file) !== file) return missing();
  const data = fs.createReadStream(file);
  data.on('error', () => res.destroy());
  data.pipe(res);
}).listen(443, [127, 0, 0, 1].join('.'));
