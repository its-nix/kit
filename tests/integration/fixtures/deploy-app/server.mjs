// The app both deploy tools run. It reports its version and a hash of the MSG secret,
// so the test can tell which release answered and whether the secret reached it.
import { createHash } from 'node:crypto';
import http from 'node:http';

const version = process.env.APP_VERSION;
const msg = process.env.MSG ? createHash('sha256').update(process.env.MSG).digest('hex').slice(0, 12) : null;

const server = http.createServer((req, res) => {
	if (req.url === '/health') return res.end('ok');
	res.setHeader('content-type', 'application/json');
	res.end(JSON.stringify({ version, msg }));
});
server.listen(3000);
// Finish open requests before exiting, as a real app would during a rolling update.
process.on('SIGTERM', () => server.close(() => process.exit(0)));
