// node con.js "cmd1" "cmd2" ... : sends console commands to the HLAE CS2 (port 2121), prints the reply.
const net = require('net');
const s = net.connect(2121, '127.0.0.1');
let buf = '';
s.setEncoding('utf8');
s.on('data', d => buf += d);
s.on('connect', async () => {
  for (const c of process.argv.slice(2)) { s.write(c + '\r\n'); await new Promise(r => setTimeout(r, 300)); }
  setTimeout(() => { console.log(buf); process.exit(0); }, 1500);
});
s.on('error', e => { console.error('ERR', e.message); process.exit(1); });
