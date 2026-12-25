import { compile } from '@mdx-js/mdx';
import fs from 'fs';
for (const f of process.argv.slice(2)) {
  try { await compile(fs.readFileSync(f, 'utf8')); console.log('OK', f); }
  catch (e) { console.log('ERR', f, e.message.slice(0, 200), e.place ? JSON.stringify(e.place) : ''); }
}
